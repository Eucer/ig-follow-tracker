# ig-follow-tracker

Cloudflare Worker que rastrea cuentas de Instagram usando [HikerAPI](https://hikerapi.com):

- cada 5 minutos guarda seguidores, seguidos y posts;
- cuando cambia el número de seguidos (y cada 6 h como revisión) descarga la lista
  completa y la compara con la anterior;
- la página muestra la gráfica y la actividad: "Empezó a seguir a @x", "Dejó de seguir a @y".

La primera descarga de la lista solo se guarda; los cambios se registran a partir de ahí.

## Clave de HikerAPI (obligatoria)

1. Crea una cuenta en https://hikerapi.com y copia tu clave de acceso.
2. En Cloudflare: el Worker → **Settings → Variables and Secrets → Add** →
   tipo **Secret**, nombre `HIKERAPI_KEY`, valor tu clave → **Deploy**.

   (Desde la terminal: `npx wrangler secret put HIKERAPI_KEY`.)

Gasto aproximado por cuenta rastreada: unas 8,640 consultas de perfil al mes
(cada 5 min) más unas pocas páginas de lista cada vez que cambia y cada 6 h.
Revisa los precios actuales en hikerapi.com.

No hay que crear nada más: en el primer deploy Cloudflare crea la base D1
`ig-follow-tracker` en tu cuenta, y el Worker crea sus tablas y agrega `westcol`.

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

- `Falta el secreto HIKERAPI_KEY`: agrega el secreto (arriba).
- `HikerAPI 401/403`: clave incorrecta o sin saldo.
- `Lista incompleta`: HikerAPI devolvió menos cuentas que el conteo; se reintenta solo.
