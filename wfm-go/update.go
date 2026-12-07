package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"
)

const githubRepo = "vtsvw/WFM-by-TSV"

var tagRe = regexp.MustCompile(`^[A-Za-z0-9._-]{1,40}$`)

type updateInfo struct {
	Current   string `json:"current"`
	Latest    string `json:"latest"`
	Tag       string `json:"tag"`
	Available bool   `json:"available"`
	Repo      string `json:"repo"`
}

func (s *Server) handleUpdateCheck(w http.ResponseWriter, r *http.Request) {
	info, err := fetchUpdate()
	w.Header().Set("Content-Type", "application/json")
	if err != nil {
		w.WriteHeader(http.StatusBadGateway)
		_, _ = fmt.Fprintf(w, `{"error":%q,"current":%q}`, err.Error(), AppVersion)
		return
	}
	b, _ := json.Marshal(info)
	_, _ = w.Write(b)
}

func (s *Server) handleUpdateApply(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method", http.StatusMethodNotAllowed)
		return
	}
	info, err := fetchUpdate()
	w.Header().Set("Content-Type", "application/json")
	if err != nil {
		w.WriteHeader(http.StatusBadGateway)
		_, _ = fmt.Fprintf(w, `{"error":%q}`, err.Error())
		return
	}
	if !info.Available {
		_, _ = w.Write([]byte(`{"ok":true,"started":false,"message":"Установлена последняя версия"}`))
		return
	}
	if err := startSelfUpdate(info.Tag, info.Latest, s.cfg); err != nil {
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = fmt.Fprintf(w, `{"error":%q}`, err.Error())
		return
	}
	_, _ = fmt.Fprintf(w, `{"ok":true,"started":true,"latest":%q}`, info.Latest)
}

func fetchUpdate() (updateInfo, error) {
	info := updateInfo{Current: AppVersion, Repo: "https://github.com/" + githubRepo}
	req, err := http.NewRequest(http.MethodGet, "https://api.github.com/repos/"+githubRepo+"/releases/latest", nil)
	if err != nil {
		return info, err
	}
	req.Header.Set("User-Agent", "WFM-by-TSV")
	req.Header.Set("Accept", "application/vnd.github+json")
	client := &http.Client{Timeout: 20 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		return info, err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode >= 300 {
		return info, fmt.Errorf("github %s", resp.Status)
	}
	var rel struct {
		TagName string `json:"tag_name"`
		Name    string `json:"name"`
	}
	if err := json.Unmarshal(body, &rel); err != nil {
		return info, err
	}
	tag := strings.TrimSpace(rel.TagName)
	if tag == "" {
		tag = strings.TrimSpace(rel.Name)
	}
	info.Tag = tag
	info.Latest = strings.TrimPrefix(strings.TrimPrefix(tag, "v"), "V")
	if info.Latest == "" {
		info.Latest = tag
	}
	info.Available = versionNewer(info.Latest, AppVersion)
	return info, nil
}

func versionNewer(latest, current string) bool {
	a, b := versionParts(latest), versionParts(current)
	n := len(a)
	if len(b) > n {
		n = len(b)
	}
	for i := 0; i < n; i++ {
		av, bv := 0, 0
		if i < len(a) {
			av = a[i]
		}
		if i < len(b) {
			bv = b[i]
		}
		if av != bv {
			return av > bv
		}
	}
	return false
}

func versionParts(s string) []int {
	s = strings.TrimSpace(s)
	s = strings.TrimPrefix(strings.TrimPrefix(s, "v"), "V")
	var parts []int
	n := -1
	flush := func() {
		if n >= 0 {
			parts = append(parts, n)
			n = -1
		}
	}
	for _, r := range s {
		if r >= '0' && r <= '9' {
			if n < 0 {
				n = 0
			}
			n = n*10 + int(r-'0')
			continue
		}
		if r == '.' {
			flush()
			continue
		}
		flush()
		break
	}
	flush()
	return parts
}

func startSelfUpdate(tag, expectedVersion string, cfg Config) error {
	if !tagRe.MatchString(tag) {
		return fmt.Errorf("некорректный тег релиза")
	}
	bin, err := os.Executable()
	if err != nil {
		return err
	}
	bin, err = filepath.EvalSymlinks(bin)
	if err != nil {
		return err
	}
	dir := dataDir()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	scriptPath := filepath.Join(dir, "apply-update.sh")
	url := "https://github.com/" + githubRepo + "/archive/refs/tags/" + tag + ".zip"
	port := cfg.Port
	if port == "" {
		port = "9091"
	}
	scheme := "http"
	if cfg.TLSCert != "" && cfg.TLSKey != "" {
		if _, certErr := os.Stat(cfg.TLSCert); certErr == nil {
			if _, keyErr := os.Stat(cfg.TLSKey); keyErr == nil {
				scheme = "https"
			}
		}
	}
	healthURL := fmt.Sprintf("%s://127.0.0.1:%s/api/version", scheme, port)
	backup := filepath.Join(dir, "wfm.previous")
	logPath := filepath.Join(dir, "update.log")
	statusPath := filepath.Join(dir, "update-status.json")

	writeStatus := func(status, message string) error {
		payload, err := json.Marshal(map[string]string{
			"status": status, "message": message, "version": expectedVersion,
			"updatedAt": time.Now().Format(time.RFC3339),
		})
		if err != nil {
			return err
		}
		tmp := statusPath + ".tmp"
		if err := os.WriteFile(tmp, payload, 0o600); err != nil {
			return err
		}
		return os.Rename(tmp, statusPath)
	}
	if err := writeStatus("running", "Подготовка обновления…"); err != nil {
		return err
	}

	script := fmt.Sprintf(`#!/bin/bash
set -Eeuo pipefail
export PATH="/usr/local/go/bin:${PATH}"
DATA_DIR=%q
BIN=%q
BACKUP=%q
LOG_FILE=%q
STATUS_FILE=%q
URL=%q
EXPECTED_VERSION=%q
HEALTH_URL=%q
TMP="$(mktemp -d)"
NEW_BIN="${BIN}.new.$$"
SWAPPED=0
mkdir -p "$DATA_DIR"
exec >>"$LOG_FILE" 2>&1
write_status() {
  printf '{"status":"%%s","message":"%%s","version":"%%s","updatedAt":"%%s"}\n' "$1" "$2" "$EXPECTED_VERSION" "$(date -Is)" > "${STATUS_FILE}.tmp"
  mv -f "${STATUS_FILE}.tmp" "$STATUS_FILE"
}
on_error() {
  rc=$?
  trap - ERR
  echo "Ошибка обновления (код ${rc}) $(date -Is)" >&2
  if [[ "$SWAPPED" == "1" && -f "$BACKUP" ]]; then
    ROLLBACK_BIN="${BIN}.rollback.$$"
    cp -a "$BACKUP" "$ROLLBACK_BIN"
    mv -f "$ROLLBACK_BIN" "$BIN"
    systemctl restart wfm || true
    write_status "error" "Не удалось запустить новую версию. Выполнен откат; подробности в update.log."
  else
    write_status "error" "Сборка или загрузка не удалась. Подробности в update.log."
  fi
  exit "$rc"
}
trap on_error ERR
trap 'rm -rf "$TMP"; rm -f "$NEW_BIN"' EXIT
sleep 1
write_status "running" "Загрузка новой версии…"
curl --connect-timeout 15 --max-time 300 --retry 2 -fsSL -A "WFM-by-TSV" -o "$TMP/src.zip" "$URL"
mkdir -p "$TMP/src"
unzip -q "$TMP/src.zip" -d "$TMP/src"
MAIN="$(find "$TMP/src" -type f -name main.go -print -quit)"
if [[ -z "$MAIN" ]]; then
  echo "В релизе нет main.go" >&2
  false
fi
SRC="${MAIN%%/main.go}"
if [[ ! -f "$SRC/go.mod" ]]; then
  echo "В архиве отсутствует go.mod рядом с main.go" >&2
  false
fi
cd "$SRC"
write_status "running" "Сборка новой версии…"
# ВАЖНО: сборка идёт во временный файл рядом с бинарником. Нельзя писать поверх
# работающего /opt/wfm/wfm: Linux вернёт ETXTBSY (Text file busy).
go build -trimpath -o "$NEW_BIN" .
chmod 0755 "$NEW_BIN"
cp -a "$BIN" "$BACKUP"
write_status "running" "Установка и перезапуск службы…"
# rename в пределах одного каталога атомарно заменяет бинарник, не трогая работающий inode.
mv -f "$NEW_BIN" "$BIN"
SWAPPED=1
systemctl restart wfm
HEALTHY=0
for _ in $(seq 1 45); do
  if curl -kfsS --connect-timeout 2 --max-time 3 "$HEALTH_URL" 2>/dev/null | grep -Fq "\"version\":\"$EXPECTED_VERSION\""; then
    HEALTHY=1
    break
  fi
  sleep 1
done
if [[ "$HEALTHY" != "1" ]]; then
  echo "Новая версия не прошла HTTP-проверку: $HEALTH_URL" >&2
  false
fi
SWAPPED=0
write_status "success" "WFM обновлён до версии $EXPECTED_VERSION."
echo "WFM обновлён до версии $EXPECTED_VERSION $(date -Is)"
`, dir, bin, backup, logPath, statusPath, url, expectedVersion, healthURL)

	if err := os.WriteFile(scriptPath, []byte(script), 0o700); err != nil {
		_ = writeStatus("error", "Не удалось создать скрипт обновления: "+err.Error())
		return err
	}
	unit := fmt.Sprintf("wfm-update-%d", time.Now().UnixNano())
	cmd := exec.Command("systemd-run", "--unit="+unit, "--collect", "--property=RuntimeMaxSec=10min", "bash", scriptPath)
	out, err := cmd.CombinedOutput()
	if err != nil {
		message := fmt.Sprintf("systemd-run: %v %s", err, strings.TrimSpace(string(out)))
		_ = writeStatus("error", message)
		return fmt.Errorf("%s", message)
	}
	return nil
}

func (s *Server) handleUpdateStatus(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	b, err := os.ReadFile(filepath.Join(s.dataDir, "update-status.json"))
	if err != nil {
		_, _ = w.Write([]byte(`{"status":"idle"}`))
		return
	}
	_, _ = w.Write(b)
}
