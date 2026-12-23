package main

import (
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// Um binário publicado com a versão errada seria aplicado e baixado de novo sem fim.
func TestManifestoConfereAVersaoDoPrograma(t *testing.T) {
	if testing.Short() {
		t.Skip("compila o agente")
	}
	dir := t.TempDir()
	chave := filepath.Join(dir, "chave")
	if err := novaChave(io.Discard, chave); err != nil {
		t.Fatal(err)
	}
	// Compilado para outra plataforma e sem caminhos, como no construir.sh.
	programa := filepath.Join(dir, "agente.exe")
	cmd := exec.Command("go", "build", "-trimpath", "-ldflags",
		"-s -w -X github.com/aphesist/heild/agente/interno/versao.Marca=heild-versao{1.0.0}", "-o", programa, "../agente-heild")
	cmd.Env = append(os.Environ(), "CGO_ENABLED=0", "GOOS=windows", "GOARCH=arm64")
	if saida, err := cmd.CombinedOutput(); err != nil {
		t.Fatal(err, string(saida))
	}
	publicar := func(versao, caminho string) error {
		return manifesto(io.Discard, chave, versao, "estavel", filepath.Join(dir, "canal-"+versao), []string{"windows-arm64=" + caminho})
	}
	if err := publicar("1.0.1", programa); err == nil || !strings.Contains(err.Error(), "1.0.0") {
		t.Fatal("publicou um 1.0.0 como 1.0.1:", err)
	}
	if err := publicar("1.0.0", programa); err != nil {
		t.Fatal(err)
	}
	outro := filepath.Join(dir, "qualquer")
	if err := os.WriteFile(outro, []byte("não é o agente"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := publicar("1.0.0", outro); err == nil {
		t.Fatal("publicou um arquivo sem versão")
	}
}
