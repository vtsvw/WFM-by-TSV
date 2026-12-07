#!/usr/bin/env bash
# Выпуск сертификата Let's Encrypt (HTTP-01) и автопродление.
# Порт 80 нужен только на время выпуска и продления. 443 не занимается.
set -euo pipefail

DOMAIN="${1:?нужен домен}"
DATA_DIR="${2:-/root/.wfm}"
EMAIL="${3:-}"

if ! [[ "$DOMAIN" =~ ^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$ ]]; then
  echo "Некорректный домен: ${DOMAIN}" >&2
  exit 1
fi
if [[ -z "$EMAIL" ]]; then
  EMAIL="admin@${DOMAIN}"
fi

if command -v ss >/dev/null 2>&1; then
  if ss -ltn | awk '{print $4}' | grep -Eq ':80$'; then
    echo "Порт 80 занят. Выпуск Let's Encrypt сейчас невозможен." >&2
    echo "Если 80 держит hiddify, оставьте вариант 1: сертификат выпускает hiddify." >&2
    exit 1
  fi
fi

if ! command -v certbot >/dev/null 2>&1; then
  echo "Устанавливаю certbot..." >&2
  if command -v apt-get >/dev/null 2>&1; then
    apt-get update -y
    apt-get install -y certbot
  elif command -v dnf >/dev/null 2>&1; then
    dnf install -y certbot
  else
    echo "Не найден apt-get или dnf. Установите certbot вручную." >&2
    exit 1
  fi
fi

certbot certonly --standalone --preferred-challenges http \
  -d "$DOMAIN" \
  --non-interactive --agree-tos -m "$EMAIL" \
  --keep-until-expiring >&2

LIVE="/etc/letsencrypt/live/${DOMAIN}"
DEST="${DATA_DIR}/certs"
mkdir -p "$DEST" /etc/letsencrypt/renewal-hooks/deploy
cp -L "${LIVE}/fullchain.pem" "${DEST}/fullchain.pem"
cp -L "${LIVE}/privkey.pem" "${DEST}/key.pem"
chmod 600 "${DEST}/fullchain.pem" "${DEST}/key.pem"

cat > /etc/letsencrypt/renewal-hooks/deploy/wfm.sh <<EOF
#!/bin/bash
set -euo pipefail
cp -L "${LIVE}/fullchain.pem" "${DEST}/fullchain.pem"
cp -L "${LIVE}/privkey.pem" "${DEST}/key.pem"
chmod 600 "${DEST}/fullchain.pem" "${DEST}/key.pem"
systemctl restart wfm || true
EOF
chmod 755 /etc/letsencrypt/renewal-hooks/deploy/wfm.sh

if systemctl list-unit-files 2>/dev/null | grep -q '^certbot.timer'; then
  systemctl enable --now certbot.timer >/dev/null 2>&1 || true
else
  ( crontab -l 2>/dev/null | grep -vF 'certbot renew' || true
    echo '15 4 * * * certbot renew --quiet' ) | crontab -
fi

echo "Сертификат выпущен. Продление автоматическое." >&2
echo "${DEST}/fullchain.pem"
echo "${DEST}/key.pem"
