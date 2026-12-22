package main

import (
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
)

func get(t *testing.T, h http.Handler, path string) *httptest.ResponseRecorder {
	t.Helper()
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, path, nil))
	return rec
}

func TestServesApp(t *testing.T) {
	h := newHandler(settings{ClientID: "abc.apps.googleusercontent.com", DriveBackup: false})

	rec := get(t, h, "/")
	if rec.Code != 200 || !strings.Contains(rec.Body.String(), "FairBill") {
		t.Fatalf("index: %d", rec.Code)
	}
	if rec.Header().Get("Content-Security-Policy") == "" {
		t.Fatal("missing CSP")
	}

	rec = get(t, h, "/config.js")
	if !strings.Contains(rec.Body.String(), `"googleClientId":"abc.apps.googleusercontent.com"`) {
		t.Fatalf("config.js: %s", rec.Body.String())
	}

	rec = get(t, h, "/js/calc.js")
	if rec.Code != 200 || !strings.Contains(rec.Header().Get("Content-Type"), "javascript") {
		t.Fatalf("calc.js: %d %s", rec.Code, rec.Header().Get("Content-Type"))
	}
}

func TestGzipsData(t *testing.T) {
	req := httptest.NewRequest(http.MethodGet, "/data/hsn-sac.json", nil)
	req.Header.Set("Accept-Encoding", "gzip")
	rec := httptest.NewRecorder()
	newHandler(settings{ClientID: "", DriveBackup: false}).ServeHTTP(rec, req)
	if rec.Code != 200 || rec.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("hsn data: %d %q", rec.Code, rec.Header().Get("Content-Encoding"))
	}
	if rec.Body.Len() > 400_000 {
		t.Fatalf("hsn data not compressed: %d bytes", rec.Body.Len())
	}
}

func TestConfigEscapesClientID(t *testing.T) {
	rec := get(t, newHandler(settings{ClientID: `"</script><script>alert(1)`, DriveBackup: false}), "/config.js")
	if strings.Contains(rec.Body.String(), "</script>") {
		t.Fatalf("client id not escaped: %s", rec.Body.String())
	}
}

func TestDriveBackupIsOptIn(t *testing.T) {
	off := get(t, newHandler(settings{ClientID: "abc.apps.googleusercontent.com", DriveBackup: false}), "/config.js").Body.String()
	on := get(t, newHandler(settings{ClientID: "abc.apps.googleusercontent.com", DriveBackup: true}), "/config.js").Body.String()
	none := get(t, newHandler(settings{ClientID: "", DriveBackup: true}), "/config.js").Body.String()
	if !strings.Contains(off, `"driveBackup":false`) || !strings.Contains(on, `"driveBackup":true`) || !strings.Contains(none, `"driveBackup":false`) {
		t.Fatalf("driveBackup flag wrong:\n%s\n%s\n%s", off, on, none)
	}
}

func TestLoadEnvFile(t *testing.T) {
	path := t.TempDir() + "/.env"
	os.WriteFile(path, []byte("# comment\n\nBD_T_A=one\nexport BD_T_B = \"two words\"\nBD_T_C='x'\nBD_T_KEEP=file\nnot a line\n"), 0o600)
	t.Setenv("BD_T_KEEP", "real")
	for _, k := range []string{"BD_T_A", "BD_T_B", "BD_T_C"} {
		t.Setenv(k, "")
		os.Unsetenv(k)
	}
	if err := loadEnvFile(path); err != nil {
		t.Fatal(err)
	}
	want := map[string]string{"BD_T_A": "one", "BD_T_B": "two words", "BD_T_C": "x", "BD_T_KEEP": "real"}
	for k, v := range want {
		if got := os.Getenv(k); got != v {
			t.Errorf("%s = %q, want %q", k, got, v)
		}
	}
	if err := loadEnvFile(t.TempDir() + "/missing"); err != nil {
		t.Errorf("missing file: %v", err)
	}
}

func TestServesLogoAndManifest(t *testing.T) {
	h := newHandler(settings{ClientID: "", DriveBackup: false})
	if ct := get(t, h, "/manifest.webmanifest").Header().Get("Content-Type"); ct != "application/manifest+json" {
		t.Errorf("manifest type %q", ct)
	}
	for _, p := range []string{"/logo.svg", "/icons/icon-192.png", "/icons/apple-touch-icon.png"} {
		if rec := get(t, h, p); rec.Code != 200 {
			t.Errorf("%s: %d", p, rec.Code)
		}
	}
}

func TestSupportEmailInConfig(t *testing.T) {
	body := get(t, newHandler(settings{ClientID: "abc.apps.googleusercontent.com", SupportEmail: "help@example.com"}), "/config.js").Body.String()
	if !strings.Contains(body, `"supportEmail":"help@example.com"`) {
		t.Fatalf("support email missing: %s", body)
	}
	if rec := get(t, newHandler(settings{}), "/privacy.html"); rec.Code != 200 || !strings.Contains(rec.Body.String(), "Privacy policy") {
		t.Fatalf("privacy page: %d", rec.Code)
	}
}
