import PAGE from './page.html';

// Dos fuentes de datos posibles:
//  - Colector propio (collector/, en un servidor aparte) que envía los datos a /api/ingest
//    con el secreto INGEST_TOKEN. Es la opción sin costo.
//  - HikerAPI (https://hikerapi.com) desde el cron, si existe el secreto HIKERAPI_KEY.
const HIKER = 'https://api.hikerapi.com';
const USER_RE = /^[a-z0-9._]{1,30}$/;
const MAX_PAGES = 60; // tope de páginas por descarga de lista (protege el gasto y el límite de subrequests)
const LIST_RESYNC_SECONDS = 6 * 3600; // revisión completa cada 6 h aunque el conteo no cambie

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS accounts (username TEXT PRIMARY KEY, added_at INTEGER NOT NULL, full_name TEXT, last_error TEXT)',
  'CREATE TABLE IF NOT EXISTS snapshots (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL, ts INTEGER NOT NULL, followers INTEGER NOT NULL, following INTEGER NOT NULL, posts INTEGER)',
  'CREATE INDEX IF NOT EXISTS idx_snap_user_ts ON snapshots(username, ts)',
  'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)',
  // Lista actual de cuentas seguidas por cada cuenta rastreada
  'CREATE TABLE IF NOT EXISTS following (username TEXT NOT NULL, target_pk TEXT NOT NULL, target_username TEXT, target_full_name TEXT, first_seen INTEGER NOT NULL, PRIMARY KEY (username, target_pk))',
  // Historial: quién empezó a seguir / dejó de seguir y cuándo
  "CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL, ts INTEGER NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('follow','unfollow')), target_pk TEXT NOT NULL, target_username TEXT, target_full_name TEXT)",
  'CREATE INDEX IF NOT EXISTS idx_events_user_ts ON events(username, ts)',
];
// Columnas añadidas después de la primera versión (ALTER falla si ya existen; se ignora)
const ALTERS = [
  'ALTER TABLE accounts ADD COLUMN pk TEXT',
  'ALTER TABLE accounts ADD COLUMN list_synced_at INTEGER',
  'ALTER TABLE accounts ADD COLUMN list_size INTEGER',
];
const DEFAULT_ACCOUNTS = ['westcol'];
let schemaReady = false;

async function ensureSchema(env) {
  if (schemaReady) return;
  await env.DB.batch(SCHEMA.map((sql) => env.DB.prepare(sql)));
  for (const sql of ALTERS) {
    try {
      await env.DB.prepare(sql).run();
    } catch {
      /* la columna ya existe */
    }
  }
  const seeded = await env.DB.prepare("SELECT value FROM meta WHERE key = 'seeded'").first();
  if (!seeded) {
    await env.DB.batch([
      ...DEFAULT_ACCOUNTS.map((u) =>
        env.DB.prepare('INSERT OR IGNORE INTO accounts (username, added_at) VALUES (?, unixepoch())').bind(u),
      ),
      env.DB.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('seeded', '1')"),
    ]);
  }
  schemaReady = true;
}

async function hiker(env, path, params) {
  if (!env.HIKERAPI_KEY) throw new Error('Falta el secreto HIKERAPI_KEY');
  const url = new URL(path, HIKER);
  for (const [k, v] of Object.entries(params)) if (v != null && v !== '') url.searchParams.set(k, v);
  const res = await fetch(url, { headers: { 'x-access-key': env.HIKERAPI_KEY, accept: 'application/json' } });
  if (!res.ok) {
    const text = (await res.text().catch(() => '')).slice(0, 160);
    throw new Error(`HikerAPI ${res.status}${text ? ` · ${text}` : ''}`);
  }
  return res.json();
}

async function fetchProfile(env, username) {
  const user = await hiker(env, '/v1/user/by/username', { username });
  if (!user?.pk) throw new Error('Perfil no encontrado');
  return {
    pk: String(user.pk),
    fullName: user.full_name ?? null,
    followers: user.follower_count ?? 0,
    following: user.following_count ?? 0,
    posts: user.media_count ?? null,
  };
}

// Descarga la lista completa de seguidos. Devuelve Map<pk, {username, full_name}>.
async function fetchFollowing(env, userPk) {
  const out = new Map();
  let cursor = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const data = await hiker(env, '/v1/user/following/chunk', { user_id: userPk, max_id: cursor });
    const [users, next] = Array.isArray(data) ? data : [[], null];
    for (const u of users || []) out.set(String(u.pk), { username: u.username ?? null, full_name: u.full_name ?? null });
    if (!next) return { users: out, complete: true };
    cursor = next;
  }
  return { users: out, complete: false };
}

// Compara la lista nueva con la guardada y registra los cambios.
async function syncFollowing(env, account, profile, now) {
  const { users, complete } = await fetchFollowing(env, profile.pk);
  await applyFollowing(env, account, profile, users, complete, now);
}

// users: Map<pk, {username, full_name}>
async function applyFollowing(env, account, profile, users, complete, now) {
  // Lista incompleta (o muy por debajo del conteo): no se compara, para no inventar "dejó de seguir".
  const tolerance = Math.max(5, Math.ceil(profile.following * 0.02));
  if (!complete || users.size < profile.following - tolerance) {
    throw new Error(`Lista incompleta (${users.size} de ${profile.following}); se reintenta en la próxima lectura`);
  }

  const { results: stored } = await env.DB.prepare(
    'SELECT target_pk, target_username, target_full_name FROM following WHERE username = ?',
  )
    .bind(account.username)
    .all();
  const before = new Map(stored.map((r) => [r.target_pk, r]));
  const baseline = account.list_synced_at == null; // primera descarga: se guarda sin generar eventos

  const stmts = [];
  for (const [pk, u] of users) {
    if (!before.has(pk)) {
      stmts.push(
        env.DB.prepare(
          'INSERT OR REPLACE INTO following (username, target_pk, target_username, target_full_name, first_seen) VALUES (?, ?, ?, ?, ?)',
        ).bind(account.username, pk, u.username, u.full_name, now),
      );
      if (!baseline) {
        stmts.push(
          env.DB.prepare(
            "INSERT INTO events (username, ts, kind, target_pk, target_username, target_full_name) VALUES (?, ?, 'follow', ?, ?, ?)",
          ).bind(account.username, now, pk, u.username, u.full_name),
        );
      }
    }
  }
  for (const [pk, r] of before) {
    if (!users.has(pk)) {
      stmts.push(env.DB.prepare('DELETE FROM following WHERE username = ? AND target_pk = ?').bind(account.username, pk));
      if (!baseline) {
        stmts.push(
          env.DB.prepare(
            "INSERT INTO events (username, ts, kind, target_pk, target_username, target_full_name) VALUES (?, ?, 'unfollow', ?, ?, ?)",
          ).bind(account.username, now, pk, r.target_username, r.target_full_name),
        );
      }
    }
  }
  stmts.push(
    env.DB.prepare('UPDATE accounts SET list_synced_at = ?, list_size = ? WHERE username = ?').bind(
      now,
      users.size,
      account.username,
    ),
  );
  // D1 limita el tamaño de cada batch; se envía por partes.
  for (let i = 0; i < stmts.length; i += 50) await env.DB.batch(stmts.slice(i, i + 50));
}

async function recordProfile(env, username, p, now) {
  await env.DB.batch([
    env.DB.prepare('INSERT INTO snapshots (username, ts, followers, following, posts) VALUES (?, ?, ?, ?, ?)').bind(
      username,
      now,
      p.followers,
      p.following,
      p.posts,
    ),
    env.DB.prepare('UPDATE accounts SET full_name = ?, pk = ?, last_error = NULL WHERE username = ?').bind(
      p.fullName,
      p.pk,
      username,
    ),
  ]);
}

async function recordError(env, username, message, now) {
  await env.DB.prepare('UPDATE accounts SET last_error = ? WHERE username = ?')
    .bind(`${new Date(now * 1000).toISOString()} · ${message}`, username)
    .run();
}

// La lista solo se descarga si cambió el conteo, si nunca se descargó o cada 6 h.
function needsList(account, following, now) {
  return (
    account.list_synced_at == null ||
    account.prev_following !== following ||
    now - account.list_synced_at > LIST_RESYNC_SECONDS
  );
}

async function trackedAccounts(env) {
  const { results } = await env.DB.prepare(
    `SELECT a.username, a.pk, a.list_synced_at,
            (SELECT following FROM snapshots WHERE username = a.username ORDER BY ts DESC LIMIT 1) AS prev_following
       FROM accounts a ORDER BY a.added_at`,
  ).all();
  return results;
}

// Lectura desde el cron con HikerAPI (solo si hay clave).
async function snapshotAll(env) {
  await ensureSchema(env);
  if (!env.HIKERAPI_KEY) return;
  const now = Math.floor(Date.now() / 1000);
  for (const account of await trackedAccounts(env)) {
    try {
      const p = await fetchProfile(env, account.username);
      await recordProfile(env, account.username, p, now);
      if (needsList(account, p.following, now)) await syncFollowing(env, account, p, now);
    } catch (err) {
      await recordError(env, account.username, err.message, now);
    }
  }
}

// Datos enviados por el colector propio.
async function ingest(env, body) {
  const now = Math.floor(Date.now() / 1000);
  const username = String(body.username || '').toLowerCase();
  const account = (await trackedAccounts(env)).find((a) => a.username === username);
  if (!account) return { status: 404, error: 'Cuenta no rastreada' };
  if (body.error) {
    await recordError(env, username, String(body.error).slice(0, 300), now);
    return { status: 200 };
  }
  const p = body.profile || {};
  const profile = {
    pk: String(p.pk ?? ''),
    fullName: p.full_name ?? null,
    followers: Number(p.followers),
    following: Number(p.following),
    posts: p.posts == null ? null : Number(p.posts),
  };
  if (!profile.pk || !Number.isFinite(profile.followers) || !Number.isFinite(profile.following)) {
    return { status: 400, error: 'Perfil inválido' };
  }
  await recordProfile(env, username, profile, now);
  if (Array.isArray(body.following)) {
    const users = new Map(
      body.following.map((u) => [String(u.pk), { username: u.username ?? null, full_name: u.full_name ?? null }]),
    );
    try {
      await applyFollowing(env, account, profile, users, body.complete !== false, now);
    } catch (err) {
      await recordError(env, username, err.message, now);
    }
  }
  return { status: 200 };
}

function collectorAuthorized(req, env) {
  return Boolean(env.INGEST_TOKEN) && req.headers.get('authorization') === `Bearer ${env.INGEST_TOKEN}`;
}

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });

function authorized(req, env) {
  if (!env.ADMIN_TOKEN) return false;
  return req.headers.get('authorization') === `Bearer ${env.ADMIN_TOKEN}`;
}

async function listAccounts(env) {
  const { results } = await env.DB.prepare(
    `SELECT a.username, a.full_name, a.last_error, a.added_at, a.list_synced_at, a.list_size,
            s.ts, s.followers, s.following, s.posts,
            (SELECT followers FROM snapshots WHERE username = a.username AND ts <= unixepoch() - 86400 ORDER BY ts DESC LIMIT 1) AS followers_24h,
            (SELECT following FROM snapshots WHERE username = a.username AND ts <= unixepoch() - 86400 ORDER BY ts DESC LIMIT 1) AS following_24h
       FROM accounts a
       LEFT JOIN snapshots s ON s.id = (SELECT id FROM snapshots WHERE username = a.username ORDER BY ts DESC LIMIT 1)
      ORDER BY a.added_at`,
  ).all();
  return results;
}

async function history(env, username, hours) {
  const since = Math.floor(Date.now() / 1000) - hours * 3600;
  const [{ results: points }, { results: events }] = await env.DB.batch([
    env.DB.prepare(
      'SELECT ts, followers, following, posts FROM snapshots WHERE username = ? AND ts >= ? ORDER BY ts',
    ).bind(username, since),
    env.DB.prepare(
      'SELECT ts, kind, target_username, target_full_name FROM events WHERE username = ? AND ts >= ? ORDER BY ts DESC LIMIT 500',
    ).bind(username, since),
  ]);
  return { points, events };
}

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(snapshotAll(env));
  },

  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname.startsWith('/api/')) await ensureSchema(env);

    if (url.pathname === '/' && req.method === 'GET') {
      return new Response(PAGE, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    }

    if (url.pathname === '/api/accounts' && req.method === 'GET') {
      const accounts = await listAccounts(env);
      // Si alguna cuenta no tiene lectura en los últimos 4 min, lee ahora (máximo una vez por minuto).
      const now = Math.floor(Date.now() / 1000);
      const stale = accounts.some((a) => !a.ts || now - a.ts > 240);
      let refreshing = false;
      if (stale && env.HIKERAPI_KEY) {
        const last = await env.DB.prepare("SELECT value FROM meta WHERE key = 'last_manual_run'").first();
        if (!last || now - Number(last.value) > 60) {
          await env.DB.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('last_manual_run', ?)")
            .bind(String(now))
            .run();
          ctx.waitUntil(snapshotAll(env));
          refreshing = true;
        }
      }
      return json({ accounts, refreshing, canEdit: Boolean(env.ADMIN_TOKEN) });
    }

    if (url.pathname === '/api/history' && req.method === 'GET') {
      const u = (url.searchParams.get('u') || '').toLowerCase();
      const hours = Math.min(Math.max(Number(url.searchParams.get('hours')) || 24, 1), 24 * 90);
      if (!USER_RE.test(u)) return json({ error: 'Usuario inválido' }, 400);
      return json(await history(env, u, hours));
    }

    if (url.pathname === '/api/accounts' && (req.method === 'POST' || req.method === 'DELETE')) {
      if (!authorized(req, env)) return json({ error: 'Clave incorrecta' }, 401);
      const body = await req.json().catch(() => ({}));
      const u = String(body.username || '').trim().replace(/^@/, '').toLowerCase();
      if (!USER_RE.test(u)) return json({ error: 'Usuario inválido' }, 400);
      if (req.method === 'POST') {
        await env.DB.prepare('INSERT OR IGNORE INTO accounts (username, added_at) VALUES (?, unixepoch())')
          .bind(u)
          .run();
        ctx.waitUntil(snapshotAll(env));
      } else {
        await env.DB.batch(
          ['accounts', 'snapshots', 'following', 'events'].map((t) =>
            env.DB.prepare(`DELETE FROM ${t} WHERE username = ?`).bind(u),
          ),
        );
      }
      return json({ ok: true });
    }

    // Colector propio: qué cuentas leer y si hace falta la lista
    if (url.pathname === '/api/plan' && req.method === 'GET') {
      if (!collectorAuthorized(req, env)) return json({ error: 'Token incorrecto' }, 401);
      const accounts = await trackedAccounts(env);
      return json({
        list_resync_seconds: LIST_RESYNC_SECONDS,
        accounts: accounts.map((a) => ({
          username: a.username,
          prev_following: a.prev_following,
          list_synced_at: a.list_synced_at,
        })),
      });
    }

    if (url.pathname === '/api/ingest' && req.method === 'POST') {
      if (!collectorAuthorized(req, env)) return json({ error: 'Token incorrecto' }, 401);
      const body = await req.json().catch(() => null);
      if (!body) return json({ error: 'JSON inválido' }, 400);
      const r = await ingest(env, body);
      return json(r.error ? { error: r.error } : { ok: true }, r.status);
    }

    if (url.pathname === '/api/run' && req.method === 'POST') {
      if (!authorized(req, env)) return json({ error: 'Clave incorrecta' }, 401);
      await snapshotAll(env);
      return json({ ok: true });
    }

    return json({ error: 'No encontrado' }, 404);
  },
};
