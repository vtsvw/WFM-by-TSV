#!/usr/bin/env bash
# Совместимая точка входа для локальной Linux-установки.
# Использует тот же проверенный установщик, что и серверная установка.
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec bash "$SCRIPT_DIR/install.sh" "$@"
