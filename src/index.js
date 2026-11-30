import PAGE from './page.html';

const IG_APP_ID = '936619743392459';
const USER_RE = /^[a-z0-9._]{1,30}$/;

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS accounts (username TEXT PRIMARY KEY, added_at INTEGER NOT NULL, full_name TEXT, last_error TEXT)',
  'CREATE TABLE IF NOT EXISTS snapshots (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL, ts INTEGER NOT NULL, followers INTEGER NOT NULL, following INTEGER NOT NULL, posts INTEGER)',
  'CREATE INDEX IF NOT EXISTS idx_snap_user_ts ON snapshots(username, ts)',
  'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)',
];
const DEFAULT_ACCOUNTS = ['westcol'];
let schemaReady = false;

// Crea las tablas la primera vez y agrega las cuentas iniciales una sola vez.
async function ensureSchema(env) {
  if (schemaReady) return;
  await env.DB.batch(SCHEMA.map((sql) => env.DB.prepare(sql)));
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

const BROWSER_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  'Accept-Language': 'en-US,en;q=0.9',
};

function fromUser(user) {
  if (!user) return null;
  return {
    fullName: user.full_name ?? null,
    followers: user.edge_followed_by?.count ?? user.follower_count ?? 0,
    following: user.edge_follow?.count ?? user.following_count ?? 0,
    posts: user.edge_owner_to_timeline_media?.count ?? user.media_count ?? null,
  };
}

// "1,234" -> 1234, "1.2M" -> 1200000, "35.4K" -> 35400
function parseCount(text) {
  const m = String(text).trim().replace(/,/g, '').match(/^([\d.]+)\s*([KMB])?$/i);
  if (!m) return null;
  const mult = { K: 1e3, M: 1e6, B: 1e9 }[(m[2] || '').toUpperCase()] || 1;
  return Math.round(parseFloat(m[1]) * mult);
}

// Tres formas de leer el perfil; se usa la primera que responda.
const STRATEGIES = [
  {
    name: 'api-i',
    async run(u) {
      const res = await fetch(`https://i.instagram.com/api/v1/users/web_profile_info/?username=${u}`, {
        headers: { ...BROWSER_HEADERS, 'x-ig-app-id': IG_APP_ID, Accept: 'application/json' },
      });
      if (!res.ok) throw new Error(String(res.status));
      return fromUser((await res.json())?.data?.user);
    },
  },
  {
    name: 'api-www',
    async run(u) {
      const res = await fetch(`https://www.instagram.com/api/v1/users/web_profile_info/?username=${u}`, {
        headers: {
          ...BROWSER_HEADERS,
          'x-ig-app-id': IG_APP_ID,
          'X-Requested-With': 'XMLHttpRequest',
          Referer: `https://www.instagram.com/${u}/`,
          Accept: '*/*',
        },
      });
      if (!res.ok) throw new Error(String(res.status));
      return fromUser((await res.json())?.data?.user);
    },
  },
  {
    name: 'html',
    async run(u) {
      const res = await fetch(`https://www.instagram.com/${u}/`, {
        headers: { ...BROWSER_HEADERS, Accept: 'text/html' },
        redirect: 'manual',
      });
      if (res.status !== 200) throw new Error(String(res.status));
      const html = await res.text();
      // Conteo exacto si viene embebido en la página
      const exact = (key) => html.match(new RegExp(`"${key}":\\{"count":(\\d+)\\}`))?.[1];
      if (exact('edge_follow')) {
        return {
          fullName: null,
          followers: Number(exact('edge_followed_by')),
          following: Number(exact('edge_follow')),
          posts: exact('edge_owner_to_timeline_media') ? Number(exact('edge_owner_to_timeline_media')) : null,
        };
      }
      // Si no, la descripción: "1M Followers, 1,234 Following, 567 Posts - ..."
      const desc = html.match(/<meta[^>]+(?:property|name)="(?:og:)?description"[^>]+content="([^"]+)"/i)?.[1] ?? '';
      const m = desc.match(/([\d.,]+[KMB]?)\s+Followers?,\s*([\d.,]+[KMB]?)\s+Following,\s*([\d.,]+[KMB]?)\s+Posts?/i);
      if (!m) throw new Error('sin conteos');
      const name = html.match(/<meta[^>]+property="og:title"[^>]+content="([^"(]+)/i)?.[1]?.trim() ?? null;
      return { fullName: name, followers: parseCount(m[1]), following: parseCount(m[2]), posts: parseCount(m[3]) };
    },
  },
];

async function fetchProfile(username) {
  const u = encodeURIComponent(username);
  const failures = [];
  for (const s of STRATEGIES) {
    try {
      const p = await s.run(u);
      if (p && Number.isFinite(p.following)) return p;
      failures.push(`${s.name}: sin datos`);
    } catch (err) {
      failures.push(`${s.name}: ${err.message}`);
    }
  }
  throw new Error(`Instagram no respondió (${failures.join(' · ')})`);
}

async function snapshotAll(env) {
  await ensureSchema(env);
  const { results } = await env.DB.prepare('SELECT username FROM accounts').all();
  const now = Math.floor(Date.now() / 1000);
  for (const { username } of results) {
    try {
      const p = await fetchProfile(username);
      await env.DB.batch([
        env.DB.prepare(
          'INSERT INTO snapshots (username, ts, followers, following, posts) VALUES (?, ?, ?, ?, ?)',
        ).bind(username, now, p.followers, p.following, p.posts),
        env.DB.prepare('UPDATE accounts SET full_name = ?, last_error = NULL WHERE username = ?').bind(
          p.fullName,
          username,
        ),
      ]);
    } catch (err) {
      await env.DB.prepare('UPDATE accounts SET last_error = ? WHERE username = ?')
        .bind(`${new Date(now * 1000).toISOString()} · ${err.message}`, username)
        .run();
    }
  }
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
    `SELECT a.username, a.full_name, a.last_error, a.added_at,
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
  const { results } = await env.DB.prepare(
    'SELECT ts, followers, following, posts FROM snapshots WHERE username = ? AND ts >= ? ORDER BY ts',
  )
    .bind(username, since)
    .all();
  return results;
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
      // Si alguna cuenta no tiene lectura en los últimos 4 min, lee ahora (sin esperar al cron).
      // Como máximo una vez por minuto, para no golpear a Instagram en cada recarga.
      const now = Math.floor(Date.now() / 1000);
      const stale = accounts.some((a) => !a.ts || now - a.ts > 240);
      let refreshing = false;
      if (stale) {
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
      return json({ points: await history(env, u, hours) });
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
        await env.DB.batch([
          env.DB.prepare('DELETE FROM accounts WHERE username = ?').bind(u),
          env.DB.prepare('DELETE FROM snapshots WHERE username = ?').bind(u),
        ]);
      }
      return json({ ok: true });
    }

    if (url.pathname === '/api/run' && req.method === 'POST') {
      if (!authorized(req, env)) return json({ error: 'Clave incorrecta' }, 401);
      await snapshotAll(env);
      return json({ ok: true });
    }

    return json({ error: 'No encontrado' }, 404);
  },
};
