#!/usr/bin/env bash
set -euo pipefail

APP_VERSION="1.4~g"
INSTALL_DIR="/opt/wfm"
SERVICE_NAME="wfm"
DATA_DIR="/root/.wfm"

RED='\033[0;31m'
GREEN='\033[0;32m'
CYAN='\033[0;36m'
BOLD='\033[1m'
NC='\033[0m'

echo -e "${BOLD}${CYAN}"
echo "╔══════════════════════════════════════╗"
echo "║          WFM by TSV  installer       ║"
echo "║     WFM by TSV · 1.4~g               ║"
echo "╚══════════════════════════════════════╝"
echo -e "${NC}"

if [[ $EUID -ne 0 ]]; then
  echo -e "${RED}Запустите от root: sudo bash deploy/install.sh${NC}"
  exit 1
fi

IP="$(hostname -I 2>/dev/null | awk '{print $1}')"
if [[ -z "${IP}" ]]; then
  IP="$(curl -4 -s --connect-timeout 3 ifconfig.me 2>/dev/null || echo "ВАШ_IP")"
fi

read -r -p "Порт для WFM [9091]: " PORT
PORT="${PORT:-9091}"
if ! [[ "$PORT" =~ ^[0-9]+$ ]] || (( PORT < 1 || PORT > 65535 )); then
  echo -e "${RED}Некорректный порт${NC}"
  exit 1
fi

read -r -p "Нужен домен? (y/N): " NEED_DOMAIN
NEED_DOMAIN="${NEED_DOMAIN:-n}"
DOMAIN=""
if [[ "$NEED_DOMAIN" =~ ^[YyДд] ]]; then
  read -r -p "Укажите домен (например wfm.example.com): " DOMAIN
  DOMAIN="$(echo "$DOMAIN" | tr -d '[:space:]')"
fi

WANT_TLS="n"
TLS_CERT=""
TLS_KEY=""
echo "HTTPS:"
echo "  1) HTTP, сертификат у hiddify (рекомендуется, порты 80/443 не трогаем)"
echo "  2) Подключить уже выпущенный PEM hiddify (WFM сам слушает HTTPS на своём порту)"
read -r -p "Выбор [1]: " TLS_MODE
TLS_MODE="${TLS_MODE:-1}"
if [[ "$TLS_MODE" == "2" ]]; then
  WANT_TLS="y"
fi

read -r -p "Логин администратора [admin]: " ADMIN_USER
ADMIN_USER="${ADMIN_USER:-admin}"

while true; do
  read -r -s -p "Пароль администратора: " ADMIN_PASS
  echo
  if [[ -z "$ADMIN_PASS" ]]; then
    echo "Пароль не может быть пустым"
    continue
  fi
  read -r -s -p "Повторите пароль: " ADMIN_PASS2
  echo
  if [[ "$ADMIN_PASS" == "$ADMIN_PASS2" ]]; then
    break
  fi
  echo -e "${RED}Пароли не совпадают${NC}"
done

echo
echo -e "${CYAN}Установка...${NC}"

if ! command -v go >/dev/null 2>&1; then
  echo "Устанавливаю Go..."
  ARCH="$(uname -m)"
  case "$ARCH" in
    x86_64) GOARCH=amd64 ;;
    aarch64|arm64) GOARCH=arm64 ;;
    *) echo "Неподдерживаемая архитектура: $ARCH"; exit 1 ;;
  esac
  GO_VER="1.22.10"
  TMP="$(mktemp -d)"
  curl -fsSL "https://go.dev/dl/go${GO_VER}.linux-${GOARCH}.tar.gz" -o "$TMP/go.tgz"
  rm -rf /usr/local/go
  tar -C /usr/local -xzf "$TMP/go.tgz"
  rm -rf "$TMP"
  export PATH="/usr/local/go/bin:$PATH"
  if ! grep -q '/usr/local/go/bin' /etc/profile 2>/dev/null; then
    echo 'export PATH=/usr/local/go/bin:$PATH' >> /etc/profile
  fi
fi
export PATH="/usr/local/go/bin:${PATH:-}"

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

systemctl stop "${SERVICE_NAME}" 2>/dev/null || true

mkdir -p "$INSTALL_DIR" "$DATA_DIR"
if command -v rsync >/dev/null 2>&1; then
  rsync -a --delete --exclude '.git' --exclude 'wfm' "$SRC_DIR/" "$INSTALL_DIR/"
else
  find "$INSTALL_DIR" -mindepth 1 -maxdepth 1 ! -name 'wfm' -exec rm -rf {} + 2>/dev/null || true
  cp -a "$SRC_DIR/." "$INSTALL_DIR/"
fi

cd "$INSTALL_DIR"
echo "Сборка бинарника..."
go build -o "$INSTALL_DIR/wfm" .

SALT="$(openssl rand -hex 8 2>/dev/null || head -c 16 /dev/urandom | xxd -p)"
PASS_HASH="$(printf '%s' "${SALT}:${ADMIN_PASS}" | sha256sum | awk '{print $1}')"

cat > "$DATA_DIR/config.json" <<EOF
{
  "port": "${PORT}",
  "user": "${ADMIN_USER}",
  "passHash": "${PASS_HASH}",
  "salt": "${SALT}",
  "domain": "${DOMAIN}"
}
EOF
chmod 600 "$DATA_DIR/config.json"

if [[ "$WANT_TLS" == "y" ]]; then
  if LINES="$(bash "$INSTALL_DIR/deploy/import-cert.sh" "$DATA_DIR" "$DOMAIN")"; then
    TLS_CERT="$(echo "$LINES" | tail -n 2 | head -n 1)"
    TLS_KEY="$(echo "$LINES" | tail -n 1)"
    cat > "$DATA_DIR/config.json" <<EOF
{
  "port": "${PORT}",
  "user": "${ADMIN_USER}",
  "passHash": "${PASS_HASH}",
  "salt": "${SALT}",
  "domain": "${DOMAIN}",
  "tlsCert": "${TLS_CERT}",
  "tlsKey": "${TLS_KEY}"
}
EOF
    chmod 600 "$DATA_DIR/config.json"
  else
    echo "Сертификат не подключён. Служба останется на HTTP."
    TLS_CERT=""
    TLS_KEY=""
  fi
fi

cat > /etc/systemd/system/${SERVICE_NAME}.service <<EOF
[Unit]
Description=WFM by TSV Shift Calendar
After=network.target

[Service]
Type=simple
User=root
WorkingDirectory=${INSTALL_DIR}
Environment=WFM_DATA=${DATA_DIR}
ExecStart=${INSTALL_DIR}/wfm
Restart=on-failure
RestartSec=3
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable "${SERVICE_NAME}"
systemctl restart "${SERVICE_NAME}"
mkdir -p /usr/local/bin
for cmd in wfm-start wfm-stop wfm-reboot wfm-backup wfm-update wfm-uninstall; do
  install -m 755 "$INSTALL_DIR/deploy/bin/$cmd" "/usr/local/bin/$cmd"
done
# Ежедневный бэкап в 03:15, хранить максимум 7 последних архивов.
mkdir -p /root/wfm-backups
chmod 700 /root/wfm-backups
CRON_LINE="15 3 * * * WFM_DATA=${DATA_DIR} WFM_BACKUP_DIR=/root/wfm-backups /bin/bash ${INSTALL_DIR}/deploy/backup.sh"
( crontab -l 2>/dev/null | grep -vF "${INSTALL_DIR}/deploy/backup.sh" || true
  echo "$CRON_LINE" ) | crontab -
echo "Ежедневный бэкап: 03:15, хранение 7 архивов, уведомление об ошибке в Telegram."

sleep 1

if command -v ufw >/dev/null 2>&1; then
  if ufw status 2>/dev/null | grep -qi 'Status: active'; then
    ufw allow "${PORT}/tcp" >/dev/null 2>&1 || true
    echo "ufw: открыт порт ${PORT}/tcp"
  fi
fi

SCHEME="http"
if [[ -n "$TLS_CERT" && -f "$TLS_CERT" ]]; then SCHEME="https"; fi
if systemctl is-active --quiet "${SERVICE_NAME}"; then
  echo -e "${GREEN}${BOLD}"
  echo "════════════════════════════════════════"
  echo "  WFM by TSV установлен"
  echo "  Версия: ${APP_VERSION}"
  echo "════════════════════════════════════════"
  echo -e "${NC}"
  if [[ -n "$DOMAIN" ]]; then
    echo -e "  Домен:   ${BOLD}${SCHEME}://${DOMAIN}:${PORT}${NC}"
  fi
  echo -e "  IP:      ${BOLD}${SCHEME}://${IP}:${PORT}${NC}"
  echo -e "  Логин:   ${BOLD}${ADMIN_USER}${NC}"
  echo -e "  Данные:  ${DATA_DIR}"
  echo
  echo "  Caddy и DNS-01 не используются. Сертификат выпускает hiddify."
  if [[ "$SCHEME" == "http" && -n "$DOMAIN" ]]; then
    echo "  В hiddify направьте домен на 127.0.0.1:${PORT}"
  fi
  echo
else
  echo -e "${RED}Сервис не запустился. journalctl -u ${SERVICE_NAME} -e${NC}"
  systemctl status "${SERVICE_NAME}" --no-pager || true
  exit 1
fi
