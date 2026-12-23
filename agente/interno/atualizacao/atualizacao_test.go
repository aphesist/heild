package atualizacao

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

func publicar(t *testing.T, dados, v string, programa []byte, privada ed25519.PrivateKey) {
	t.Helper()
	dir := filepath.Join(Pasta(dados), v)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	soma := sha256.Sum256(programa)
	m, _ := json.Marshal(Manifesto{Versao: v, Canal: "estavel", Binarios: map[string]Binario{Plataforma(): {"agente-heild", int64(len(programa)), hex.EncodeToString(soma[:])}}})
	for nome, b := range map[string][]byte{Programa(): programa, "manifesto.json": m, "manifesto.sig": []byte(base64.RawURLEncoding.EncodeToString(ed25519.Sign(privada, m)))} {
		if err := os.WriteFile(filepath.Join(dir, nome), b, 0o755); err != nil {
			t.Fatal(err)
		}
	}
}

func TestSoRodaOQueFoiAssinado(t *testing.T) {
	publica, privada, _ := ed25519.GenerateKey(rand.Reader)
	_, outra, _ := ed25519.GenerateKey(rand.Reader)
	chave := base64.RawURLEncoding.EncodeToString(publica)
	dados := t.TempDir()
	publicar(t, dados, "1.0.1", []byte("programa"), privada)
	if _, err := Conferida(dados, "1.0.1", chave); err != nil {
		t.Fatal(err)
	}
	publicar(t, dados, "1.0.2", []byte("programa"), outra)
	if _, err := Conferida(dados, "1.0.2", chave); err == nil {
		t.Fatal("assinatura de outra chave passou")
	}
	// Programa trocado depois de baixado.
	if err := os.WriteFile(filepath.Join(Pasta(dados), "1.0.1", Programa()), []byte("trocado!"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := Conferida(dados, "1.0.1", chave); err == nil {
		t.Fatal("programa trocado passou")
	}
	// Sem chave no build, nada passa.
	publicar(t, dados, "1.0.3", []byte("programa"), privada)
	if _, err := Conferida(dados, "1.0.3", ""); err == nil {
		t.Fatal("sem chave passou")
	}
	if _, err := Conferida(dados, "../1.0.3", chave); err == nil {
		t.Fatal("versão com caminho passou")
	}
}

func TestNaoVoltaVersao(t *testing.T) {
	for _, c := range []struct {
		a, b string
		ok   bool
	}{{"1.0.1", "1.0.0", true}, {"1.0.0", "1.0.0", false}, {"0.9.9", "1.0.0", false}, {"1.10.0", "1.9.0", true}, {"1.0.0", "1.0.0-rc1", true}, {"1.0.0-rc1", "1.0.0", false}, {"0.1.0", "0.1.0-dev", true}, {"1.0.0-rc10", "1.0.0-rc9", true}, {"1.0.0-rc9", "1.0.0-rc10", false}, {"1.0.0-rc.2", "1.0.0-rc.1", true}, {"1.0.0-rc1", "1.0.0-beta2", true}} {
		if MaisNova(c.a, c.b) != c.ok {
			t.Errorf("MaisNova(%s, %s) != %v", c.a, c.b, c.ok)
		}
	}
}
