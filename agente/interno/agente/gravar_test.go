package agente

import (
	"crypto/sha256"
	"encoding/hex"
	"os"
	"path/filepath"
	"testing"
)

func TestPublicarNuncaSobrescreve(t *testing.T) {
	dir := t.TempDir()
	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	publicarTexto := func(texto string) (string, string) {
		if err := os.WriteFile(filepath.Join(dir, ".heild-tmp-x"), []byte(texto), 0o644); err != nil {
			t.Fatal(err)
		}
		soma := sha256.Sum256([]byte(texto))
		nome, situacao, err := publicar(root, ".", ".heild-tmp-x", "guia.pdf", hex.EncodeToString(soma[:]))
		if err != nil {
			t.Fatal(err)
		}
		if err := os.Remove(filepath.Join(dir, ".heild-tmp-x")); err != nil {
			t.Fatal(err)
		}
		return nome, situacao
	}
	for _, c := range []struct{ texto, nome, situacao string }{
		{"um", "guia.pdf", "criado"}, {"um", "guia.pdf", "ja_existia"}, {"dois", "guia (2).pdf", "com_sufixo"}, {"dois", "guia (2).pdf", "ja_existia"}, {"tres", "guia (3).pdf", "com_sufixo"},
	} {
		if nome, s := publicarTexto(c.texto); nome != c.nome || s != c.situacao {
			t.Fatalf("%q: %s %s", c.texto, nome, s)
		}
	}
	if b, _ := os.ReadFile(filepath.Join(dir, "guia.pdf")); string(b) != "um" {
		t.Fatalf("o original mudou: %s", b)
	}
}
