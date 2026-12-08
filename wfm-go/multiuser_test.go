package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func newMultiUserTestServer(t *testing.T) *Server {
	t.Helper()
	return &Server{
		dataDir: t.TempDir(),
		cfg: Config{User: "admin", Domain: "wfm.test"},
		hub: newHub(),
		state: defaultStateJSON(),
		rev: 1,
		sessions: make(map[string]time.Time),
		sessionInfo: make(map[string]SessionInfo),
		accounts: make(map[string]EmployeeAccount),
		invites: make(map[string]InviteRecord),
		fails: make(map[string]*failEntry),
	}
}

func addTestSession(s *Server, token string, info SessionInfo) *http.Cookie {
	s.sessions[token] = time.Now().Add(time.Hour)
	s.sessionInfo[token] = info
	return &http.Cookie{Name: "wfm_session", Value: token, Path: "/"}
}

func TestEmployeeInvitationCreatesIsolatedAccount(t *testing.T) {
	s := newMultiUserTestServer(t)
	adminCookie := addTestSession(s, "admin-session", SessionInfo{UserID: "admin", Role: "admin", Name: "admin"})
	create := httptest.NewRequest(http.MethodPost, "/api/admin/invitations", strings.NewReader(`{"name":"Иван","role":"Оператор"}`))
	create.AddCookie(adminCookie)
	created := httptest.NewRecorder()
	s.requireAdmin(s.handleCreateInvitation).ServeHTTP(created, create)
	if created.Code != http.StatusOK { t.Fatalf("invite status=%d body=%s", created.Code, created.Body.String()) }

	var inviteResponse struct { URL string "json:\"url\"" }
	if err := json.Unmarshal(created.Body.Bytes(), &inviteResponse); err != nil { t.Fatal(err) }
	token := inviteResponse.URL[strings.LastIndex(inviteResponse.URL, "/")+1:]
	if token == "" { t.Fatal("invitation token is empty") }

	registerBody := `{"token":"` + token + `","login":"ivan","pass":"verylongpass123"}`
	register := httptest.NewRequest(http.MethodPost, "/api/register", strings.NewReader(registerBody))
	registered := httptest.NewRecorder()
	s.handleRegister(registered, register)
	if registered.Code != http.StatusOK { t.Fatalf("register status=%d body=%s", registered.Code, registered.Body.String()) }
	employeeCookie := registered.Result().Cookies()[0]
	if employeeCookie.Name != "wfm_session" { t.Fatal("employee session cookie was not created") }

	get := httptest.NewRequest(http.MethodGet, "/api/wfm/state", nil)
	get.AddCookie(employeeCookie)
	got := httptest.NewRecorder()
	s.handleScopedStateGet(got, get)
	if got.Code != http.StatusOK { t.Fatalf("employee state status=%d", got.Code) }
	var envelope struct { State map[string]json.RawMessage "json:\"state\"" }
	if err := json.Unmarshal(got.Body.Bytes(), &envelope); err != nil { t.Fatal(err) }
	var users []User
	if err := json.Unmarshal(envelope.State["users"], &users); err != nil { t.Fatal(err) }
	if len(users) != 1 || users[0].ID == "u1" || users[0].Name != "Иван" {
		t.Fatalf("employee received unexpected user list: %+v", users)
	}

	var stateObject map[string]json.RawMessage
	stateBytes, _ := json.Marshal(envelope.State)
	if err := json.Unmarshal(stateBytes, &stateObject); err != nil { t.Fatal(err) }
	forgedUsers, _ := json.Marshal([]User{{ID:"admin", Name:"Admin", Active:true}, {ID:"other", Name:"Other", Active:true}})
	stateObject["users"] = forgedUsers
	stateObject["revision"] = json.RawMessage("2")
	body, _ := json.Marshal(map[string]json.RawMessage{"state": mustMarshalRaw(t, stateObject)})
	put := httptest.NewRequest(http.MethodPut, "/api/wfm/state", strings.NewReader(string(body)))
	put.AddCookie(employeeCookie)
	saved := httptest.NewRecorder()
	s.handleScopedStatePut(saved, put)
	if saved.Code != http.StatusOK { t.Fatalf("employee state save status=%d body=%s", saved.Code, saved.Body.String()) }

	persisted, err := s.employeeState(users[0].ID, "Иван", "Оператор")
	if err != nil { t.Fatal(err) }
	var persistedObject map[string]json.RawMessage
	_ = json.Unmarshal(persisted, &persistedObject)
	var persistedUsers []User
	_ = json.Unmarshal(persistedObject["users"], &persistedUsers)
	if len(persistedUsers) != 1 || persistedUsers[0].ID != users[0].ID {
		t.Fatalf("employee was able to forge another user's list: %+v", persistedUsers)
	}

	reuse := httptest.NewRequest(http.MethodPost, "/api/register", strings.NewReader(registerBody))
	reused := httptest.NewRecorder()
	s.handleRegister(reused, reuse)
	if reused.Code != http.StatusGone { t.Fatalf("used invite should expire, got status %d", reused.Code) }
}

func mustMarshalRaw(t *testing.T, value any) json.RawMessage {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil { t.Fatal(err) }
	return data
}

func TestEmployeePasswordHashUsesSalt(t *testing.T) {
	first := hashEmployeePass("salt-a", "some-long-password")
	if first != hashEmployeePass("salt-a", "some-long-password") { t.Fatal("same password and salt must produce same hash") }
	if first == hashEmployeePass("salt-b", "some-long-password") { t.Fatal("different salts must produce different hashes") }
	if first == hashPass("salt-a", "some-long-password") { t.Fatal("employee password hash must not use the legacy single-round hash") }
}


func TestBackupEndpointsAreAdminOnly(t *testing.T) {
	s := newMultiUserTestServer(t)
	employeeCookie := addTestSession(s, "employee-session", SessionInfo{UserID: "u1", Role: "employee", Name: "Иван"})
	adminCookie := addTestSession(s, "admin-session", SessionInfo{UserID: "admin", Role: "admin", Name: "Администратор"})

	endpoints := []struct {
		name string
		method string
		handler http.Handler
	}{
		{name: "download", method: http.MethodGet, handler: s.requireAdmin(s.handleBackup)},
		{name: "telegram", method: http.MethodPost, handler: s.requireAdmin(s.handleBackupTelegram)},
		{name: "restore", method: http.MethodPost, handler: s.requireAdmin(s.handleScopedRestore)},
	}
	for _, endpoint := range endpoints {
		t.Run(endpoint.name, func(t *testing.T) {
			req := httptest.NewRequest(endpoint.method, "/api/wfm/backup", strings.NewReader("{}"))
			req.AddCookie(employeeCookie)
			rec := httptest.NewRecorder()
			endpoint.handler.ServeHTTP(rec, req)
			if rec.Code != http.StatusForbidden {
				t.Fatalf("employee must be forbidden, got %d: %s", rec.Code, rec.Body.String())
			}
		})
	}

	req := httptest.NewRequest(http.MethodGet, "/api/wfm/backup", nil)
	req.AddCookie(adminCookie)
	rec := httptest.NewRecorder()
	s.requireAdmin(s.handleBackup).ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("admin backup download should succeed, got %d: %s", rec.Code, rec.Body.String())
	}
	var backup FullBackup
	if err := json.Unmarshal(rec.Body.Bytes(), &backup); err != nil {
		t.Fatalf("admin backup is not valid JSON: %v", err)
	}
	if backup.Format != "wfm-full-backup-v1" {
		t.Fatalf("admin should receive full backup, got format %q", backup.Format)
	}
}
