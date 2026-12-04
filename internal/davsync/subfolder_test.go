package davsync

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	pathpkg "path"
	"strconv"
	"strings"
	"sync"
	"testing"
)

// davLayout is a WebDAV server with the address's folder already there and
// no others: a write under a folder is a 404 until MKCOL makes it, so a
// test can tell where a sync tried to write and whether it made a folder.
type davLayout struct {
	mu     sync.Mutex
	dirs   map[string]bool
	files  map[string][]byte
	mkcols []string
	puts   []string
}

func newDAVLayout(t *testing.T) (*davLayout, *httptest.Server) {
	t.Helper()
	d := &davLayout{dirs: map[string]bool{"/dav": true}, files: map[string][]byte{}}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		d.mu.Lock()
		defer d.mu.Unlock()
		path := strings.TrimSuffix(r.URL.Path, "/")
		switch r.Method {
		case "PROPFIND":
			if d.dirs[path] {
				w.WriteHeader(http.StatusMultiStatus)
				return
			}
			w.WriteHeader(http.StatusNotFound)
		case "MKCOL":
			d.mkcols = append(d.mkcols, r.URL.Path)
			d.dirs[path] = true
			w.WriteHeader(http.StatusCreated)
		case http.MethodPut:
			d.puts = append(d.puts, r.URL.Path)
			if !d.dirs[pathpkg.Dir(path)] {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			d.files[path], _ = io.ReadAll(r.Body)
			w.WriteHeader(http.StatusCreated)
		case http.MethodGet:
			b, ok := d.files[path]
			if !ok {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			w.Write(b)
		case http.MethodHead:
			b, ok := d.files[path]
			if !ok {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			w.Header().Set("Content-Length", strconv.Itoa(len(b)))
		default:
			w.WriteHeader(http.StatusMethodNotAllowed)
		}
	}))
	t.Cleanup(srv.Close)
	return d, srv
}

// A WebDAV backup's folder: magpie under the address by default, a name the
// user gave, or the address itself when the folder is turned off. With the
// folder off the address is never made; it has to be there already.
func TestDAVSubfolderLayout(t *testing.T) {
	ctx := context.Background()
	off := false
	for _, c := range []struct {
		name    string
		config  Config
		want    string
		mkcol   string
		noMKCOL bool
	}{
		{"default", Config{}, "/dav/magpie/magpie.magpie-backup", "/dav/magpie/", false},
		{"custom", Config{SubfolderName: "team-backups"}, "/dav/team-backups/magpie.magpie-backup", "/dav/team-backups/", false},
		{"off", Config{Subfolder: &off}, "/dav/magpie.magpie-backup", "", true},
	} {
		t.Run(c.name, func(t *testing.T) {
			srv, srvURL := newDAVLayout(t)
			c.config.URL = srvURL.URL + "/dav"
			d, err := newDAV(c.config)
			if err != nil {
				t.Fatal(err)
			}
			if data, _, err := d.get(ctx, version{}); err != nil || data != nil {
				t.Fatalf("before the first write: %q %v", data, err)
			}
			if _, err := d.put(ctx, []byte("sealed"), ""); err != nil {
				t.Fatal(err)
			}
			srv.mu.Lock()
			puts, mkcols, got := append([]string(nil), srv.puts...), append([]string(nil), srv.mkcols...), srv.files[c.want]
			srv.mu.Unlock()
			if len(puts) == 0 || puts[len(puts)-1] != c.want {
				t.Fatalf("writes went to %v, want %s", puts, c.want)
			}
			for _, p := range puts {
				if p != c.want {
					t.Fatalf("a write went to %s, want %s", p, c.want)
				}
			}
			if c.noMKCOL {
				if len(mkcols) != 0 {
					t.Fatalf("made %v; the address itself is never made", mkcols)
				}
			} else if len(mkcols) != 1 || mkcols[0] != c.mkcol {
				t.Fatalf("made %v, want %s", mkcols, c.mkcol)
			}
			if string(got) != "sealed" {
				t.Fatalf("the server kept %q, want sealed", got)
			}
			if data, _, err := d.get(ctx, version{}); err != nil || string(data) != "sealed" {
				t.Fatalf("after the write: %q %v", data, err)
			}
		})
	}
}

// With the folder off, a missing address is said as itself, and magpie
// never makes the address to put the file in it.
func TestDAVNoSubfolderMissingAddress(t *testing.T) {
	var mkcol int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == "MKCOL" {
			mkcol++
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	t.Cleanup(srv.Close)
	off := false
	d, err := newDAV(Config{URL: srv.URL + "/dav", Subfolder: &off})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := d.put(context.Background(), []byte("x"), ""); err == nil || !strings.Contains(err.Error(), "there is no folder /dav") {
		t.Fatalf("a missing address: %v", err)
	}
	if mkcol != 0 {
		t.Fatalf("made the address %d times", mkcol)
	}
}

// A subfolder is one folder name: no path, no . or .., no control
// characters. An empty name is the default, and a name saved while the
// folder is off is checked too, so turning it back on can't fail later.
func TestDAVSubfolderNameChecked(t *testing.T) {
	off := false
	for _, name := range []string{"", "magpie", "team backups", "备份", "a.b", "a-b", "1"} {
		if err := Check(Config{URL: "https://dav.example.com/dav", SubfolderName: name}); err != nil {
			t.Errorf("%q: %v", name, err)
		}
	}
	for _, name := range []string{"a/b", `a\b`, ".", "..", "a\x00b", "a\nb"} {
		if err := Check(Config{URL: "https://dav.example.com/dav", SubfolderName: name}); err == nil {
			t.Errorf("%q: no error", name)
		}
		if err := Check(Config{URL: "https://dav.example.com/dav", Subfolder: &off, SubfolderName: name}); err == nil {
			t.Errorf("%q, folder off: no error", name)
		}
	}
}

// The folder is part of the sync state key only when it is not the default:
// a setup from before the choice keeps its key, and changing the folder
// doesn't reuse the state of the old one.
func TestStateKeyTracksDAVFolder(t *testing.T) {
	base := Config{URL: "https://dav.example.com/dav", User: "me", Passphrase: "correct horse"}
	off := false
	on := true
	want := stateKey(base)
	for _, c := range []Config{
		{URL: base.URL, User: base.User, Passphrase: base.Passphrase, Subfolder: &on},
		{URL: base.URL, User: base.User, Passphrase: base.Passphrase, SubfolderName: "magpie"},
		{URL: base.URL, User: base.User, Passphrase: base.Passphrase, Subfolder: &on, SubfolderName: "magpie"},
	} {
		if got := stateKey(c); got != want {
			t.Errorf("a default folder changed the key: %s, want %s", got, want)
		}
	}
	custom := base
	custom.SubfolderName = "team-backups"
	offKey := base
	offKey.Subfolder = &off
	if stateKey(custom) == want {
		t.Error("a custom folder kept the default key")
	}
	if stateKey(offKey) == want {
		t.Error("the folder off kept the default key")
	}
	if stateKey(custom) == stateKey(offKey) {
		t.Error("a custom folder and no folder share a key")
	}
}

// A setup copied as text carries the folder and its name to the other
// computer, and an old setup text leaves the defaults.
func TestSetupTextCarriesDAVFolder(t *testing.T) {
	newComputer(t).use(t)
	off := false
	writeSetup(t, Config{URL: "https://dav.example.com/dav/", User: "me", Password: "pw", Passphrase: "correct horse",
		Subfolder: &off, SubfolderName: "team-backups"})
	text, err := SetupText()
	if err != nil {
		t.Fatal(err)
	}
	s, err := OpenSetupText(text, "correct horse")
	if err != nil {
		t.Fatal(err)
	}
	if s.Subfolder == nil || *s.Subfolder || s.SubfolderName != "team-backups" {
		t.Fatalf("opened folder %v name %q", s.Subfolder, s.SubfolderName)
	}
}

// A server kept for moving back to keeps the folder too, and so does the
// view of the other kind's server.
func TestServerKeepsDAVFolder(t *testing.T) {
	off := false
	c := Config{URL: "https://dav.example.com/dav", User: "me", Subfolder: &off, SubfolderName: "team-backups"}
	s := c.where()
	got := s.config()
	if got.Subfolder == nil || *got.Subfolder || got.SubfolderName != "team-backups" {
		t.Fatalf("kept folder %v name %q", got.Subfolder, got.SubfolderName)
	}

	newComputer(t).use(t)
	writeSetup(t, Config{URL: "s3://bucket/prefix", User: "key", Password: "secret", Passphrase: "correct horse",
		Servers: map[string]Server{"webdav": s}})
	v := Status()
	ov, ok := v.Servers["webdav"]
	if !ok || ov.Subfolder || ov.SubfolderName != "team-backups" {
		t.Fatalf("the other server: %+v", ov)
	}
}
