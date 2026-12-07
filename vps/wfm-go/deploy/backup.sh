#!/usr/bin/env bash
set -euo pipefail
DATA_DIR="${WFM_DATA:-/root/.wfm}"
OUT_DIR="${1:-/root}"
STAMP="$(date +%Y%m%d-%H%M%S)"
ARCHIVE="${OUT_DIR}/wfm-backup-${STAMP}.tar.gz"
mkdir -p "$OUT_DIR"
tar -C "$(dirname "$DATA_DIR")" -czf "$ARCHIVE" "$(basename "$DATA_DIR")"
echo "Бэкап: $ARCHIVE"
