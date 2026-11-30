# Colector propio (Oracle Cloud gratis)

Un script que corre en una máquina virtual gratis de Oracle Cloud, inicia sesión con
una **cuenta secundaria** de Instagram y envía los datos a tu página de Cloudflare.
Sin HikerAPI y sin costo.

- Cada 5 minutos: seguidores, seguidos y posts.
- Cuando cambia el número de seguidos (y cada 6 h): la lista completa, para saber
  a quién siguió o dejó de seguir.

> Usar una cuenta automatizada va contra los términos de Instagram. La cuenta
> secundaria puede recibir verificaciones o bloqueos. Nunca uses tu cuenta principal.

---

## Paso 1 · Token entre el colector y Cloudflare

1. Inventa una clave larga (ej. 30 letras y números al azar). La llamaremos *token*.
2. Cloudflare → tu Worker `ig-follow-tracker` → **Configuración** → el **primer**
   "Variables y secretos" (no el de Compilaciones) → **+ Agregar**:
   - Tipo `Secreto`, nombre `INGEST_TOKEN`, valor tu token → **Implementar**.
3. Si tenías `HIKERAPI_KEY`, bórrala para que no lean los dos a la vez.

## Paso 2 · Cuenta secundaria de Instagram

1. Créala desde el celular, con un correo propio. Ponle foto y nombre.
2. Úsala normal unos días si puedes (seguir algunas cuentas, ver historias): las
   cuentas recién creadas que se automatizan el primer día se bloquean más.
3. **Desactiva** la verificación en dos pasos en esa cuenta (o ten el código a mano
   para el primer inicio de sesión).

## Paso 3 · Máquina gratis en Oracle Cloud

1. Crea cuenta en https://www.oracle.com/cloud/free/ (pide tarjeta para verificar;
   el nivel *Always Free* no cobra).
2. Menú → **Compute → Instances → Create instance**.
   - **Image:** Canonical Ubuntu 24.04.
   - **Shape:** `VM.Standard.E2.1.Micro` (Always Free) o `VM.Standard.A1.Flex`
     con 1 OCPU y 6 GB (también gratis).
   - **SSH keys:** "Generate a key pair for me" → **descarga la clave privada**.
   - **Create**.
3. Cuando diga *Running*, copia la **Public IP address**.

## Paso 4 · Entrar a la máquina

Desde tu computadora (Terminal en Mac, PowerShell en Windows), en la carpeta
donde quedó la clave descargada:

    ssh -i ssh-key-XXXX.key ubuntu@IP_PUBLICA

(En Mac/Linux, si se queja de permisos: `chmod 600 ssh-key-XXXX.key`.)

Alternativa sin terminal: en la página de la instancia, botón **Cloud Shell** /
**Console connection**.

## Paso 5 · Bajar el código

El repositorio es privado; se baja con GitHub CLI:

    sudo apt-get update && sudo apt-get install -y gh git
    gh auth login          # GitHub.com → HTTPS → Login with a web browser (te da un código)
    gh repo clone Eucer/ig-follow-tracker
    cd ig-follow-tracker/collector

## Paso 6 · Instalar

    bash install.sh
    nano .env

En `.env` pon:

- `TRACKER_URL` → la dirección de tu página (`https://ig-follow-tracker.xxx.workers.dev`)
- `INGEST_TOKEN` → el token del paso 1
- `IG_USERNAME` / `IG_PASSWORD` → la cuenta secundaria

Guarda con `Ctrl+O`, Enter, y sal con `Ctrl+X`.

## Paso 7 · Primer inicio de sesión

    .venv/bin/python collector.py --login

Si Instagram pide un código (correo o SMS), escríbelo. Si pide "¿Fuiste tú?",
ábrelo en el celular con la cuenta secundaria, confirma y vuelve a ejecutar el comando.

Prueba una vuelta:

    .venv/bin/python collector.py --once

Debe mostrar algo como `@westcol: 1234 seguidos, 5000000 seguidores, lista 1234`.

## Paso 8 · Dejarlo corriendo solo

    sudo systemctl start ig-collector
    journalctl -u ig-collector -f      # ver lo que hace (Ctrl+C para salir)

Arranca solo si la máquina se reinicia.

---

## Comandos útiles

| Para | Comando |
| --- | --- |
| Ver estado | `sudo systemctl status ig-collector` |
| Ver registro | `journalctl -u ig-collector -n 50` |
| Reiniciar | `sudo systemctl restart ig-collector` |
| Detener | `sudo systemctl stop ig-collector` |
| Actualizar código | `cd ~/ig-follow-tracker && git pull && sudo systemctl restart ig-collector` |

## Problemas comunes

- **"Instagram pide verificar la cuenta secundaria"**: abre la cuenta en el celular,
  confirma, y ejecuta `.venv/bin/python collector.py --login` y luego
  `sudo systemctl restart ig-collector`.
- **"Instagram pidió esperar"**: el colector hace una pausa sola (15 min, luego 30,
  hasta 2 h). Si pasa seguido, sube `INTERVAL_SECONDS` a `600` en `.env`.
- **"El Worker rechazó el token"**: `INGEST_TOKEN` no es igual en `.env` y en Cloudflare.
- **Bloqueos frecuentes desde Oracle**: Instagram vigila más las IP de centros de datos.
  Se puede poner un proxy residencial en `IG_PROXY`, o mover el colector a un equipo
  de casa (mismos pasos en cualquier Linux, Raspberry Pi o Mac).
