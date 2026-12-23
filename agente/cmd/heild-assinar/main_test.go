package main

import (
	"crypto/ed25519"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/aphesist/heild/agente/interno/atualizacao"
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
		return manifesto(io.Discard, chave, publicaDe(t, chave), versao, "estavel", filepath.Join(dir, "canal-"+versao), []string{"windows-arm64=" + caminho})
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

func publicaDe(t *testing.T, arquivo string) string {
	t.Helper()
	privada, err := lerChave(arquivo)
	if err != nil {
		t.Fatal(err)
	}
	return b64.EncodeToString(privada.Public().(ed25519.PublicKey))
}

// Com --confia, só sai o manifesto que os agentes instalados e os já atualizados aceitam.
func TestCadeiaQuebradaNaoEPublicada(t *testing.T) {
	dir := t.TempDir()
	nova := func(nome string) string {
		c := filepath.Join(dir, nome)
		if err := novaChave(io.Discard, c); err != nil {
			t.Fatal(err)
		}
		return c
	}
	primeira, segunda, terceira, alheia := nova("primeira"), nova("segunda"), nova("terceira"), nova("alheia")
	declarar := func(de, para string) string {
		saida := filepath.Join(dir, filepath.Base(de)+"-"+filepath.Base(para)+".json")
		if err := rotacao(io.Discard, de, publicaDe(t, para), saida); err != nil {
			t.Fatal(err)
		}
		return saida
	}
	um, dois := declarar(primeira, segunda), declarar(segunda, terceira)
	programa := filepath.Join(dir, "agente")
	if err := os.WriteFile(programa, []byte("x heild-versao{9.1.0} x"), 0o755); err != nil {
		t.Fatal(err)
	}
	n := 0
	publicar := func(chave, confia string, cadeia ...string) (string, error) {
		n++
		pasta := filepath.Join(dir, fmt.Sprintf("canal-%d", n))
		return pasta, manifesto(io.Discard, chave, confia, "9.1.0", "estavel", pasta, []string{"linux-amd64=" + programa}, cadeia...)
	}
	raiz := publicaDe(t, primeira)
	// A recusa diz o que consertar.
	const naoChega, semAssinatura = "não é a chave a que --confia", "não é assinada pela chave anterior"
	for nome, c := range map[string]struct {
		chave  string
		cadeia []string
		diz    string
	}{
		"chave nova sem cadeia":             {segunda, nil, naoChega},
		"sem o primeiro elo":                {terceira, []string{dois}, semAssinatura},
		"elo da própria que assina":         {segunda, []string{declarar(segunda, segunda)}, semAssinatura},
		"elo de chave alheia":               {segunda, []string{declarar(alheia, segunda)}, semAssinatura},
		"último elo não leva a quem assina": {terceira, []string{um}, naoChega},
		"fora de ordem":                     {terceira, []string{dois, um}, semAssinatura},
	} {
		pasta, err := publicar(c.chave, raiz, c.cadeia...)
		if err == nil || !strings.Contains(err.Error(), c.diz) {
			t.Error(nome, err)
		}
		if _, err := os.Stat(filepath.Join(pasta, "manifesto.json")); err == nil {
			t.Error("deixou manifesto:", nome)
		}
	}
	if _, err := publicar(primeira, ""); err == nil {
		t.Error("publicou sem --confia")
	}
	// Pela linha de comando, com as declarações separadas por vírgula.
	pasta := filepath.Join(dir, "canal-cli")
	var saida strings.Builder
	if err := executar([]string{"manifesto", "--chave", terceira, "--confia", raiz, "--cadeia", um + "," + dois, "--versao", "9.1.0", "--canal", "estavel", "--pasta", pasta, "linux-amd64=" + programa}, &saida); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(saida.String(), "Sem --cadeia") {
		t.Error(saida.String())
	}
	saida.Reset()
	if err := executar([]string{"manifesto", "--chave", primeira, "--confia", raiz, "--versao", "9.1.0", "--canal", "estavel", "--pasta", filepath.Join(dir, "canal-sem"), "linux-amd64=" + programa}, &saida); err != nil || !strings.Contains(saida.String(), "Sem --cadeia") {
		t.Error(err, saida.String())
	}
	corpo, _ := os.ReadFile(filepath.Join(pasta, "manifesto.json"))
	sig, _ := os.ReadFile(filepath.Join(pasta, "manifesto.sig"))
	for _, chave := range []string{primeira, segunda, terceira} {
		if _, err := atualizacao.Verificar(corpo, string(sig), publicaDe(t, chave)); err != nil {
			t.Error(filepath.Base(chave), err)
		}
	}
}
