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
	Error     string `json:"error,omitempty"`
}

type updateStatus struct {
	State   string `json:"state"` // idle | running | done | error
	Message string `json:"message"`
	Version string `json:"version,omitempty"`
	At      string `json:"at,omitempty"`
}

func (s *Server) handleUpdateCheck(w http.ResponseWriter, r *http.Request) {
	info, err := fetchUpdate()
	w.Header().Set("Content-Type", "application/json")
	if err != nil {
		w.WriteHeader(http.StatusBadGateway)
		_, _ = fmt.Fprintf(w, `{"error":%q,"current":%q,"available":false}`, err.Error(), AppVersion)
		return
	}
	b, _ := json.Marshal(info)
	_, _ = w.Write(b)
}

func (s *Server) handleUpdateStatus(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	b, _ := json.Marshal(readUpdateStatus())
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
		_, _ = fmt.Fprintf(w, `{"error":%q,"started":false}`, err.Error())
		return
	}
	if !info.Available {
		_, _ = w.Write([]byte(`{"ok":true,"started":false,"message":"Установлена последняя версия"}`))
		return
	}
	if err := startSelfUpdate(info.Tag, info.Latest); err != nil {
		writeUpdateStatus(updateStatus{State: "error", Message: err.Error(), At: time.Now().Format(time.RFC3339)})
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = fmt.Fprintf(w, `{"error":%q,"started":false}`, err.Error())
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
	client := &http.Client{Timeout: 15 * time.Second}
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

func updateStatusPath() string {
	return filepath.Join(dataDir(), "update-status.json")
}

func writeUpdateStatus(st updateStatus) {
	if st.At == "" {
		st.At = time.Now().Format(time.RFC3339)
	}
	b, _ := json.Marshal(st)
	_ = os.WriteFile(updateStatusPath(), b, 0o600)
}

func readUpdateStatus() updateStatus {
	b, err := os.ReadFile(updateStatusPath())
	if err != nil {
		return updateStatus{State: "idle"}
	}
	var st updateStatus
	if json.Unmarshal(b, &st) != nil || st.State == "" {
		return updateStatus{State: "idle"}
	}
	return st
}

func startSelfUpdate(tag, latest string) error {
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
	_ = os.MkdirAll(dir, 0o700)
	scriptPath := filepath.Join(dir, "apply-update.sh")
	logPath := filepath.Join(dir, "update.log")
	statusPath := updateStatusPath()
	url := "https://github.com/" + githubRepo + "/archive/refs/tags/" + tag + ".zip"

	writeUpdateStatus(updateStatus{State: "running", Message: "Загрузка " + latest, Version: latest})

	// Script is written without Go fmt verbs except the injected paths.
	script := `#!/bin/bash
set -euo pipefail
export PATH="/usr/local/go/bin:/usr/bin:${PATH}"
LOG='` + shellQuoteInner(logPath) + `'
STATUS='` + shellQuoteInner(statusPath) + `'
BIN='` + shellQuoteInner(bin) + `'
URL='` + shellQuoteInner(url) + `'
LATEST='` + shellQuoteInner(latest) + `'
exec >>"$LOG" 2>&1
echo "==== $(date -Is) update $LATEST ===="
write_status() {
  local st="$1" msg="$2"
  msg="${msg//\\/\\\\}"
  msg="${msg//\"/\\\"}"
  printf '{"state":"%s","message":"%s","version":"%s","at":"%s"}\n' "$st" "$msg" "$LATEST" "$(date -Is)" > "$STATUS"
}
write_status running "Скачивание исходников"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
curl -fsSL -A "WFM-by-TSV" --connect-timeout 20 --max-time 180 -o "$TMP/src.zip" "$URL"
unzip -q -o "$TMP/src.zip" -d "$TMP/src"
SRC=""
# 1) предпочтительно vps/wfm-go
while IFS= read -r d; do
  SRC="$d"
  break
done < <(find "$TMP/src" -type d -path '*/vps/wfm-go' 2>/dev/null)
# 2) любой каталог с main.go + go.mod + web/app.js (не artifacts)
if [[ -z "$SRC" || ! -f "$SRC/main.go" ]]; then
  SRC=""
  while IFS= read -r d; do
    case "$d" in
      */artifacts/*) continue ;;
    esac
    if [[ -f "$d/go.mod" && -f "$d/web/app.js" ]]; then
      SRC="$d"
      break
    fi
  done < <(find "$TMP/src" -type f -name main.go -printf '%h\n' 2>/dev/null)
fi
if [[ -z "$SRC" || ! -f "$SRC/main.go" ]]; then
  write_status error "В релизе нет исходников WFM (main.go + web)"
  echo "source not found under $TMP/src"
  find "$TMP/src" -name main.go 2>/dev/null || true
  exit 1
fi
echo "SRC=$SRC"
write_status running "Сборка из $SRC"
cd "$SRC"
if ! command -v go >/dev/null 2>&1; then
  write_status error "Go не установлен. Установите: apt install golang-go"
  exit 1
fi
go build -o "$BIN.new" .
mv -f "$BIN.new" "$BIN"
chmod 755 "$BIN"
write_status done "Готово"
systemctl restart wfm || true
`
	if err := os.WriteFile(scriptPath, []byte(script), 0o700); err != nil {
		return err
	}

	unit := fmt.Sprintf("wfm-update-%d", time.Now().Unix())
	cmd := exec.Command("systemd-run", "--unit="+unit, "--collect", "bash", scriptPath)
	out, err := cmd.CombinedOutput()
	if err != nil {
		f, e2 := os.OpenFile(logPath, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
		if e2 == nil {
			_, _ = fmt.Fprintf(f, "systemd-run failed: %v %s\nfallback nohup\n", err, strings.TrimSpace(string(out)))
			_ = f.Close()
		}
		cmd2 := exec.Command("bash", "-c", "nohup bash "+shellQuote(scriptPath)+" >/dev/null 2>&1 &")
		if e3 := cmd2.Start(); e3 != nil {
			return fmt.Errorf("не удалось запустить обновление: %v / %v", err, e3)
		}
		_ = cmd2.Process.Release()
	}
	return nil
}

func shellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

func shellQuoteInner(s string) string {
	return strings.ReplaceAll(s, "'", `'\''`)
}
