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
	"sync"
	"time"
)

const githubRepo = "vtsvw/WFM-by-TSV"

var (
	tagRe    = regexp.MustCompile(`^[A-Za-z0-9._-]{1,40}$`)
	updateMu sync.Mutex
)

type updateInfo struct {
	Current   string `json:"current"`
	Latest    string `json:"latest"`
	Tag       string `json:"tag"`
	Available bool   `json:"available"`
	Repo      string `json:"repo"`
}

type updateStatus struct {
	Status    string `json:"status"`
	Message   string `json:"message"`
	Version   string `json:"version,omitempty"`
	UpdatedAt string `json:"updatedAt"`
}

func (s *Server) handleUpdateCheck(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	info, err := fetchUpdate()
	if err != nil {
		w.WriteHeader(http.StatusBadGateway)
		_ = json.NewEncoder(w).Encode(map[string]string{"error": err.Error(), "current": AppVersion})
		return
	}
	_ = json.NewEncoder(w).Encode(info)
}

func (s *Server) handleUpdateApply(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	info, err := fetchUpdate()
	if err != nil {
		w.WriteHeader(http.StatusBadGateway)
		_ = json.NewEncoder(w).Encode(map[string]string{"error": err.Error()})
		return
	}
	if !info.Available {
		_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "started": false, "message": "Установлена последняя версия"})
		return
	}
	if err := startSelfUpdate(info.Tag, info.Latest, s.cfg); err != nil {
		w.WriteHeader(http.StatusInternalServerError)
		_ = json.NewEncoder(w).Encode(map[string]string{"error": err.Error()})
		return
	}
	_ = json.NewEncoder(w).Encode(map[string]any{"ok": true, "started": true, "latest": info.Latest})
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
		return info, fmt.Errorf("не удалось связаться с GitHub: %w", err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return info, fmt.Errorf("не удалось прочитать ответ GitHub: %w", err)
	}
	if resp.StatusCode != http.StatusOK {
		return info, fmt.Errorf("GitHub вернул %s", resp.Status)
	}
	var rel struct {
		TagName string `json:"tag_name"`
		Name    string `json:"name"`
		Draft   bool   `json:"draft"`
		Pre     bool   `json:"prerelease"`
	}
	if err := json.Unmarshal(body, &rel); err != nil {
		return info, fmt.Errorf("неверный ответ GitHub: %w", err)
	}
	if rel.Draft || rel.Pre {
		return info, fmt.Errorf("GitHub вернул не стабильный релиз")
	}
	tag := strings.TrimSpace(rel.TagName)
	if tag == "" {
		tag = strings.TrimSpace(rel.Name)
	}
	if !tagRe.MatchString(tag) {
		return info, fmt.Errorf("GitHub вернул некорректный тег релиза: %q", tag)
	}
	info.Tag = tag
	info.Latest = normalizeVersionTag(tag)
	info.Available = versionNewer(info.Latest, AppVersion)
	return info, nil
}

func normalizeVersionTag(tag string) string {
	tag = strings.TrimSpace(tag)
	tag = strings.TrimPrefix(strings.TrimPrefix(tag, "v"), "V")
	return strings.TrimPrefix(tag, ".")
}

func versionNewer(latest, current string) bool {
	a, b := versionParts(latest), versionParts(current)
	if len(a) == 0 || len(b) == 0 {
		return false
	}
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
	s = normalizeVersionTag(s)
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

func writeUpdateStatus(path, status, message, version string) error {
	payload, err := json.Marshal(updateStatus{
		Status: status, Message: message, Version: version,
		UpdatedAt: time.Now().Format(time.RFC3339),
	})
	if err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return err
	}
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, payload, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}

func startSelfUpdate(tag, expectedVersion string, cfg Config) error {
	if !tagRe.MatchString(tag) {
		return fmt.Errorf("некорректный тег релиза")
	}
	updateMu.Lock()
	defer updateMu.Unlock()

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
	statusPath := filepath.Join(dir, "update-status.json")
	if raw, err := os.ReadFile(statusPath); err == nil {
		var st updateStatus
		if json.Unmarshal(raw, &st) == nil && st.Status == "running" {
			if time.Since(parseStatusTime(st.UpdatedAt)) < 15*time.Minute {
				return fmt.Errorf("обновление уже выполняется")
			}
		}
	}

	port := cfg.Port
	if port == "" {
		port = "9091"
	}
	scheme := "http"
	if cfg.TLSCert != "" && cfg.TLSKey != "" {
		if _, e1 := os.Stat(cfg.TLSCert); e1 == nil {
			if _, e2 := os.Stat(cfg.TLSKey); e2 == nil {
				scheme = "https"
			}
		}
	}
	healthURL := fmt.Sprintf("%s://127.0.0.1:%s/api/version", scheme, port)
	backup := filepath.Join(dir, "wfm.previous")
	logPath := filepath.Join(dir, "update.log")
	scriptPath := filepath.Join(dir, "apply-update.sh")
	url := "https://github.com/" + githubRepo + "/archive/refs/tags/" + tag + ".zip"
	if err := writeUpdateStatus(statusPath, "running", "Подготовка обновления…", expectedVersion); err != nil {
		return err
	}

	script := fmt.Sprintf(`#!/usr/bin/env bash
set -Eeuo pipefail
export PATH="/usr/local/go/bin:${PATH}"
export HOME="${HOME:-/root}"
export XDG_CACHE_HOME="${XDG_CACHE_HOME:-${HOME}/.cache}"
export GOCACHE="${GOCACHE:-${XDG_CACHE_HOME}/go-build}"
export GOPATH="${GOPATH:-${HOME}/go}"
mkdir -p "$GOCACHE" "$GOPATH"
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
exec >>"$LOG_FILE" 2>&1
write_status() {
  python3 - "$STATUS_FILE" "$1" "$2" "$EXPECTED_VERSION" <<'PY'
import json, os, sys, tempfile, datetime
path, status, message, version = sys.argv[1:]
os.makedirs(os.path.dirname(path), exist_ok=True)
data = {"status": status, "message": message, "version": version,
        "updatedAt": datetime.datetime.now().astimezone().isoformat()}
fd, tmp = tempfile.mkstemp(prefix="update-status-", dir=os.path.dirname(path))
with os.fdopen(fd, "w", encoding="utf-8") as f: json.dump(data, f, ensure_ascii=False)
os.replace(tmp, path)
PY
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
    write_status "error" "Новая версия не запустилась. Выполнен откат к предыдущей версии. Подробности в update.log."
  else
    write_status "error" "Загрузка или сборка не удалась. Подробности в update.log."
  fi
  exit "$rc"
}
trap on_error ERR
trap 'rm -rf "$TMP"; rm -f "$NEW_BIN"' EXIT
sleep 1
write_status "running" "Загрузка исходников релиза…"
curl --connect-timeout 15 --max-time 300 --retry 2 -fsSL -A "WFM-by-TSV" -o "$TMP/source.zip" "$URL"
mkdir -p "$TMP/source"
unzip -q "$TMP/source.zip" -d "$TMP/source"
MAIN="$(find "$TMP/source" -type f -name main.go -print -quit)"
if [[ -z "$MAIN" ]]; then echo "В релизе отсутствует main.go" >&2; false; fi
SRC="${MAIN%%/main.go}"
if [[ ! -f "$SRC/go.mod" ]]; then echo "В релизе отсутствует go.mod" >&2; false; fi
cd "$SRC"
write_status "running" "Сборка новой версии…"
go build -trimpath -o "$NEW_BIN" .
chmod 0755 "$NEW_BIN"
if [[ ! -x "$BIN" ]]; then echo "Не найден текущий бинарник: $BIN" >&2; false; fi
cp -a "$BIN" "$BACKUP"
write_status "running" "Атомарная установка и перезапуск…"
# Сначала собираем новый файл, затем атомарно заменяем имя бинарника.
mv -f "$NEW_BIN" "$BIN"
SWAPPED=1
systemctl restart wfm
HEALTHY=0
for _ in $(seq 1 45); do
  if curl -kfsS --connect-timeout 2 --max-time 3 "$HEALTH_URL" 2>/dev/null | grep -Fq '"version":"'"$EXPECTED_VERSION"'"'; then HEALTHY=1; break; fi
  sleep 1
done
if [[ "$HEALTHY" != "1" ]]; then echo "Проверка новой версии не пройдена: $HEALTH_URL" >&2; false; fi
SWAPPED=0
write_status "success" "WFM успешно обновлён до версии $EXPECTED_VERSION." 
echo "Обновление успешно: $EXPECTED_VERSION $(date -Is)"
`, dir, bin, backup, logPath, statusPath, url, expectedVersion, healthURL)

	if err := os.WriteFile(scriptPath, []byte(script), 0o700); err != nil {
		_ = writeUpdateStatus(statusPath, "error", "Не удалось записать сценарий обновления: "+err.Error(), expectedVersion)
		return err
	}
	unit := fmt.Sprintf("wfm-update-%d", time.Now().UnixNano())
	cmd := exec.Command("systemd-run", "--unit="+unit, "--collect", "--property=RuntimeMaxSec=10min", "bash", scriptPath)
	out, err := cmd.CombinedOutput()
	if err != nil {
		message := fmt.Sprintf("Не удалось запустить фоновое обновление: %v %s", err, strings.TrimSpace(string(out)))
		_ = writeUpdateStatus(statusPath, "error", message, expectedVersion)
		return fmt.Errorf("%s", message)
	}
	return nil
}

func parseStatusTime(s string) time.Time {
	t, err := time.Parse(time.RFC3339, s)
	if err != nil {
		return time.Time{}
	}
	return t
}

func (s *Server) handleUpdateStatus(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store, no-cache, must-revalidate")
	b, err := os.ReadFile(filepath.Join(s.dataDir, "update-status.json"))
	if err != nil {
		_, _ = w.Write([]byte(`{"status":"idle"}`))
		return
	}
	var status updateStatus
	if err := json.Unmarshal(b, &status); err != nil {
		_, _ = w.Write([]byte(`{"status":"idle"}`))
		return
	}
	_ = json.NewEncoder(w).Encode(status)
}
