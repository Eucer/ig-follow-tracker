#!/usr/bin/env bash
# Instalador guiado del colector (Ubuntu / Oracle Cloud). Ejecutar desde esta carpeta:
#   bash install.sh
# Pregunta los datos, genera el token, inicia sesión en Instagram y deja el servicio corriendo.
set -euo pipefail
cd "$(dirname "$0")"
DIR="$(pwd)"
USER_NAME="$(whoami)"

echo "== 1/5 Instalando dependencias (tarda 1-2 min) =="
sudo apt-get update -y -qq
sudo apt-get install -y -qq python3-venv python3-pip >/dev/null
python3 -m venv .venv
.venv/bin/pip install --upgrade pip -q
.venv/bin/pip install -r requirements.txt -q

echo
echo "== 2/5 Datos =="
if [ -f .env ] && grep -q '^IG_USERNAME=.\+' .env && ! grep -q 'TU-SUBDOMINIO' .env; then
  echo "Ya existe .env; se usa tal cual (bórralo para volver a preguntar)."
  TOKEN="$(grep '^INGEST_TOKEN=' .env | cut -d= -f2-)"
else
  read -rp "Dirección de tu página (ej. https://ig-follow-tracker.xxx.workers.dev): " URL
  URL="${URL%/}"
  read -rp "Usuario de la cuenta SECUNDARIA de Instagram: " IGU
  IGU="${IGU#@}"
  read -rsp "Contraseña de esa cuenta (no se muestra): " IGP; echo
  TOKEN="$(python3 -c 'import secrets; print(secrets.token_urlsafe(32))')"
  umask 077
  cat > .env <<ENV
TRACKER_URL=${URL}
INGEST_TOKEN=${TOKEN}
IG_USERNAME=${IGU}
IG_PASSWORD=${IGP}
INTERVAL_SECONDS=300
IG_PROXY=
ENV
fi

echo
echo "== 3/5 Token para Cloudflare =="
echo "Copia este token:"
echo
echo "    ${TOKEN}"
echo
echo "En Cloudflare: Worker ig-follow-tracker → Configuración → el PRIMER 'Variables y secretos'"
echo "→ + Agregar → Tipo: Secreto · Nombre: INGEST_TOKEN · Valor: el token → Implementar."
read -rp "Presiona Enter cuando lo hayas guardado en Cloudflare... " _

echo
echo "== 4/5 Inicio de sesión en Instagram =="
echo "Si Instagram pide un código o '¿Fuiste tú?', confírmalo en el celular con la cuenta secundaria."
until .venv/bin/python collector.py --login; do
  read -rp "No se pudo iniciar sesión. ¿Reintentar? (Enter = sí, Ctrl+C = salir) " _
done
echo "Prueba de una vuelta:"
if ! .venv/bin/python collector.py --once; then
  echo "La prueba falló. Revisa el mensaje de arriba (token de Cloudflare o datos de .env)."
  echo "Cuando lo corrijas, vuelve a ejecutar: bash install.sh"
  exit 1
fi

echo
echo "== 5/5 Servicio =="
sudo tee /etc/systemd/system/ig-collector.service >/dev/null <<UNIT
[Unit]
Description=Colector de Instagram para ig-follow-tracker
After=network-online.target
Wants=network-online.target

[Service]
User=${USER_NAME}
WorkingDirectory=${DIR}
ExecStart=${DIR}/.venv/bin/python ${DIR}/collector.py
Restart=always
RestartSec=60

[Install]
WantedBy=multi-user.target
UNIT
sudo systemctl daemon-reload
sudo systemctl enable --now ig-collector >/dev/null
sudo systemctl restart ig-collector

echo
echo "Listo: el colector está corriendo y arranca solo si la máquina se reinicia."
echo "Ver lo que hace:  journalctl -u ig-collector -f   (Ctrl+C para salir)"
echo "Ya puedes cerrar esta ventana."
