// FairBill server. It only serves the app's static files and a small config
// script. All bill data lives in the user's browser and their Google Drive,
// so the server keeps no state and needs no database.
package main

import (
	"compress/gzip"
	"embed"
	"encoding/json"
	"io/fs"
	"log"
	"net/http"
	"os"
	"strings"
	"time"
)

//go:embed web
var webFS embed.FS

const csp = "default-src 'self'; " +
	"script-src 'self' https://accounts.google.com/gsi/client; " +
	"style-src 'self' 'unsafe-inline' https://accounts.google.com/gsi/style https://fonts.googleapis.com; " +
	"font-src 'self' https://fonts.gstatic.com; " +
	"frame-src https://accounts.google.com/gsi/; " +
	"connect-src 'self' https://accounts.google.com/gsi/ https://www.googleapis.com; " +
	"img-src 'self' data: https://*.googleusercontent.com; " +
	"object-src 'none'; base-uri 'self'; form-action 'self'"

// settings come from the environment (or .env).
type settings struct {
	ClientID     string // GOOGLE_CLIENT_ID: Google sign-in; empty means local-only mode
	DriveBackup  bool   // GOOGLE_DRIVE_BACKUP=on: Drive backup; otherwise Google only signs people in
	SupportEmail string // SUPPORT_EMAIL: contact address shown on the privacy policy page
}

func newHandler(s settings) http.Handler {
	var sub fs.FS
	if dir := os.Getenv("BILLDESK_WEB_DIR"); dir != "" {
		// Development: serve files from disk so edits show without a rebuild.
		sub = os.DirFS(dir)
	} else {
		var err error
		if sub, err = fs.Sub(webFS, "web"); err != nil {
			panic(err)
		}
	}
	files := http.FileServerFS(sub)
	cfg, _ := json.Marshal(map[string]any{"googleClientId": s.ClientID, "driveBackup": s.ClientID != "" && s.DriveBackup, "supportEmail": s.SupportEmail})
	configJS := []byte("window.BILLDESK_CONFIG = " + string(cfg) + ";\n")

	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("ok"))
	})
	mux.HandleFunc("GET /config.js", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
		w.Write(configJS)
	})
	mux.Handle("GET /", files)

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Content-Security-Policy", csp)
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("Referrer-Policy", "strict-origin-when-cross-origin")
		// Google sign-in opens a popup that must talk back to this page.
		h.Set("Cross-Origin-Opener-Policy", "same-origin-allow-popups")
		h.Set("X-Frame-Options", "DENY")
		// Files are embedded without dates, so ask browsers to revalidate.
		h.Set("Cache-Control", "no-cache")
		if strings.HasSuffix(r.URL.Path, ".mjs") {
			h.Set("Content-Type", "text/javascript; charset=utf-8")
		}
		if strings.HasSuffix(r.URL.Path, ".webmanifest") {
			h.Set("Content-Type", "application/manifest+json")
		}
		h.Add("Vary", "Accept-Encoding")
		if r.Method == http.MethodGet && strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") && r.Header.Get("Range") == "" {
			gw := &gzipWriter{ResponseWriter: w, gz: gzip.NewWriter(w)}
			mux.ServeHTTP(gw, r)
			gw.close()
			return
		}
		mux.ServeHTTP(w, r)
	})
}

// gzipWriter compresses responses (the HSN/SAC list is 1.5 MB, about 250 KB gzipped).
// Responses without a body (304, 204) pass through untouched.
type gzipWriter struct {
	http.ResponseWriter
	gz      *gzip.Writer
	started bool
	plain   bool
}

func (g *gzipWriter) WriteHeader(code int) {
	if g.started {
		return
	}
	g.started = true
	if code == http.StatusNotModified || code == http.StatusNoContent || code < 200 {
		g.plain = true
	} else {
		g.Header().Del("Content-Length")
		g.Header().Set("Content-Encoding", "gzip")
	}
	g.ResponseWriter.WriteHeader(code)
}

func (g *gzipWriter) Write(b []byte) (int, error) {
	if !g.started {
		g.WriteHeader(http.StatusOK)
	}
	if g.plain {
		return g.ResponseWriter.Write(b)
	}
	return g.gz.Write(b)
}

func (g *gzipWriter) close() {
	if g.started && !g.plain {
		g.gz.Close()
	}
}

// loadEnvFile reads KEY=VALUE lines from a .env file into the environment.
// Blank lines and # comments are skipped, and quotes around a value are
// removed. A variable that is already set keeps its value, so real
// environment variables (Docker, systemd) always win. A missing file is fine.
func loadEnvFile(path string) error {
	data, err := os.ReadFile(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSpace(strings.TrimPrefix(line, "\ufeff"))
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		key, value, ok := strings.Cut(strings.TrimPrefix(line, "export "), "=")
		key, value = strings.TrimSpace(key), strings.TrimSpace(value)
		if !ok || key == "" {
			continue
		}
		if len(value) >= 2 && (value[0] == '"' || value[0] == '\'') && value[len(value)-1] == value[0] {
			value = value[1 : len(value)-1]
		}
		if _, set := os.LookupEnv(key); !set {
			os.Setenv(key, value)
		}
	}
	return nil
}

func main() {
	if err := loadEnvFile(".env"); err != nil {
		log.Fatalf("reading .env: %v", err)
	}
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}
	clientID := os.Getenv("GOOGLE_CLIENT_ID")
	if clientID == "" {
		log.Print("GOOGLE_CLIENT_ID is not set: the app will run in local-only mode without Google sign-in")
	}
	srv := &http.Server{
		Addr: ":" + port,
		Handler: newHandler(settings{
			ClientID:     clientID,
			DriveBackup:  os.Getenv("GOOGLE_DRIVE_BACKUP") == "on",
			SupportEmail: strings.TrimSpace(os.Getenv("SUPPORT_EMAIL")),
		}),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	log.Printf("FairBill listening on :%s", port)
	log.Fatal(srv.ListenAndServe())
}
