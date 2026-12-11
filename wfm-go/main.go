package main

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"embed"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const AppVersion = "1.7.3"

//go:embed web/*
var webRoot embed.FS

type Config struct {
	Port     string `json:"port"`
	User     string `json:"user"`
	PassHash string `json:"passHash"`
	Salt     string `json:"salt"`
	Domain   string `json:"domain,omitempty"`
	TLSCert  string `json:"tlsCert,omitempty"`
	TLSKey   string `json:"tlsKey,omitempty"`
}

type User struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Role     string `json:"role"`
	Login    string `json:"login,omitempty"`
	PassHash string `json:"passHash,omitempty"`
	Salt     string `json:"salt,omitempty"`
	Active   bool   `json:"active"`
}

type AppState struct {
	Version      int              `json:"version"`
	Revision     int64            `json:"revision"`
	Year         int              `json:"year"`
	Start        string           `json:"start"`
	End          string           `json:"end"`
	Anchor       string           `json:"anchor"`
	AnchorWork   bool             `json:"anchorWork"`
	LearnEnabled bool             `json:"learnEnabled"`
	Breaks       []map[string]any `json:"breaks"`
	Learning     map[string]any   `json:"learning"`
	Days         map[string]any   `json:"days"`
	Users        []User           `json:"users"`
	Salary       map[string]any   `json:"salary"`
	Vacation     map[string]any   `json:"vacation"`
}

type Hub struct {
	mu      sync.Mutex
	clients map[chan []byte]struct{}
}

func newHub() *Hub {
	return &Hub{clients: make(map[chan []byte]struct{})}
}

func (h *Hub) subscribe() chan []byte {
	ch := make(chan []byte, 8)
	h.mu.Lock()
	h.clients[ch] = struct{}{}
	h.mu.Unlock()
	return ch
}

func (h *Hub) unsubscribe(ch chan []byte) {
	h.mu.Lock()
	delete(h.clients, ch)
	h.mu.Unlock()
	close(ch)
}

func (h *Hub) broadcast(msg []byte) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for ch := range h.clients {
		select {
		case ch <- msg:
		default:
		}
	}
}

type failEntry struct {
	count int
	until time.Time
}

type Server struct {
	dataDir  string
	cfg      Config
	hub      *Hub
	mu       sync.Mutex
	state    json.RawMessage
	rev      int64
	sessions map[string]time.Time
	sessionInfo map[string]SessionInfo
	peopleMu sync.Mutex
	accounts map[string]EmployeeAccount
	invites map[string]InviteRecord
	fails    map[string]*failEntry
}

func dataDir() string {
	if d := os.Getenv("WFM_DATA"); d != "" {
		return d
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "/var/lib/wfm"
	}
	return filepath.Join(home, ".wfm")
}

func hashPass(salt, pass string) string {
	sum := sha256.Sum256([]byte(salt + ":" + pass))
	return hex.EncodeToString(sum[:])
}

func randomToken(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(b)
}

func clientIP(r *http.Request) string {
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		parts := strings.Split(xff, ",")
		return strings.TrimSpace(parts[0])
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}

func loadConfig(dir string) (Config, error) {
	path := filepath.Join(dir, "config.json")
	b, err := os.ReadFile(path)
	if err != nil {
		return Config{}, err
	}
	var c Config
	if err := json.Unmarshal(b, &c); err != nil {
		return Config{}, err
	}
	if c.Port == "" {
		c.Port = "9091"
	}
	if c.User == "" {
		c.User = "admin"
	}
	return c, nil
}

func saveConfig(dir string, c Config) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	b, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, "config.json"), b, 0o600)
}

func defaultStateJSON() json.RawMessage {
	now := time.Now()
	s := fmt.Sprintf(`{
  "version": 2,
  "revision": 1,
  "year": %d,
  "start": "09:00",
  "end": "21:00",
  "anchor": "2026-12-31",
  "anchorWork": true,
  "learnEnabled": true,
  "breaks": [
    {"id":"b1","name":"Перерыв 1","kind":"rest","at":16,"minutes":10},
    {"id":"lunch","name":"Обед","kind":"lunch","at":50,"minutes":30},
    {"id":"b2","name":"Перерыв 2","kind":"rest","at":75,"minutes":10},
    {"id":"b3","name":"Перерыв 3","kind":"rest","at":90,"minutes":10}
  ],
  "learning": {},
  "days": {},
  "users": [
    {"id":"u1","name":"Я","role":"Оператор","active":true}
  ],
  "salary": {
    "gross": 0,
    "bonusPct": 0
  },
  "vacation": {
    "balance": 0,
    "accrualPerMonth": 2.33,
    "lastAccrual": "%s",
    "blocks": []
  }
}`, now.Year(), now.Format("2006-01-02"))
	return json.RawMessage(s)
}

func (s *Server) loadState() {
	path := filepath.Join(s.dataDir, "state.json")
	b, err := os.ReadFile(path)
	if err != nil {
		s.state = defaultStateJSON()
		s.rev = 1
		_ = s.persistState()
		return
	}
	var env map[string]json.RawMessage
	if err := json.Unmarshal(b, &env); err == nil {
		if st, ok := env["state"]; ok && len(st) > 0 && string(st) != "null" {
			s.state = st
		} else {
			s.state = b
		}
	} else {
		s.state = b
	}
	var meta struct {
		Revision int64 `json:"revision"`
	}
	_ = json.Unmarshal(s.state, &meta)
	if meta.Revision > 0 {
		s.rev = meta.Revision
	} else {
		s.rev = 1
	}
}

func (s *Server) persistState() error {
	if err := os.MkdirAll(s.dataDir, 0o700); err != nil {
		return err
	}
	tmp := filepath.Join(s.dataDir, "state.json.tmp")
	if err := os.WriteFile(tmp, s.state, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, filepath.Join(s.dataDir, "state.json"))
}

func (s *Server) checkAuth(r *http.Request) bool {
	c, err := r.Cookie("wfm_session")
	if err != nil || c.Value == "" {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	exp, ok := s.sessions[c.Value]
	if !ok {
		return false
	}
	if time.Now().After(exp) {
		delete(s.sessions, c.Value)
		delete(s.sessionInfo, c.Value)
		return false
	}
	s.sessions[c.Value] = time.Now().Add(30 * 24 * time.Hour)
	return true
}

func (s *Server) requireAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if s.checkAuth(r) {
			next(w, r)
			return
		}
		if strings.HasPrefix(r.URL.Path, "/api/") {
			http.Error(w, `{"error":"unauthorized"}`, http.StatusUnauthorized)
			return
		}
		http.Redirect(w, r, "/login", http.StatusFound)
	}
}

func (s *Server) isBlocked(ip string) (bool, time.Duration) {
	s.mu.Lock()
	defer s.mu.Unlock()
	e, ok := s.fails[ip]
	if !ok {
		return false, 0
	}
	if time.Now().Before(e.until) {
		return true, time.Until(e.until)
	}
	if e.count >= 3 && time.Now().After(e.until) {
		// reset after lock expires
		delete(s.fails, ip)
	}
	return false, 0
}

func (s *Server) registerFail(ip string) time.Duration {
	s.mu.Lock()
	defer s.mu.Unlock()
	e, ok := s.fails[ip]
	if !ok {
		e = &failEntry{}
		s.fails[ip] = e
	}
	e.count++
	if e.count >= 3 {
		e.until = time.Now().Add(15 * time.Minute)
		e.count = 0
		return 15 * time.Minute
	}
	return 0
}

func (s *Server) clearFails(ip string) {
	s.mu.Lock()
	delete(s.fails, ip)
	s.mu.Unlock()
}

func (s *Server) handleLoginPage(w http.ResponseWriter, r *http.Request) {
	if s.checkAuth(r) {
		http.Redirect(w, r, "/", http.StatusFound)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = w.Write([]byte(strings.ReplaceAll(loginHTML, "__WFM_VERSION__", AppVersion)))
}

func (s *Server) handleLogin(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "method", http.StatusMethodNotAllowed)
		return
	}
	ip := clientIP(r)
	if blocked, left := s.isBlocked(ip); blocked {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusTooManyRequests)
		_, _ = fmt.Fprintf(w, `{"error":"blocked","minutes":%d}`, int(left.Minutes())+1)
		return
	}
	var body struct {
		User string `json:"user"`
		Pass string `json:"pass"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		http.Error(w, `{"error":"bad json"}`, http.StatusBadRequest)
		return
	}
	want := s.cfg.PassHash
	got := hashPass(s.cfg.Salt, body.Pass)
	userOK := subtle.ConstantTimeCompare([]byte(body.User), []byte(s.cfg.User)) == 1
	passOK := subtle.ConstantTimeCompare([]byte(got), []byte(want)) == 1
	var info SessionInfo
	valid := userOK && passOK
	if valid {
		info = SessionInfo{UserID: "admin", Role: "admin", Name: s.cfg.User, Login: s.cfg.User}
	} else {
		info, valid = s.authenticateEmployee(body.User, body.Pass)
	}
	if !valid {
		lock := s.registerFail(ip)
		if lock > 0 {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = fmt.Fprintf(w, `{"error":"blocked","minutes":%d}`, int(lock.Minutes()))
			return
		}
		http.Error(w, `{"error":"invalid"}`, http.StatusUnauthorized)
		return
	}
	s.clearFails(ip)
	s.createSession(w, r, info)
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte(`{"ok":true}`))
}

func (s *Server) handleLogout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie("wfm_session"); err == nil {
		s.mu.Lock()
		delete(s.sessions, c.Value)
		delete(s.sessionInfo, c.Value)
		s.mu.Unlock()
	}
	http.SetCookie(w, &http.Cookie{Name: "wfm_session", Value: "", Path: "/", MaxAge: -1})
	http.Redirect(w, r, "/login", http.StatusFound)
}

func (s *Server) handleStateGet(w http.ResponseWriter, r *http.Request) {
	s.mu.Lock()
	st := s.state
	s.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte(`{"state":`))
	_, _ = w.Write(st)
	_, _ = w.Write([]byte(`}`))
}

func (s *Server) handleStatePut(w http.ResponseWriter, r *http.Request) {
	body, err := io.ReadAll(io.LimitReader(r.Body, 8<<20))
	if err != nil {
		http.Error(w, `{"error":"read"}`, http.StatusBadRequest)
		return
	}
	var incoming struct {
		State    json.RawMessage `json:"state"`
		Revision int64           `json:"revision"`
	}
	if err := json.Unmarshal(body, &incoming); err != nil || len(incoming.State) == 0 {
		incoming.State = body
	}
	var meta struct {
		Revision int64 `json:"revision"`
	}
	_ = json.Unmarshal(incoming.State, &meta)

	s.mu.Lock()
	defer s.mu.Unlock()
	if meta.Revision > 0 && meta.Revision < s.rev {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusConflict)
		_, _ = w.Write([]byte(`{"error":"conflict","state":`))
		_, _ = w.Write(s.state)
		_, _ = w.Write([]byte(`}`))
		return
	}
	if meta.Revision == 0 {
		meta.Revision = s.rev + 1
		var obj map[string]json.RawMessage
		if json.Unmarshal(incoming.State, &obj) == nil {
			obj["revision"] = json.RawMessage(fmt.Sprintf("%d", meta.Revision))
			if b, err := json.Marshal(obj); err == nil {
				incoming.State = b
			}
		}
	}
	s.state = incoming.State
	s.rev = meta.Revision
	if s.rev == 0 { s.rev = 1 }
	var directory struct { Users []User `json:"users"` }
	if json.Unmarshal(s.state, &directory) == nil {
		s.peopleMu.Lock()
		for _, user := range directory.Users {
			if account, exists := s.accounts[user.ID]; exists {
				account.Name, account.Role, account.Active = user.Name, user.Role, user.Active
				s.accounts[user.ID] = account
			}
		}
		_ = s.saveAccountsLocked()
		s.peopleMu.Unlock()
	}
	_ = s.persistState()
	msg, _ := json.Marshal(map[string]json.RawMessage{"state": s.state})
	go s.hub.broadcast(msg)
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte(`{"ok":true}`))
}

func (s *Server) handleEvents(w http.ResponseWriter, r *http.Request) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "no stream", http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	ch := s.hub.subscribe()
	defer s.hub.unsubscribe(ch)

	s.mu.Lock()
	snap, _ := json.Marshal(map[string]json.RawMessage{"state": s.state})
	s.mu.Unlock()
	fmt.Fprintf(w, "data: %s\n\n", snap)
	flusher.Flush()

	ticker := time.NewTicker(25 * time.Second)
	defer ticker.Stop()
	ctx := r.Context()
	for {
		select {
		case <-ctx.Done():
			return
		case msg := <-ch:
			fmt.Fprintf(w, "data: %s\n\n", msg)
			flusher.Flush()
		case <-ticker.C:
			fmt.Fprintf(w, "data: {\"ping\":true}\n\n")
			flusher.Flush()
		}
	}
}

func (s *Server) handleHolidaySource(w http.ResponseWriter, r *http.Request) {
	year := r.URL.Query().Get("year")
	if len(year) != 4 {
		http.Error(w, "invalid year", http.StatusBadRequest)
		return
	}
	url := "https://www.consultant.ru/law/ref/calendar/proizvodstvennye/"
	if year != "2026" {
		url += year + "/"
	}
	ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	req.Header.Set("User-Agent", "Mozilla/5.0 WFM-Calendar/1.4")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		http.Error(w, "ConsultantPlus unavailable", http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		http.Error(w, "ConsultantPlus returned "+resp.Status, http.StatusBadGateway)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "public, max-age=3600")
	_, _ = io.Copy(w, io.LimitReader(resp.Body, 4<<20))
}

func (s *Server) handleBackup(w http.ResponseWriter, r *http.Request) {
	st, err := s.backupForRequest(r)
	if err != nil { http.Error(w, "state unavailable", http.StatusInternalServerError); return }
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Content-Disposition", `attachment; filename="wfm-backup.json"`)
	_, _ = w.Write(st)
}

func (s *Server) handleBackupTelegram(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, `{"error":"method not allowed"}`, http.StatusMethodNotAllowed)
		return
	}

	backup, stateErr := s.backupForRequest(r)
	if stateErr != nil { http.Error(w, `{"error":"Не удалось получить резервную копию"}`, http.StatusInternalServerError); return }

	var settings struct {
		Telegram struct {
			Token  string `json:"token"`
			ChatID string `json:"chatId"`
		} `json:"telegram"`
	}
	var envelope struct { State json.RawMessage `json:"state"` }
	settingsData := backup
	if json.Unmarshal(backup, &envelope) == nil && len(envelope.State) > 0 { settingsData = envelope.State }
	if err := json.Unmarshal(settingsData, &settings); err != nil {
		http.Error(w, `{"error":"Не удалось прочитать данные WFM"}`, http.StatusInternalServerError)
		return
	}
	if strings.TrimSpace(settings.Telegram.Token) == "" || strings.TrimSpace(settings.Telegram.ChatID) == "" {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"error":"Сначала укажите токен бота и Chat ID в настройках Telegram"}`))
		return
	}

	filename := "wfm-backup-" + moscowNow().Format("2006-01-02") + ".json"
	if err := tgDoc(settings.Telegram.Token, settings.Telegram.ChatID, filename, backup, "Резервная копия WFM by TSV · "+AppVersion); err != nil {
		log.Printf("telegram backup send: %v", err)
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.WriteHeader(http.StatusBadGateway)
		_, _ = w.Write([]byte(`{"error":"Telegram не принял резервную копию. Проверьте токен, Chat ID и доступность Telegram."}`))
		return
	}

	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_, _ = w.Write([]byte(`{"ok":true,"message":"Резервная копия отправлена в Telegram"}`))
}

func (s *Server) handleVersion(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	_, _ = fmt.Fprintf(w, `{"version":%q}`, AppVersion)
}

func (s *Server) handleStatic(w http.ResponseWriter, r *http.Request) {
	sub, err := fs.Sub(webRoot, "web")
	if err != nil {
		http.Error(w, "static", http.StatusInternalServerError)
		return
	}
	path := r.URL.Path
	if path == "/" {
		path = "/index.html"
	}
	f, err := sub.Open(strings.TrimPrefix(path, "/"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	_ = f.Close()
	http.FileServer(http.FS(sub)).ServeHTTP(w, r)
}

func main() {
	dir := dataDir()
	_ = os.MkdirAll(dir, 0o700)

	cfg, err := loadConfig(dir)
	if err != nil {
		salt := randomToken(8)
		pass := os.Getenv("WFM_PASS")
		if pass == "" {
			pass = "admin"
		}
		user := os.Getenv("WFM_USER")
		if user == "" {
			user = "admin"
		}
		port := os.Getenv("WFM_PORT")
		if port == "" {
			port = "9091"
		}
		cfg = Config{
			Port:     port,
			User:     user,
			PassHash: hashPass(salt, pass),
			Salt:     salt,
			Domain:   os.Getenv("WFM_DOMAIN"),
		}
		_ = saveConfig(dir, cfg)
		log.Printf("bootstrap config user=%s pass=%s (change via config.json)", user, pass)
	}

	srv := &Server{
		dataDir:  dir,
		cfg:      cfg,
		hub:      newHub(),
		sessions: make(map[string]time.Time),
		sessionInfo: make(map[string]SessionInfo),
		accounts: make(map[string]EmployeeAccount),
		invites: make(map[string]InviteRecord),
		fails:    make(map[string]*failEntry),
	}
	srv.loadState()
	srv.loadPeopleData()
	startServices(srv)

	mux := http.NewServeMux()
	mux.HandleFunc("/login", srv.handleLoginPage)
	mux.HandleFunc("/api/login", srv.handleLogin)
	mux.HandleFunc("/api/register", srv.handleRegister)
	mux.HandleFunc("/invite/", srv.handleInvitePage)
	mux.HandleFunc("/api/session", srv.requireAuth(srv.handleSession))
	mux.HandleFunc("/api/admin/invitations", srv.requireAdmin(srv.handleCreateInvitation))
	mux.HandleFunc("/api/admin/users/", srv.requireAdmin(srv.handleAdminUserRoutes))
	mux.HandleFunc("/api/logout", srv.handleLogout)
	mux.HandleFunc("/api/version", srv.handleVersion)
	mux.HandleFunc("/api/holidays/source", srv.requireAuth(srv.handleHolidaySource))
	mux.HandleFunc("/api/wfm/state", srv.requireAuth(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method {
		case http.MethodGet:
			srv.handleScopedStateGet(w, r)
		case http.MethodPut, http.MethodPost:
			srv.handleScopedStatePut(w, r)
		default:
			http.Error(w, "method", http.StatusMethodNotAllowed)
		}
	}))
	mux.HandleFunc("/api/wfm/events", srv.requireAuth(srv.handleScopedEvents))
	mux.HandleFunc("/api/wfm/backup", srv.requireAdmin(srv.handleBackup))
	mux.HandleFunc("/api/wfm/restore", srv.requireAdmin(srv.handleScopedRestore))
	mux.HandleFunc("/api/wfm/backup/telegram", srv.requireAdmin(srv.handleBackupTelegram))
	mux.HandleFunc("/api/wfm/update/status", srv.requireAuth(srv.requireAdmin(srv.handleUpdateStatus)))
	mux.HandleFunc("/api/wfm/update", srv.requireAdmin(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			srv.handleUpdateApply(w, r)
			return
		}
		srv.handleUpdateCheck(w, r)
	}))
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/login" || strings.HasPrefix(r.URL.Path, "/api/") {
			return
		}
		if r.URL.Path == "/" || r.URL.Path == "/index.html" {
			if !srv.checkAuth(r) {
				http.Redirect(w, r, "/login", http.StatusFound)
				return
			}
		}
		srv.handleStatic(w, r)
	})

	addr := ":" + cfg.Port
	cert, key := cfg.TLSCert, cfg.TLSKey
	if cert != "" && key != "" {
		if _, err := os.Stat(cert); err == nil {
			if _, err := os.Stat(key); err == nil {
				log.Printf("WFM %s HTTPS on %s (imported cert, data=%s)", AppVersion, addr, dir)
				if err := http.ListenAndServeTLS(addr, cert, key, mux); err != nil {
					log.Fatal(err)
				}
				return
			}
		}
		log.Printf("TLS files missing, falling back to HTTP")
	}
	log.Printf("WFM %s listening on %s (data=%s)", AppVersion, addr, dir)
	if err := http.ListenAndServe(addr, mux); err != nil {
		log.Fatal(err)
	}
}

const loginHTML = `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<meta name="theme-color" content="#0b1220"/>
<title>WFM by TSV</title>
<style>
  :root {
    --bg0: #0b1220; --bg1: #152038; --glass: rgba(255,255,255,.08);
    --stroke: rgba(255,255,255,.14); --text: #f4f7ff; --muted: #a9b4cc;
    --accent: #5b9cff; --danger: #ff6b7a;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0; min-height: 100%;
    font-family: Inter, system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
    color: var(--text);
    background:
      radial-gradient(1200px 600px at 10% -10%, #2a4a8c 0%, transparent 55%),
      radial-gradient(900px 500px at 100% 0%, #1a3a6a 0%, transparent 50%),
      linear-gradient(160deg, var(--bg0), var(--bg1));
  }
  .wrap { min-height: 100vh; display: grid; place-items: center; padding: 24px; }
  .card {
    width: min(400px, 100%);
    background: var(--glass); border: 1px solid var(--stroke); border-radius: 28px;
    backdrop-filter: blur(28px) saturate(1.4);
    box-shadow: 0 30px 80px rgba(0,0,0,.45), inset 0 1px 0 rgba(255,255,255,.12);
    padding: 32px 28px 24px;
  }
  .brand { text-align: center; margin-bottom: 28px; }
  .brand h1 { margin: 0; font-size: 28px; font-weight: 700; letter-spacing: -.02em; }
  .brand h1 span { color: var(--accent); font-weight: 600; }
  .brand p { margin: 8px 0 0; color: var(--muted); font-size: 14px; }
  label { display: block; font-size: 12px; color: var(--muted); margin: 14px 0 6px; }
  input {
    width: 100%; padding: 12px 14px; border-radius: 14px;
    border: 1px solid var(--stroke); background: rgba(0,0,0,.25); color: var(--text);
    font-size: 15px; outline: none;
  }
  input:focus { border-color: var(--accent); box-shadow: 0 0 0 3px rgba(91,156,255,.25); }
  button {
    margin-top: 22px; width: 100%; padding: 13px 16px; border: 0; border-radius: 14px;
    background: linear-gradient(180deg, #6aa8ff, #3d7fff);
    color: white; font-weight: 600; font-size: 15px; cursor: pointer;
    box-shadow: 0 10px 24px rgba(61,127,255,.35);
  }
  button:disabled { opacity: .6; cursor: wait; }
  .err { display: none; margin-top: 12px; color: var(--danger); font-size: 13px; text-align: center; }
  .ver { margin-top: 22px; text-align: center; color: var(--muted); font-size: 12px; }
</style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <div class="brand">
        <h1>WFM <span>by TSV</span></h1>
        <p>Управление сменами и перерывами</p>
      </div>
      <form id="f">
        <label for="user">Логин</label>
        <input id="user" name="user" autocomplete="username" required autofocus/>
        <label for="pass">Пароль</label>
        <input id="pass" name="pass" type="password" autocomplete="current-password" required/>
        <button type="submit" id="btn">Войти</button>
        <div class="err" id="err">Неверный логин или пароль</div>
      </form>
      <div class="ver">Версия: __WFM_VERSION__</div>
    </div>
  </div>
  <script>
    const f = document.getElementById('f');
    const err = document.getElementById('err');
    const btn = document.getElementById('btn');
    f.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.style.display = 'none';
      btn.disabled = true;
      try {
        const res = await fetch('/api/login', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            user: document.getElementById('user').value.trim(),
            pass: document.getElementById('pass').value
          })
        });
        const data = await res.json().catch(() => ({}));
        if (res.status === 429) {
          err.textContent = 'IP заблокирован на ' + (data.minutes || 15) + ' мин (3 неверных пароля)';
          err.style.display = 'block';
          btn.disabled = false;
          return;
        }
        if (!res.ok) throw new Error('auth');
        location.href = '/';
      } catch {
        err.textContent = 'Неверный логин или пароль';
        err.style.display = 'block';
        btn.disabled = false;
      }
    });
  </script>
</body>
</html>
`
