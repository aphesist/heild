package identidade

import (
	"crypto/ed25519"
	"encoding/base64"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func TestChaveEToken(t *testing.T) {
	dados := t.TempDir()
	c, err := Nova()
	if err != nil {
		t.Fatal(err)
	}
	if err := c.Salvar(dados); err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" {
		i, _ := os.Stat(filepath.Join(dados, "chave"))
		if i.Mode().Perm() != 0o600 {
			t.Fatal(i.Mode())
		}
	}
	l, err := Ler(dados)
	if err != nil || l.Publica() != c.Publica() {
		t.Fatal(err)
	}
	partes := strings.Split(l.Token("esc", "disp", time.Now()), ".")
	pub, _ := base64.RawURLEncoding.DecodeString(c.Publica())
	sig, _ := base64.RawURLEncoding.DecodeString(partes[2])
	if !ed25519.Verify(pub, []byte(partes[0]+"."+partes[1]), sig) {
		t.Fatal("assinatura do token")
	}
}
