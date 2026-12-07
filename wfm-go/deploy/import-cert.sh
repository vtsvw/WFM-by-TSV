#!/usr/bin/env bash
# Копирует уже выпущенный сертификат (hiddify / другой PEM).
# Порты 80 и 443 не занимаются, ACME не вызывается.
set -euo pipefail

DATA_DIR="${1:-/root/.wfm}"
DOMAIN="${2:-}"
DEST="$DATA_DIR/certs"
mkdir -p "$DEST"

echo "Ищем готовые сертификаты hiddify..." >&2
FOUND=()
while IFS= read -r f; do
  [[ -n "$f" ]] && FOUND+=("$f")
done < <(find /opt/hiddify-manager /opt/hiddify-config /etc/letsencrypt/live /etc/hiddify \
  -type f \( -name 'fullchain.pem' -o -name 'cert.pem' -o -name 'certificate.crt' \) \
  2>/dev/null | head -n 20 || true)

if ((${#FOUND[@]})); then
  echo "Найдено:" >&2
  i=1
  for f in "${FOUND[@]}"; do
    echo "  $i) $f" >&2
    i=$((i + 1))
  done
fi

read -r -p "Путь к fullchain.pem (пусто — пропустить): " SRC_CERT
if [[ -z "$SRC_CERT" && ${#FOUND[@]} -gt 0 ]]; then
  SRC_CERT="${FOUND[0]}"
  echo "Беру: $SRC_CERT" >&2
fi
if [[ -z "$SRC_CERT" || ! -f "$SRC_CERT" ]]; then
  echo "Файл сертификата не найден." >&2
  exit 1
fi

DIR_CERT="$(dirname "$SRC_CERT")"
CANDIDATES=(
  "$DIR_CERT/privkey.pem"
  "$DIR_CERT/key.pem"
  "$DIR_CERT/private.key"
)
SRC_KEY=""
for c in "${CANDIDATES[@]}"; do
  if [[ -f "$c" ]]; then SRC_KEY="$c"; break; fi
done
read -r -p "Путь к ключу [${SRC_KEY}]: " KEY_IN
KEY_IN="${KEY_IN:-$SRC_KEY}"
if [[ -z "$KEY_IN" || ! -f "$KEY_IN" ]]; then
  echo "Файл ключа не найден." >&2
  exit 1
fi

cp -f "$SRC_CERT" "$DEST/fullchain.pem"
cp -f "$KEY_IN" "$DEST/key.pem"
chmod 600 "$DEST/fullchain.pem" "$DEST/key.pem"
echo "Сертификат скопирован в $DEST (выпуск не выполнялся)." >&2
echo "$DEST/fullchain.pem"
echo "$DEST/key.pem"
