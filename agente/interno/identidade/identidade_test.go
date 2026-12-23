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

func TestChaveEAssinatura(t *testing.T) {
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
	cred := Credencial{"esc", "disp", "selo"}
	corpo := []byte(`{"a":1}`)
	agora := time.UnixMilli(1_700_000_000_000)
	a := l.Autorizacao("POST", "/v1/agentes/saude", corpo, cred, agora)
	campos := map[string]string{}
	resto, ok := strings.CutPrefix(a, Esquema+" ")
	for _, par := range strings.Split(resto, ",") {
		k, v, _ := strings.Cut(par, "=")
		campos[k] = v
	}
	pub, _ := base64.RawURLEncoding.DecodeString(c.Publica())
	sig, _ := base64.RawURLEncoding.DecodeString(campos["sig"])
	texto := func(metodo, caminho string, corpo []byte) []byte {
		return []byte(TextoAssinado(metodo, caminho, corpo, agora.UnixMilli(), campos["n"], cred))
	}
	if !ok || campos["selo"] != "selo" || !ed25519.Verify(pub, texto("POST", "/v1/agentes/saude", corpo), sig) {
		t.Fatal("assinatura do pedido: " + a)
	}
	// A assinatura não serve para outro método, caminho ou corpo.
	for _, outro := range [][]byte{texto("GET", "/v1/agentes/saude", corpo), texto("POST", "/v1/agentes/indice", corpo), texto("POST", "/v1/agentes/saude", []byte(`{}`))} {
		if ed25519.Verify(pub, outro, sig) {
			t.Fatal("a assinatura vale para outro pedido")
		}
	}
	if b := l.Autorizacao("POST", "/v1/agentes/saude", corpo, cred, agora); b == a {
		t.Fatal("o número do pedido se repetiu")
	}
}
