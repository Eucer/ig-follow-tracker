#!/usr/bin/env bash
# Instala el colector como servicio en Ubuntu (Oracle Cloud). Ejecutar desde esta carpeta:
#   bash install.sh
set -euo pipefail
cd "$(dirname "$0")"
DIR="$(pwd)"
USER_NAME="$(whoami)"

sudo apt-get update -y
sudo apt-get install -y python3-venv python3-pip

python3 -m venv .venv
.venv/bin/pip install --upgrade pip -q
.venv/bin/pip install -r requirements.txt -q

[ -f .env ] || { cp .env.example .env; echo ">> Se creó .env: llénalo con: nano .env"; }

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
sudo systemctl enable ig-collector >/dev/null

echo
echo "Listo. Siguientes pasos:"
echo "  1) nano .env                              (llenar datos)"
echo "  2) .venv/bin/python collector.py --login  (primer inicio de sesión)"
echo "  3) sudo systemctl start ig-collector      (arrancar)"
echo "  4) journalctl -u ig-collector -f          (ver qué hace)"
