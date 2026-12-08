package main

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"
)

type SessionInfo struct {
	UserID string "json:\"id\""
	Role   string "json:\"role\""
	Name   string "json:\"name\""
	Login  string "json:\"login\""
}
type EmployeeAccount struct {
	ID       string "json:\"id\""
	Login    string "json:\"login\""
	Name     string "json:\"name\""
	Role     string "json:\"role\""
	PassHash string "json:\"passHash\""
	Salt     string "json:\"salt\""
	Active   bool   "json:\"active\""
}
type InviteRecord struct {
	ID        string    "json:\"id\""
	Name      string    "json:\"name\""
	Role      string    "json:\"role\""
	CreatedAt time.Time "json:\"createdAt\""
	ExpiresAt time.Time "json:\"expiresAt\""
}

func (s *Server) accountsPath() string { return filepath.Join(s.dataDir, "accounts.json") }
func (s *Server) invitesPath() string { return filepath.Join(s.dataDir, "invitations.json") }
func employeeStatePath(dataDir, id string) string { return filepath.Join(dataDir, "people", id+".json") }

func writeJSONAtomic(path string, value any) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil { return err }
	data, err := json.MarshalIndent(value, "", "  ")
	if err != nil { return err }
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o600); err != nil { return err }
	return os.Rename(tmp, path)
}
func (s *Server) loadPeopleData() {
	s.peopleMu.Lock()
	defer s.peopleMu.Unlock()
	s.accounts = make(map[string]EmployeeAccount)
	s.invites = make(map[string]InviteRecord)
	if data, err := os.ReadFile(s.accountsPath()); err == nil { _ = json.Unmarshal(data, &s.accounts) }
	if data, err := os.ReadFile(s.invitesPath()); err == nil { _ = json.Unmarshal(data, &s.invites) }
	if s.accounts == nil { s.accounts = make(map[string]EmployeeAccount) }
	if s.invites == nil { s.invites = make(map[string]InviteRecord) }
}
func (s *Server) saveAccountsLocked() error { return writeJSONAtomic(s.accountsPath(), s.accounts) }
func (s *Server) saveInvitesLocked() error { return writeJSONAtomic(s.invitesPath(), s.invites) }

func (s *Server) sessionFor(r *http.Request) (SessionInfo, bool) {
	if !s.checkAuth(r) { return SessionInfo{}, false }
	c, err := r.Cookie("wfm_session")
	if err != nil { return SessionInfo{}, false }
	s.mu.Lock()
	info, ok := s.sessionInfo[c.Value]
	s.mu.Unlock()
	return info, ok
}
func (s *Server) requireAdmin(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		info, ok := s.sessionFor(r)
		if !ok { http.Error(w, "{\"error\":\"unauthorized\"}", http.StatusUnauthorized); return }
		if info.Role != "admin" { http.Error(w, "{\"error\":\"forbidden\"}", http.StatusForbidden); return }
		next(w, r)
	}
}
func (s *Server) createSession(w http.ResponseWriter, r *http.Request, info SessionInfo) {
	token := randomToken(32)
	s.mu.Lock()
	s.sessions[token] = time.Now().Add(30 * 24 * time.Hour)
	s.sessionInfo[token] = info
	s.mu.Unlock()
	secure := r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
	http.SetCookie(w, &http.Cookie{Name:"wfm_session", Value:token, Path:"/", HttpOnly:true, Secure:secure, SameSite:http.SameSiteLaxMode, MaxAge:30*24*3600})
}
func hashEmployeePass(salt, pass string) string {
	value := sha256.Sum256([]byte(salt + ":" + pass))
	buf := make([]byte, 0, len(value)+len(salt))
	for i := 0; i < 120000; i++ {
		buf = buf[:0]
		buf = append(buf, value[:]...)
		buf = append(buf, salt...)
		value = sha256.Sum256(buf)
	}
	return hex.EncodeToString(value[:])
}

func (s *Server) authenticateEmployee(login, pass string) (SessionInfo, bool) {
	s.peopleMu.Lock()
	defer s.peopleMu.Unlock()
	needle := strings.ToLower(strings.TrimSpace(login))
	for _, account := range s.accounts {
		if !account.Active || strings.ToLower(account.Login) != needle { continue }
		got := hashEmployeePass(account.Salt, pass)
		if subtle.ConstantTimeCompare([]byte(got), []byte(account.PassHash)) == 1 {
			return SessionInfo{UserID:account.ID, Role:"employee", Name:account.Name, Login:account.Login}, true
		}
	}
	return SessionInfo{}, false
}
type FullBackup struct {
	Format string "json:\"format\""
	Version string "json:\"version\""
	State json.RawMessage "json:\"state\""
	Accounts map[string]EmployeeAccount "json:\"accounts\""
	Invites map[string]InviteRecord "json:\"invitations\""
	People map[string]json.RawMessage "json:\"people\""
}

func (s *Server) backupForRequest(r *http.Request) ([]byte, error) {
	info, ok := s.sessionFor(r)
	if !ok { return nil, fmt.Errorf("unauthorized") }
	if info.Role != "admin" {
		state, err := s.employeeState(info.UserID, info.Name, info.Role)
		return []byte(state), err
	}
	s.mu.Lock()
	state := append(json.RawMessage(nil), s.state...)
	s.mu.Unlock()
	s.peopleMu.Lock()
	accounts := make(map[string]EmployeeAccount, len(s.accounts))
	for id, account := range s.accounts { accounts[id] = account }
	invites := make(map[string]InviteRecord, len(s.invites))
	for key, invite := range s.invites { invites[key] = invite }
	people := make(map[string]json.RawMessage, len(accounts))
	for id := range accounts {
		if data, err := os.ReadFile(employeeStatePath(s.dataDir, id)); err == nil && json.Valid(data) {
			people[id] = append(json.RawMessage(nil), data...)
		}
	}
	s.peopleMu.Unlock()
	return json.MarshalIndent(FullBackup{Format:"wfm-full-backup-v1", Version:AppVersion, State:state, Accounts:accounts, Invites:invites, People:people}, "", "  ")
}

func (s *Server) handleScopedRestore(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost { http.Error(w, "{\"error\":\"method\"}", http.StatusMethodNotAllowed); return }
	body, err := io.ReadAll(io.LimitReader(r.Body, 32<<20))
	if err != nil { http.Error(w, "{\"error\":\"read\"}", http.StatusBadRequest); return }
	var backup FullBackup
	if err := json.Unmarshal(body, &backup); err != nil { http.Error(w, "{\"error\":\"Некорректный файл резервной копии\"}", http.StatusBadRequest); return }
	if backup.Format != "wfm-full-backup-v1" {
		if !json.Valid(body) { http.Error(w, "{\"error\":\"Некорректный файл резервной копии\"}", http.StatusBadRequest); return }
		var state map[string]json.RawMessage
		if err := json.Unmarshal(body, &state); err != nil || state == nil { http.Error(w, "{\"error\":\"Некорректный файл резервной копии\"}", http.StatusBadRequest); return }
		s.mu.Lock()
		var currentMeta struct { Revision int64 "json:\"revision\"" }
		_ = json.Unmarshal(s.state, &currentMeta)
		revision := currentMeta.Revision + 1
		s.rev = revision
		state["revision"], _ = json.Marshal(revision)
		restored, marshalErr := json.Marshal(state)
		if marshalErr == nil {
			s.state = restored
			s.peopleMu.Lock()
			var restoredUsers []User
			_ = json.Unmarshal(state["users"], &restoredUsers)
			for _, user := range restoredUsers {
				if account, exists := s.accounts[user.ID]; exists {
					account.Name, account.Role, account.Active = user.Name, user.Role, user.Active
					s.accounts[user.ID] = account
				}
			}
			_ = s.saveAccountsLocked()
			s.peopleMu.Unlock()
			err = s.persistState()
			msg, _ := json.Marshal(map[string]json.RawMessage{"state":s.state})
			go s.hub.broadcast(msg)
		}
		s.mu.Unlock()
		if marshalErr != nil || err != nil { http.Error(w, "{\"error\":\"Не удалось восстановить данные\"}", http.StatusInternalServerError); return }
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte("{\"ok\":true,\"message\":\"Данные восстановлены\"}"))
		return
	}
	if len(backup.State) == 0 || !json.Valid(backup.State) || backup.Accounts == nil || backup.People == nil {
		http.Error(w, "{\"error\":\"Резервная копия неполная или повреждена\"}", http.StatusBadRequest); return
	}
	for id, account := range backup.Accounts {
		if id == "" || account.ID != id || strings.ContainsAny(id, "/\\") || account.Login == "" || account.PassHash == "" || account.Salt == "" {
			http.Error(w, "{\"error\":\"В резервной копии обнаружена некорректная учётная запись\"}", http.StatusBadRequest); return
		}
	}
	for id, state := range backup.People {
		if _, ok := backup.Accounts[id]; !ok || strings.ContainsAny(id, "/\\") || !json.Valid(state) {
			http.Error(w, "{\"error\":\"В резервной копии обнаружен некорректный профиль\"}", http.StatusBadRequest); return
		}
	}
	s.peopleMu.Lock()
	if err = writeJSONAtomic(s.accountsPath(), backup.Accounts); err == nil { err = writeJSONAtomic(s.invitesPath(), backup.Invites) }
	if err == nil {
		if err = os.MkdirAll(filepath.Join(s.dataDir, "people"), 0o700); err == nil {
			var entries []os.DirEntry
			entries, err = os.ReadDir(filepath.Join(s.dataDir, "people"))
			if err == nil {
				for _, entry := range entries {
					if !entry.IsDir() && strings.HasSuffix(entry.Name(), ".json") {
						id := strings.TrimSuffix(entry.Name(), ".json")
						if _, keep := backup.People[id]; !keep { _ = os.Remove(filepath.Join(s.dataDir, "people", entry.Name())) }
					}
				}
				for id, state := range backup.People {
					if err = writeJSONAtomic(employeeStatePath(s.dataDir, id), state); err != nil { break }
				}
			}
		}
	}
	if err == nil { s.accounts, s.invites = backup.Accounts, backup.Invites }
	s.peopleMu.Unlock()
	if err != nil { http.Error(w, "{\"error\":\"Не удалось восстановить учётные записи и профили\"}", http.StatusInternalServerError); return }
	s.mu.Lock()
	s.state = append(json.RawMessage(nil), backup.State...)
	var meta struct { Revision int64 "json:\"revision\"" }
	_ = json.Unmarshal(s.state, &meta)
	s.rev = meta.Revision
	s.peopleMu.Lock()
	for token, session := range s.sessionInfo {
		if session.Role == "employee" { if _, exists := s.accounts[session.UserID]; !exists { delete(s.sessionInfo, token); delete(s.sessions, token) } }
	}
	s.peopleMu.Unlock()
	err = s.persistState()
	s.mu.Unlock()
	if err != nil { http.Error(w, "{\"error\":\"Профили восстановлены, но не удалось записать общее состояние\"}", http.StatusInternalServerError); return }
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte("{\"ok\":true,\"message\":\"Резервная копия WFM полностью восстановлена\"}"))
}

func (s *Server) handleSession(w http.ResponseWriter, r *http.Request) {
	info, ok := s.sessionFor(r)
	if !ok { http.Error(w, "{\"error\":\"unauthorized\"}", http.StatusUnauthorized); return }
	if info.Role == "employee" {
		s.peopleMu.Lock()
		if account, exists := s.accounts[info.UserID]; exists { info.Name, info.Login = account.Name, account.Login }
		s.peopleMu.Unlock()
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(info)
}
func (s *Server) employeeMeta(id, fallbackName string) (string, string) {
	s.peopleMu.Lock()
	account, ok := s.accounts[id]
	s.peopleMu.Unlock()
	if ok { return account.Name, account.Role }
	return fallbackName, "Сотрудник"
}

func (s *Server) employeeState(id, name, role string) (json.RawMessage, error) {
	s.peopleMu.Lock()
	defer s.peopleMu.Unlock()
	path := employeeStatePath(s.dataDir, id)
	if data, err := os.ReadFile(path); err == nil && len(data) > 0 { return json.RawMessage(data), nil }
	raw := defaultStateJSON()
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(raw, &obj); err != nil { return nil, err }
	users, _ := json.Marshal([]User{{ID:id, Name:name, Role:role, Active:true}})
	obj["users"] = users
	profile, _ := json.Marshal(map[string]string{"name": name, "role": role, "phone": "", "email": ""})
	obj["profile"] = profile
	obj["telegram"] = json.RawMessage("{\"token\":\"\",\"chatId\":\"\",\"enabled\":false}")
	data, err := json.Marshal(obj)
	if err != nil { return nil, err }
	if err := writeJSONAtomic(path, json.RawMessage(data)); err != nil { return nil, err }
	return json.RawMessage(data), nil
}
func (s *Server) stateForRequest(r *http.Request) (json.RawMessage, error) {
	info, ok := s.sessionFor(r)
	if !ok { return nil, fmt.Errorf("unauthorized") }
	if info.Role == "admin" {
		s.mu.Lock()
		defer s.mu.Unlock()
		return append(json.RawMessage(nil), s.state...), nil
	}
	name, role := s.employeeMeta(info.UserID, info.Name)
	return s.employeeState(info.UserID, name, role)
}
func (s *Server) handleScopedStateGet(w http.ResponseWriter, r *http.Request) {
	info, ok := s.sessionFor(r)
	if !ok { http.Error(w, "{\"error\":\"unauthorized\"}", http.StatusUnauthorized); return }
	if info.Role == "admin" { s.handleStateGet(w, r); return }
	name, role := s.employeeMeta(info.UserID, info.Name)
	st, err := s.employeeState(info.UserID, name, role)
	if err != nil { http.Error(w, "{\"error\":\"state unavailable\"}", http.StatusInternalServerError); return }
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte("{\"state\":"))
	_, _ = w.Write(st)
	_, _ = w.Write([]byte("}"))
}
func (s *Server) handleScopedStatePut(w http.ResponseWriter, r *http.Request) {
	info, ok := s.sessionFor(r)
	if !ok { http.Error(w, "{\"error\":\"unauthorized\"}", http.StatusUnauthorized); return }
	if info.Role == "admin" { s.handleStatePut(w, r); return }
	body, err := io.ReadAll(io.LimitReader(r.Body, 8<<20))
	if err != nil { http.Error(w, "{\"error\":\"read\"}", http.StatusBadRequest); return }
	var incoming struct { State json.RawMessage "json:\"state\"" }
	if err := json.Unmarshal(body, &incoming); err != nil || len(incoming.State) == 0 { incoming.State = body }
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(incoming.State, &obj); err != nil || obj == nil { http.Error(w, "{\"error\":\"bad state\"}", http.StatusBadRequest); return }
	employeeName, employeeRole := s.employeeMeta(info.UserID, info.Name)
	current, err := s.employeeState(info.UserID, employeeName, employeeRole)
	if err != nil { http.Error(w, "{\"error\":\"state unavailable\"}", http.StatusInternalServerError); return }
	var oldMeta struct { Revision int64 "json:\"revision\"" }
	_ = json.Unmarshal(current, &oldMeta)
	var newMeta struct { Revision int64 "json:\"revision\"" }
	_ = json.Unmarshal(incoming.State, &newMeta)
	if newMeta.Revision > 0 && newMeta.Revision < oldMeta.Revision {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusConflict)
		_, _ = w.Write([]byte("{\"error\":\"conflict\",\"state\":"))
		_, _ = w.Write(current)
		_, _ = w.Write([]byte("}"))
		return
	}
	if newMeta.Revision <= oldMeta.Revision { newMeta.Revision = oldMeta.Revision + 1 }
	rev, _ := json.Marshal(newMeta.Revision)
	obj["revision"] = rev

	var profile struct { Name string "json:\"name\""; Role string "json:\"role\""; Phone string "json:\"phone\""; Email string "json:\"email\"" }
	_ = json.Unmarshal(obj["profile"], &profile)
	profile.Name, profile.Role = strings.TrimSpace(profile.Name), strings.TrimSpace(profile.Role)
	if profile.Name == "" { profile.Name = employeeName }
	if profile.Role == "" { profile.Role = employeeRole }
	if len(profile.Name) > 80 { profile.Name = profile.Name[:80] }
	if len(profile.Role) > 80 { profile.Role = profile.Role[:80] }
	if len(profile.Phone) > 40 { profile.Phone = profile.Phone[:40] }
	if len(profile.Email) > 120 { profile.Email = profile.Email[:120] }
	obj["profile"], _ = json.Marshal(profile)
	ownUser, _ := json.Marshal([]User{{ID:info.UserID, Name:profile.Name, Role:profile.Role, Active:true}})
	obj["users"] = ownUser
	saved, err := json.Marshal(obj)
	if err != nil { http.Error(w, "{\"error\":\"bad state\"}", http.StatusBadRequest); return }

	s.peopleMu.Lock()
	err = writeJSONAtomic(employeeStatePath(s.dataDir, info.UserID), json.RawMessage(saved))
	if err == nil {
		if account, exists := s.accounts[info.UserID]; exists {
			account.Name, account.Role = profile.Name, profile.Role
			s.accounts[info.UserID] = account
			err = s.saveAccountsLocked()
		}
	}
	s.peopleMu.Unlock()
	if err != nil { http.Error(w, "{\"error\":\"save failed\"}", http.StatusInternalServerError); return }

	s.mu.Lock()
	var adminState map[string]json.RawMessage
	_ = json.Unmarshal(s.state, &adminState)
	var adminUsers []User
	_ = json.Unmarshal(adminState["users"], &adminUsers)
	for i := range adminUsers {
		if adminUsers[i].ID == info.UserID { adminUsers[i].Name, adminUsers[i].Role = profile.Name, profile.Role }
	}
	adminState["users"], _ = json.Marshal(adminUsers)
	var adminRevision int64
	_ = json.Unmarshal(adminState["revision"], &adminRevision)
	adminRevision++
	s.rev = adminRevision
	adminState["revision"], _ = json.Marshal(adminRevision)
	if updated, marshalErr := json.Marshal(adminState); marshalErr == nil { s.state = updated; _ = s.persistState(); msg, _ := json.Marshal(map[string]json.RawMessage{"state":s.state}); go s.hub.broadcast(msg) }
	s.mu.Unlock()

	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte("{\"ok\":true}"))
}

func (s *Server) handleScopedEvents(w http.ResponseWriter, r *http.Request) {
	info, ok := s.sessionFor(r)
	if !ok { http.Error(w, "unauthorized", http.StatusUnauthorized); return }
	if info.Role == "admin" { s.handleEvents(w, r); return }
	flusher, ok := w.(http.Flusher)
	if !ok { http.Error(w, "no stream", http.StatusInternalServerError); return }
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	lastRevision := int64(-1)
	poll := time.NewTicker(2 * time.Second)
	defer poll.Stop()
	ping := time.NewTicker(25 * time.Second)
	defer ping.Stop()
	for {
		select {
		case <-r.Context().Done(): return
		case <-poll.C:
			name, role := s.employeeMeta(info.UserID, info.Name)
			st, err := s.employeeState(info.UserID, name, role)
			if err != nil { continue }
			var meta struct { Revision int64 "json:\"revision\"" }
			_ = json.Unmarshal(st, &meta)
			if meta.Revision != lastRevision {
				msg, _ := json.Marshal(map[string]json.RawMessage{"state":st})
				fmt.Fprintf(w, "data: %s\n\n", msg)
				flusher.Flush()
				lastRevision = meta.Revision
			}
		case <-ping.C:
			fmt.Fprint(w, "data: {\"ping\":true}\n\n")
			flusher.Flush()
		}
	}
}
func (s *Server) handleCreateInvitation(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost { http.Error(w, "{\"error\":\"method\"}", http.StatusMethodNotAllowed); return }
	var body struct { Name string "json:\"name\""; Role string "json:\"role\"" }
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil { http.Error(w, "{\"error\":\"bad json\"}", http.StatusBadRequest); return }
	body.Name, body.Role = strings.TrimSpace(body.Name), strings.TrimSpace(body.Role)
	if body.Name == "" || len(body.Name) > 80 { http.Error(w, "{\"error\":\"Укажите имя до 80 символов\"}", http.StatusBadRequest); return }
	if body.Role == "" { body.Role = "Сотрудник" }
	if len(body.Role) > 80 { http.Error(w, "{\"error\":\"Название должности слишком длинное\"}", http.StatusBadRequest); return }
	id, token := "u"+randomToken(8), randomToken(32)
	hash := sha256.Sum256([]byte(token))
	hashKey := hex.EncodeToString(hash[:])
	now := time.Now().UTC()
	invite := InviteRecord{ID:id, Name:body.Name, Role:body.Role, CreatedAt:now, ExpiresAt:now.Add(48*time.Hour)}
	s.peopleMu.Lock()
	s.invites[hashKey] = invite
	if err := s.saveInvitesLocked(); err != nil {
		delete(s.invites, hashKey)
		s.peopleMu.Unlock()
		http.Error(w, "{\"error\":\"Не удалось сохранить приглашение\"}", http.StatusInternalServerError)
		return
	}
	s.peopleMu.Unlock()
	s.mu.Lock()
	var state map[string]json.RawMessage
	if err := json.Unmarshal(s.state, &state); err != nil || state == nil {
		s.mu.Unlock()
		s.peopleMu.Lock(); delete(s.invites, hashKey); _ = s.saveInvitesLocked(); s.peopleMu.Unlock()
		http.Error(w, "{\"error\":\"Не удалось обновить список сотрудников\"}", http.StatusInternalServerError)
		return
	}
	var users []User
	_ = json.Unmarshal(state["users"], &users)
	if len(users) >= 40 {
		s.mu.Unlock()
		s.peopleMu.Lock(); delete(s.invites, hashKey); _ = s.saveInvitesLocked(); s.peopleMu.Unlock()
		http.Error(w, "{\"error\":\"Достигнут лимит в 40 сотрудников\"}", http.StatusConflict)
		return
	}
	users = append(users, User{ID:id, Name:body.Name, Role:body.Role, Active:false})
	state["users"], _ = json.Marshal(users)
	var revision int64
	_ = json.Unmarshal(state["revision"], &revision)
	revision++
	s.rev = revision
	state["revision"], _ = json.Marshal(revision)
	updated, marshalErr := json.Marshal(state)
	if marshalErr == nil {
		s.state = updated
		marshalErr = s.persistState()
	}
	if marshalErr != nil {
		s.mu.Unlock()
		s.peopleMu.Lock(); delete(s.invites, hashKey); _ = s.saveInvitesLocked(); s.peopleMu.Unlock()
		http.Error(w, "{\"error\":\"Не удалось сохранить список сотрудников\"}", http.StatusInternalServerError)
		return
	}
	msg, _ := json.Marshal(map[string]json.RawMessage{"state":s.state})
	go s.hub.broadcast(msg)
	s.mu.Unlock()
	scheme := "http"
	if r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https") || strings.TrimSpace(s.cfg.Domain) != "" { scheme = "https" }
	host := strings.TrimSpace(s.cfg.Domain)
	if host == "" { host = r.Host }
	host = strings.TrimSuffix(strings.TrimPrefix(strings.TrimPrefix(host, "https://"), "http://"), "/")
	url := scheme + "://" + host + "/invite/" + token
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{"ok":true, "url":url, "expiresAt":invite.ExpiresAt})
}
func (s *Server) handleAdminDeleteUser(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodDelete { http.Error(w, "{\"error\":\"method\"}", http.StatusMethodNotAllowed); return }
	id := strings.TrimPrefix(r.URL.Path, "/api/admin/users/")
	if id == "" || id == "admin" || strings.ContainsAny(id, "/\\") { http.Error(w, "{\"error\":\"invalid id\"}", http.StatusBadRequest); return }
	s.peopleMu.Lock()
	delete(s.accounts, id)
	for key, invite := range s.invites { if invite.ID == id { delete(s.invites, key) } }
	errAccounts, errInvites := s.saveAccountsLocked(), s.saveInvitesLocked()
	_ = os.Remove(employeeStatePath(s.dataDir, id))
	s.peopleMu.Unlock()
	s.mu.Lock()
	for token, session := range s.sessionInfo { if session.UserID == id { delete(s.sessionInfo, token); delete(s.sessions, token) } }
	var obj map[string]json.RawMessage
	_ = json.Unmarshal(s.state, &obj)
	var users []User
	_ = json.Unmarshal(obj["users"], &users)
	filtered := users[:0]
	for _, user := range users { if user.ID != id { filtered = append(filtered, user) } }
	obj["users"], _ = json.Marshal(filtered)
	var meta struct { Revision int64 "json:\"revision\"" }
	_ = json.Unmarshal(s.state, &meta)
	meta.Revision++
	s.rev = meta.Revision
	obj["revision"], _ = json.Marshal(meta.Revision)
	if updated, err := json.Marshal(obj); err == nil { s.state = updated; _ = s.persistState(); msg, _ := json.Marshal(map[string]json.RawMessage{"state":s.state}); go s.hub.broadcast(msg) }
	s.mu.Unlock()
	if errAccounts != nil || errInvites != nil { http.Error(w, "{\"error\":\"Не удалось сохранить изменения пользователей\"}", http.StatusInternalServerError); return }
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte("{\"ok\":true}"))
}
func (s *Server) handleAdminUserRoutes(w http.ResponseWriter, r *http.Request) {
	if strings.HasSuffix(r.URL.Path, "/state") {
		s.handleAdminEmployeeState(w, r)
		return
	}
	s.handleAdminDeleteUser(w, r)
}

func (s *Server) handleAdminEmployeeState(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/admin/users/"), "/state")
	if id == "" || strings.ContainsAny(id, "/\\") { http.Error(w, "{\"error\":\"invalid id\"}", http.StatusBadRequest); return }
	s.peopleMu.Lock()
	account, exists := s.accounts[id]
	s.peopleMu.Unlock()
	if !exists { http.Error(w, "{\"error\":\"Сотрудник не найден\"}", http.StatusNotFound); return }
	if r.Method == http.MethodGet {
		st, err := s.employeeState(id, account.Name, account.Role)
		if err != nil { http.Error(w, "{\"error\":\"state unavailable\"}", http.StatusInternalServerError); return }
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte("{\"state\":"))
		_, _ = w.Write(st)
		_, _ = w.Write([]byte("}"))
		return
	}
	if r.Method != http.MethodPut && r.Method != http.MethodPost { http.Error(w, "{\"error\":\"method\"}", http.StatusMethodNotAllowed); return }
	body, err := io.ReadAll(io.LimitReader(r.Body, 8<<20))
	if err != nil { http.Error(w, "{\"error\":\"read\"}", http.StatusBadRequest); return }
	var incoming struct { State json.RawMessage "json:\"state\"" }
	if err := json.Unmarshal(body, &incoming); err != nil || len(incoming.State) == 0 { incoming.State = body }
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(incoming.State, &obj); err != nil || obj == nil { http.Error(w, "{\"error\":\"bad state\"}", http.StatusBadRequest); return }
	current, err := s.employeeState(id, account.Name, account.Role)
	if err != nil { http.Error(w, "{\"error\":\"state unavailable\"}", http.StatusInternalServerError); return }
	var oldMeta struct { Revision int64 "json:\"revision\"" }
	_ = json.Unmarshal(current, &oldMeta)
	var newMeta struct { Revision int64 "json:\"revision\"" }
	_ = json.Unmarshal(incoming.State, &newMeta)
	if newMeta.Revision <= oldMeta.Revision { newMeta.Revision = oldMeta.Revision + 1 }
	obj["revision"], _ = json.Marshal(newMeta.Revision)
	var profile struct { Name string "json:\"name\""; Role string "json:\"role\""; Phone string "json:\"phone\""; Email string "json:\"email\"" }
	_ = json.Unmarshal(obj["profile"], &profile)
	profile.Name, profile.Role = strings.TrimSpace(profile.Name), strings.TrimSpace(profile.Role)
	if profile.Name == "" { profile.Name = account.Name }
	if profile.Role == "" { profile.Role = account.Role }
	if len(profile.Name) > 80 { profile.Name = profile.Name[:80] }
	if len(profile.Role) > 80 { profile.Role = profile.Role[:80] }
	if len(profile.Phone) > 40 { profile.Phone = profile.Phone[:40] }
	if len(profile.Email) > 120 { profile.Email = profile.Email[:120] }
	obj["profile"], _ = json.Marshal(profile)
	obj["users"], _ = json.Marshal([]User{{ID:id, Name:profile.Name, Role:profile.Role, Active:true}})
	saved, err := json.Marshal(obj)
	if err != nil { http.Error(w, "{\"error\":\"bad state\"}", http.StatusBadRequest); return }
	s.peopleMu.Lock()
	account.Name, account.Role = profile.Name, profile.Role
	s.accounts[id] = account
	err = writeJSONAtomic(employeeStatePath(s.dataDir, id), json.RawMessage(saved))
	if err == nil { err = s.saveAccountsLocked() }
	s.peopleMu.Unlock()
	if err != nil { http.Error(w, "{\"error\":\"save failed\"}", http.StatusInternalServerError); return }
	s.mu.Lock()
	var adminState map[string]json.RawMessage
	_ = json.Unmarshal(s.state, &adminState)
	var users []User
	_ = json.Unmarshal(adminState["users"], &users)
	for i := range users { if users[i].ID == id { users[i].Name, users[i].Role = profile.Name, profile.Role } }
	adminState["users"], _ = json.Marshal(users)
	var revision int64
	_ = json.Unmarshal(adminState["revision"], &revision)
	revision++
	s.rev = revision
	adminState["revision"], _ = json.Marshal(revision)
	if updated, marshalErr := json.Marshal(adminState); marshalErr == nil {
		s.state = updated
		_ = s.persistState()
		msg, _ := json.Marshal(map[string]json.RawMessage{"state":s.state})
		go s.hub.broadcast(msg)
	}
	s.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte("{\"ok\":true}"))
}

func (s *Server) handleInvitePage(w http.ResponseWriter, r *http.Request) {
	token := strings.TrimSpace(strings.TrimPrefix(r.URL.Path, "/invite/"))
	hash := sha256.Sum256([]byte(token))
	key := hex.EncodeToString(hash[:])
	s.peopleMu.Lock()
	invite, ok := s.invites[key]
	s.peopleMu.Unlock()
	if !ok || token == "" || time.Now().After(invite.ExpiresAt) {
		http.Error(w, "Ссылка приглашения недействительна или срок её действия истёк.", http.StatusGone)
		return
	}
	page, err := webRoot.ReadFile("web/invite.html")
	if err != nil { http.Error(w, "registration page unavailable", http.StatusInternalServerError); return }
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_, _ = w.Write([]byte(strings.ReplaceAll(string(page), "__TOKEN__", token)))
}
func (s *Server) handleRegister(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost { http.Error(w, "{\"error\":\"method\"}", http.StatusMethodNotAllowed); return }
	var body struct { Token string "json:\"token\""; Login string "json:\"login\""; Pass string "json:\"pass\"" }
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&body); err != nil { http.Error(w, "{\"error\":\"Некорректные данные\"}", http.StatusBadRequest); return }
	body.Login = strings.ToLower(strings.TrimSpace(body.Login))
	if len(body.Login) < 3 || len(body.Login) > 32 { http.Error(w, "{\"error\":\"Логин должен содержать от 3 до 32 символов\"}", http.StatusBadRequest); return }
	for _, ch := range body.Login {
		if !(ch >= 'a' && ch <= 'z') && !(ch >= '0' && ch <= '9') && ch != '.' && ch != '_' && ch != '-' {
			http.Error(w, "{\"error\":\"Логин: только латинские буквы, цифры, точка, дефис и подчёркивание\"}", http.StatusBadRequest)
			return
		}
	}
	if len(body.Pass) < 10 || len(body.Pass) > 128 { http.Error(w, "{\"error\":\"Пароль должен содержать от 10 до 128 символов\"}", http.StatusBadRequest); return }
	if strings.TrimSpace(body.Token) == "" { http.Error(w, "{\"error\":\"Ссылка приглашения недействительна\"}", http.StatusBadRequest); return }
	hash := sha256.Sum256([]byte(body.Token))
	key := hex.EncodeToString(hash[:])
	s.peopleMu.Lock()
	invite, ok := s.invites[key]
	if !ok || time.Now().After(invite.ExpiresAt) {
		s.peopleMu.Unlock()
		http.Error(w, "{\"error\":\"Ссылка приглашения недействительна или срок её действия истёк\"}", http.StatusGone)
		return
	}
	if strings.EqualFold(body.Login, s.cfg.User) {
		s.peopleMu.Unlock()
		http.Error(w, "{\"error\":\"Этот логин уже занят\"}", http.StatusConflict)
		return
	}
	for _, account := range s.accounts {
		if strings.EqualFold(account.Login, body.Login) {
			s.peopleMu.Unlock()
			http.Error(w, "{\"error\":\"Этот логин уже занят\"}", http.StatusConflict)
			return
		}
	}
	salt := randomToken(16)
	account := EmployeeAccount{ID:invite.ID, Login:body.Login, Name:invite.Name, Role:invite.Role, PassHash:hashEmployeePass(salt, body.Pass), Salt:salt, Active:true}
	s.accounts[account.ID] = account
	delete(s.invites, key)
	if err := s.saveAccountsLocked(); err != nil {
		delete(s.accounts, account.ID)
		s.peopleMu.Unlock()
		http.Error(w, "{\"error\":\"Не удалось создать учётную запись\"}", http.StatusInternalServerError)
		return
	}
	if err := s.saveInvitesLocked(); err != nil {
		delete(s.accounts, account.ID)
		_ = s.saveAccountsLocked()
		s.invites[key] = invite
		s.peopleMu.Unlock()
		http.Error(w, "{\"error\":\"Не удалось завершить регистрацию\"}", http.StatusInternalServerError)
		return
	}
	s.peopleMu.Unlock()
	rollback := func() {
		s.peopleMu.Lock()
		delete(s.accounts, account.ID)
		s.invites[key] = invite
		_ = s.saveAccountsLocked()
		_ = s.saveInvitesLocked()
		s.peopleMu.Unlock()
		_ = os.Remove(employeeStatePath(s.dataDir, account.ID))
	}
	if _, err := s.employeeState(account.ID, account.Name, account.Role); err != nil {
		rollback()
		http.Error(w, "{\"error\":\"Не удалось подготовить личный календарь\"}", http.StatusInternalServerError)
		return
	}
	s.mu.Lock()
	oldState := append(json.RawMessage(nil), s.state...)
	oldRevision := s.rev
	var obj map[string]json.RawMessage
	if err := json.Unmarshal(s.state, &obj); err != nil || obj == nil {
		s.mu.Unlock()
		rollback()
		http.Error(w, "{\"error\":\"Не удалось обновить список сотрудников\"}", http.StatusInternalServerError)
		return
	}
	var users []User
	_ = json.Unmarshal(obj["users"], &users)
	found := false
	for i := range users {
		if users[i].ID == account.ID {
			users[i].Active, users[i].Login = true, account.Login
			found = true
		}
	}
	if !found { users = append(users, User{ID:account.ID, Name:account.Name, Role:account.Role, Login:account.Login, Active:true}) }
	obj["users"], _ = json.Marshal(users)
	var meta struct { Revision int64 "json:\"revision\"" }
	_ = json.Unmarshal(s.state, &meta)
	meta.Revision++
	s.rev = meta.Revision
	obj["revision"], _ = json.Marshal(meta.Revision)
	updated, marshalErr := json.Marshal(obj)
	if marshalErr == nil {
		s.state = updated
		marshalErr = s.persistState()
	}
	if marshalErr != nil {
		s.state, s.rev = oldState, oldRevision
		s.mu.Unlock()
		rollback()
		http.Error(w, "{\"error\":\"Не удалось сохранить регистрацию\"}", http.StatusInternalServerError)
		return
	}
	msg, _ := json.Marshal(map[string]json.RawMessage{"state":s.state})
	go s.hub.broadcast(msg)
	s.mu.Unlock()
	s.createSession(w, r, SessionInfo{UserID:account.ID, Role:"employee", Name:account.Name, Login:account.Login})
	w.Header().Set("Content-Type", "application/json")
	_, _ = w.Write([]byte("{\"ok\":true}"))
}
}
