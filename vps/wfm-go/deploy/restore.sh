#!/usr/bin/env bash
set -euo pipefail
if [[ $# -lt 1 ]]; then
  echo "Usage: $0 /path/to/wfm-backup-....tar.gz"
  exit 1
fi
ARCHIVE="$1"
DATA_DIR="${WFM_DATA:-/root/.wfm}"
systemctl stop wfm 2>/dev/null || true
mkdir -p "$(dirname "$DATA_DIR")"
tar -C "$(dirname "$DATA_DIR")" -xzf "$ARCHIVE"
systemctl start wfm 2>/dev/null || true
echo "Восстановлено в $DATA_DIR"
