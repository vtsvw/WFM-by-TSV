#!/usr/bin/env bash
# Ставит WFM как службу на своём порту.
# Намеренно не ставит Caddy и не пишет Caddyfile: 80/443 занимает hiddify-manager.
set -euo pipefail
if [[ ${EUID} -ne 0 ]]; then echo "Запусти от root"; exit 1; fi
PORT="${WFM_PORT:-9091}"
apt-get update && apt-get install -y golang-go
ROOT=/opt/wfm
mkdir -p "$ROOT" "$ROOT/data"
cp -a . "$ROOT/"
cd "$ROOT"
go build -o "$ROOT/wfm" .
cat > /etc/systemd/system/wfm.service <<UNIT
[Unit]
Description=WFM Shift Calendar
After=network.target
[Service]
Type=simple
WorkingDirectory=/opt/wfm
Environment=WFM_ADDR=:${PORT}
Environment=WFM_DATA_DIR=/opt/wfm/data
ExecStart=/opt/wfm/wfm
Restart=always
RestartSec=3
User=root
NoNewPrivileges=true
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now wfm
if command -v ufw >/dev/null && ufw status 2>/dev/null | grep -q "Status: active"; then ufw allow "${PORT}/tcp"; fi
echo "WFM слушает только порт ${PORT}. Caddy не установлен, порты 80/443 не менялись."
echo "Адрес: http://$(hostname -I | awk '{print $1}'):${PORT}"
