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
	if err := startInstallerUpdate(info.Tag, info.Latest, s.cfg); err != nil {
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

func startInstallerUpdate(releaseTag, expectedVersion string, cfg Config) error {
	updateMu.Lock()
	defer updateMu.Unlock()
	dir := dataDir()
	if err := os.MkdirAll(dir, 0o700); err != nil { return err }
	statusPath := filepath.Join(dir, "update-status.json")
	if raw, err := os.ReadFile(statusPath); err == nil {
		var st updateStatus
		if json.Unmarshal(raw, &st) == nil && st.Status == "running" && time.Since(parseStatusTime(st.UpdatedAt)) < 15*time.Minute {
			return fmt.Errorf("обновление уже выполняется")
		}
	}
	port := cfg.Port
	if port == "" { port = "9091" }
	scheme := "http"
	if cfg.TLSCert != "" && cfg.TLSKey != "" {
		if _, e1 := os.Stat(cfg.TLSCert); e1 == nil { if _, e2 := os.Stat(cfg.TLSKey); e2 == nil { scheme = "https" } }
	}
	healthURL := fmt.Sprintf("%s://127.0.0.1:%s/api/version", scheme, port)
	logPath := filepath.Join(dir, "update.log")
	scriptPath := filepath.Join(dir, "apply-update.sh")
	if err := writeUpdateStatus(statusPath, "running", "Подготовка официального установщика…", expectedVersion); err != nil { return err }
	script := fmt.Sprintf(`#!/usr/bin/env bash
set -Eeuo pipefail
export PATH="/usr/local/go/bin:${PATH}"
export HOME="${HOME:-/root}"
export XDG_CACHE_HOME="${XDG_CACHE_HOME:-${HOME}/.cache}"
export GOCACHE="${GOCACHE:-${XDG_CACHE_HOME}/go-build}"
export GOPATH="${GOPATH:-${HOME}/go}"
mkdir -p "$GOCACHE" "$GOPATH"
STATUS_FILE=%q
LOG_FILE=%q
HEALTH_URL=%q
CURRENT_VERSION=%q
RELEASE_TAG=%q
TARGET_VERSION=%q
exec >>"$LOG_FILE" 2>&1
write_status() {
  python3 - "$STATUS_FILE" "$1" "$2" "$3" <<'PY'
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
  echo "Ошибка запуска установщика (код ${rc}) $(date -Is)" >&2
  write_status "error" "Установщик завершился с ошибкой. Подробности в /root/.wfm/update.log." "$CURRENT_VERSION"
  exit "$rc"
}
trap on_error ERR
sleep 1
write_status "running" "Запуск официального установщика GitHub…" "$CURRENT_VERSION"
ARCHIVE="$(mktemp --suffix=.zip)"
STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"; rm -f "$ARCHIVE"' EXIT
curl -fL --retry 2 --connect-timeout 15 --max-time 300 "https://github.com/vtsvw/WFM-by-TSV/archive/refs/tags/${RELEASE_TAG}.zip" -o "$ARCHIVE"
unzip -q "$ARCHIVE" -d "$STAGE"
UPDATE_BIN="$(find "$STAGE" -type f -path '*/deploy/bin/wfm-update' -print -quit)"
[[ -n "$UPDATE_BIN" && -f "$UPDATE_BIN" ]] || { echo "В релизном архиве не найден deploy/bin/wfm-update" >&2; exit 1; }
WFM_EXPECTED_VERSION="$TARGET_VERSION" bash "$UPDATE_BIN" "$ARCHIVE"
write_status "running" "Установщик завершён. Проверяю версию WFM…" "$CURRENT_VERSION"
NEW_VERSION=""
for _ in $(seq 1 60); do
  NEW_VERSION="$(curl -kfsS --connect-timeout 2 --max-time 3 "$HEALTH_URL" 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin).get("version",""))' 2>/dev/null || true)"
  if [[ -n "$NEW_VERSION" && "$NEW_VERSION" == "$TARGET_VERSION" ]]; then break; fi
  sleep 1
done
if [[ -z "$NEW_VERSION" || "$NEW_VERSION" != "$TARGET_VERSION" ]]; then
  echo "Установщик не подтвердил переход с версии $CURRENT_VERSION на новую." >&2
  write_status "error" "Установщик завершился, но новая версия не подтверждена. Проверьте /root/.wfm/update.log." "$CURRENT_VERSION"
  exit 1
fi
write_status "success" "WFM успешно обновлён до версии $NEW_VERSION." "$NEW_VERSION"
echo "Обновление успешно: $NEW_VERSION $(date -Is)"
`, statusPath, logPath, healthURL, AppVersion, releaseTag, expectedVersion)
	if err := os.WriteFile(scriptPath, []byte(script), 0o700); err != nil {
		_ = writeUpdateStatus(statusPath, "error", "Не удалось записать сценарий обновления: "+err.Error(), expectedVersion)
		return err
	}
	unit := fmt.Sprintf("wfm-update-%d", time.Now().UnixNano())
	cmd := exec.Command("systemd-run", "--unit="+unit, "--collect", "--property=RuntimeMaxSec=15min",
		"--setenv=HOME=/root", "--setenv=XDG_CACHE_HOME=/root/.cache",
		"--setenv=GOCACHE=/root/.cache/go-build", "--setenv=GOPATH=/root/go", "bash", scriptPath)
	out, err := cmd.CombinedOutput()
	if err != nil {
		message := fmt.Sprintf("Не удалось запустить установщик в фоне: %v %s", err, strings.TrimSpace(string(out)))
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
