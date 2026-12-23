package sistema

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A marca acompanha o nome final, que é um link do temporário.
func TestMarcarDaInternet(t *testing.T) {
	pasta := t.TempDir()
	root, err := os.OpenRoot(pasta)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	if err := root.WriteFile("temporario", []byte("conteúdo"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := MarcarDaInternet(root, "temporario"); err != nil {
		t.Fatal(err)
	}
	if err := root.Link("temporario", "planilha.xls"); err != nil {
		t.Fatal(err)
	}
	if err := root.Remove("temporario"); err != nil {
		t.Fatal(err)
	}
	marca, err := os.ReadFile(filepath.Join(pasta, "planilha.xls:Zone.Identifier"))
	if err != nil || !strings.Contains(string(marca), "ZoneId=3") {
		t.Fatal(string(marca), err)
	}
	if b, _ := os.ReadFile(filepath.Join(pasta, "planilha.xls")); string(b) != "conteúdo" {
		t.Fatal("mexeu no conteúdo", string(b))
	}
}
