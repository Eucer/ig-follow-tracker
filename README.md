# ig-follow-tracker

Cloudflare Worker que guarda cada 5 minutos los conteos públicos de Instagram
(seguidores, seguidos y posts) de las cuentas que elijas, y sirve una página con:

- una tarjeta por cuenta con los números actuales y el cambio en 24 h;
- una gráfica de seguidos y seguidores (6 h, 24 h, 7 d, 30 d);
- una tabla de cambios en seguidos ("Siguió a 2", "Dejó de seguir a 1").

Solo conteos: Instagram no muestra a quién sigue una cuenta sin iniciar sesión.

No hay que crear nada a mano: en el primer deploy Cloudflare crea la base D1
`ig-follow-tracker` en tu cuenta, y el Worker crea sus tablas y agrega `westcol`
la primera vez que corre. El cron `*/5 * * * *` está en `wrangler.jsonc`.

## Publicar desde GitHub (sin terminal)

1. En el panel de Cloudflare: **Workers & Pages → Create → Import a repository**.
2. Conecta GitHub y elige este repositorio.
3. Deja los valores que propone (comando de deploy `npx wrangler deploy`) y haz clic en **Deploy**.
4. Al terminar, abre la dirección `https://ig-follow-tracker.<tu-subdominio>.workers.dev`.

Cada push a `main` lo vuelve a publicar.

## Publicar desde tu computadora

Necesitas Node.js LTS (https://nodejs.org).

    git clone https://github.com/Eucer/ig-follow-tracker
    cd ig-follow-tracker
    npx wrangler login
    npx wrangler deploy

## Agregar o quitar cuentas desde la página (opcional)

Crea una clave de administrador; sin ella el formulario no aparece:

    npx wrangler secret put ADMIN_TOKEN

(o en el panel: el Worker → Settings → Variables and Secrets → Add → tipo Secret, nombre `ADMIN_TOKEN`).

Para forzar una lectura sin esperar al cron:

    curl -X POST -H "Authorization: Bearer TU_CLAVE" https://ig-follow-tracker.<tu-subdominio>.workers.dev/api/run

## Si aparece "Último error"

`Instagram respondió 401` o `429` significa que Instagram bloquea las peticiones
desde los servidores de Cloudflare. Habría que pasar por un proxy o espaciar las lecturas.
