#!/usr/bin/env bash
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "Нужен root: sudo bash" >&2; exit 1; }

REPO="vtsvw/WFM-by-TSV"
INSTALL_DIR="/opt/wfm"

apt-get update -qq
apt-get install -y -qq curl unzip rsync golang-go

TAG=$(curl -fsIL -o /dev/null -w '%{url_effective}' "https://github.com/$REPO/releases/latest" | sed 's#.*/tag/##')
echo "Ставлю версию $TAG"

TMP=$(mktemp -d)
curl -fL -o "$TMP/src.zip" "https://github.com/$REPO/archive/refs/tags/$TAG.zip"
unzip -q "$TMP/src.zip" -d "$TMP"

SRC=$(find "$TMP" -type f -path '*vps/wfm-go/main.go' -printf '%h\n' | head -n 1)
[[ -n "$SRC" ]] || { echo "Не найден vps/wfm-go/main.go" >&2; exit 1; }

mkdir -p "$INSTALL_DIR"
rsync -a --delete --exclude wfm "$SRC/" "$INSTALL_DIR/"
(cd "$INSTALL_DIR" && go build -o wfm .)

cat > /etc/systemd/system/wfm.service <<EOF
[Unit]
Description=WFM by TSV Shift Calendar
After=network.target

[Service]
WorkingDirectory=$INSTALL_DIR
ExecStart=$INSTALL_DIR/wfm
Restart=always

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable --now wfm
rm -rf "$TMP"
systemctl --no-pager --lines=5 status wfm