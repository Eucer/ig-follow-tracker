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

## Lo que necesitas antes

1. **Cuenta secundaria de Instagram**, creada desde el celular (nunca la principal).
   Si puedes, úsala normal unos días antes. Desactívale la verificación en dos pasos.
2. **Máquina gratis en Oracle Cloud:**
   - Cuenta en https://www.oracle.com/cloud/free/ (pide tarjeta solo para verificar).
   - Menú → **Compute → Instances → Create instance**.
   - Image: **Canonical Ubuntu 24.04** · Shape: **VM.Standard.E2.1.Micro** (Always Free).
   - SSH keys: **Generate a key pair for me** → descarga la clave privada → **Create**.
   - Cuando diga *Running*, copia la **Public IP address**.

## Instalar (3 comandos)

Entra a la máquina desde tu computadora (Terminal en Mac, PowerShell en Windows),
en la carpeta donde quedó la clave:

    ssh -i ssh-key-XXXX.key ubuntu@IP_PUBLICA

(Mac/Linux: si se queja de permisos, `chmod 600 ssh-key-XXXX.key`.)

Ya dentro, pega esto (el login de GitHub te da un código para abrir en el navegador):

    sudo apt-get update -qq && sudo apt-get install -y -qq gh git && gh auth login -h github.com -p https -w

    gh repo clone Eucer/ig-follow-tracker

    bash ig-follow-tracker/collector/install.sh

El instalador te pregunta la dirección de tu página y la cuenta secundaria, genera el
token y te dice dónde pegarlo en Cloudflare, inicia sesión en Instagram, hace una
prueba y deja el servicio corriendo. Si tenías `HIKERAPI_KEY` en Cloudflare, bórrala.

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
