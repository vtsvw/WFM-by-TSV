#!/usr/bin/env bash
# Выпуск сертификата Let's Encrypt через DNS-01.
# Порты 80 и 443 не занимаются — проверка идёт TXT-записью у DNS-провайдера.
set -euo pipefail

DOMAIN="${1:-}"
DATA_DIR="${2:-/root/.wfm}"
if [[ -z "$DOMAIN" ]]; then
  echo "Нужен домен: issue-dns01.sh example.com /root/.wfm" >&2
  exit 1
fi

echo "DNS-01 для ${DOMAIN}. Порты 80/443 не используются." >&2
echo "1) Cloudflare API Token" >&2
echo "2) Уже есть сертификат — укажу файлы" >&2
read -r -p "Выбор [1]: " CHOICE
CHOICE="${CHOICE:-1}"

mkdir -p "$DATA_DIR/certs"
CERT="$DATA_DIR/certs/fullchain.pem"
KEY="$DATA_DIR/certs/key.pem"

if [[ "$CHOICE" == "2" ]]; then
  read -r -p "Путь к fullchain.pem: " CERT_IN
  read -r -p "Путь к key.pem: " KEY_IN
  install -m 644 "$CERT_IN" "$CERT"
  install -m 600 "$KEY_IN" "$KEY"
  echo "$CERT"
  echo "$KEY"
  exit 0
fi

read -r -s -p "Cloudflare API Token (Zone.DNS:Edit): " CF_Token
echo
if [[ -z "$CF_Token" ]]; then
  echo "Токен пустой, сертификат не выпущен." >&2
  exit 1
fi
export CF_Token

if [[ ! -x /root/.acme.sh/acme.sh ]]; then
  curl -fsSL https://get.acme.sh | sh -s email="admin@${DOMAIN}"
fi
ACME=/root/.acme.sh/acme.sh

"$ACME" --set-default-ca --server letsencrypt
"$ACME" --issue --dns dns_cf -d "$DOMAIN" --keylength ec-256 || \
  "$ACME" --issue --dns dns_cf -d "$DOMAIN" --keylength ec-256 --force

"$ACME" --install-cert -d "$DOMAIN" \
  --fullchain-file "$CERT" \
  --key-file "$KEY" \
  --reloadcmd "systemctl try-restart wfm"

chmod 644 "$CERT"
chmod 600 "$KEY"
echo "$CERT"
echo "$KEY"
