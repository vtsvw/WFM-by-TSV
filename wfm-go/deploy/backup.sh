#!/usr/bin/env bash
set -Eeuo pipefail

DATA_DIR="${WFM_DATA:-/root/.wfm}"
OUT_DIR="${WFM_BACKUP_DIR:-/root/wfm-backups}"
KEEP=7
STAMP="$(date +%Y%m%d-%H%M%S)"
ARCHIVE="${OUT_DIR}/wfm-${STAMP}.tar.gz"
CONFIG="${DATA_DIR}/state.json"

notify() {
  local message="$1"
  [[ -f "$CONFIG" ]] || return 0
  local creds
  creds="$(python3 - "$CONFIG" <<'PY'
import json,sys
try:
 d=json.load(open(sys.argv[1]))
 t=d.get("telegram") or {}
 print((t.get("token") or "")+"\n"+(t.get("chatId") or ""))
except Exception: pass
PY
)"
  local token chat
  token="$(printf '%s' "$creds" | sed -n '1p')"
  chat="$(printf '%s' "$creds" | sed -n '2p')"
  [[ -n "$token" && -n "$chat" ]] || return 0
  curl -fsS --max-time 10 "https://api.telegram.org/bot${token}/sendMessage" \
    --data-urlencode "chat_id=${chat}" --data-urlencode "text=${message}" >/dev/null || true
}

on_error() {
  local code=$?
  notify "⚠️ WFM: ошибка автоматического резервного копирования на сервере $(hostname). Код: ${code}. Проверьте журнал: journalctl -t wfm-backup."
  exit "$code"
}
trap on_error ERR

mkdir -p "$OUT_DIR"
chmod 700 "$OUT_DIR"
[[ -d "$DATA_DIR" ]] || { echo "Каталог данных не найден: $DATA_DIR" >&2; exit 1; }

TMP="${ARCHIVE}.tmp"
tar -C "$(dirname "$DATA_DIR")" -czf "$TMP" "$(basename "$DATA_DIR")"
gzip -t "$TMP"
mv "$TMP" "$ARCHIVE"
chmod 600 "$ARCHIVE"

# Храним семь последних успешных архивов.
mapfile -t OLD < <(find "$OUT_DIR" -maxdepth 1 -type f -name 'wfm-*.tar.gz' -printf '%T@ %p\n' | sort -rn | awk 'NR>7 {$1=""; sub(/^ /,""); print}')
for file in "${OLD[@]}"; do rm -f -- "$file"; done

logger -t wfm-backup "Успешно создан: $ARCHIVE"
echo "Бэкап: $ARCHIVE"
