# ig-follow-tracker

Rastrea cuentas de Instagram y muestra en una página (Cloudflare Worker + D1):

- cada 5 minutos, seguidores, seguidos y posts;
- cuando cambia el número de seguidos (y cada 6 h), la lista completa comparada con
  la anterior: "Empezó a seguir a @x", "Dejó de seguir a @y".

La primera descarga de la lista solo se guarda; los cambios se registran a partir de ahí.

## De dónde salen los datos (elige una)

| Fuente | Costo | Cómo |
| --- | --- | --- |
| **Colector propio** (recomendado) | Gratis | Script en Oracle Cloud gratis con una cuenta secundaria de Instagram. Guía: [`collector/README.md`](collector/README.md). Secreto `INGEST_TOKEN` en el Worker. |
| HikerAPI | Pago por consulta | Secreto `HIKERAPI_KEY` en el Worker; el cron lee solo. |

Usa solo una a la vez. Los secretos van en **Configuración → Variables y secretos**
(la primera sección, no la de Compilaciones).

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

- Errores del colector propio: ver [`collector/README.md`](collector/README.md#problemas-comunes).
- `HikerAPI 401/403`: clave incorrecta o sin saldo.
- `Lista incompleta`: HikerAPI devolvió menos cuentas que el conteo; se reintenta solo.
