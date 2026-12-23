//go:build !windows

package servico

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"testing"

	"github.com/aphesist/heild/agente/interno/sistema"
)

// Na pasta fechada, a conta do serviço cria o que é dela e não apaga nem troca o config.json.
// Precisa de root; no CI a mesma conferência é feita sobre o serviço instalado.
func TestPastaFechadaProtegeOConfigComoRoot(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("precisa de root")
	}
	dados, err := os.MkdirTemp("/tmp", "heild-fechada-")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dados)
	const outro = 65534
	if err := fecharPasta(dados, outro); err != nil {
		t.Fatal(err)
	}
	config := filepath.Join(dados, "config.json")
	if err := os.WriteFile(config, []byte("{}"), 0o640); err != nil {
		t.Fatal(err)
	}
	como := func(args ...string) error {
		c := exec.Command(args[0], args[1:]...)
		c.Dir = "/"
		c.SysProcAttr = &syscall.SysProcAttr{Credential: &syscall.Credential{Uid: outro, Gid: outro}}
		return c.Run()
	}
	meu := filepath.Join(dados, "indice.db")
	if err := como("touch", meu); err != nil {
		t.Fatal("o serviço não grava na pasta:", err)
	}
	// Apagar pede a mesma permissão que renomear; o `rm` é conferido no CI, sobre o serviço.
	for _, args := range [][]string{{"mv", config, config + ".antigo"}, {"mv", "-f", meu, config}} {
		if como(args...) == nil {
			t.Error("a conta do serviço conseguiu", args)
		}
	}
	// O que ela escreveu antes de haver um config.json não é lido por quem manda como root.
	if err := os.Remove(config); err != nil {
		t.Fatal(err)
	}
	if err := como("cp", meu, config); err != nil {
		t.Fatal(err)
	}
	if err := conferirConfig(dados); !errors.Is(err, sistema.ErrConfigDeOutro) {
		t.Fatal("aceitou o config.json de outro dono:", err)
	}
}

// `pastas` não grava numa pasta em que a conta do serviço manda.
func TestPastaNaoFechadaERecusada(t *testing.T) {
	dados := t.TempDir()
	eu := os.Getuid()
	for _, c := range []struct {
		modo    os.FileMode
		servico int
		aceita  bool
	}{
		{0o750, eu + 1, true},
		{0o770 | os.ModeSticky, eu + 1, true},
		{0o770, eu + 1, false},
		{0o777, eu + 1, false},
		{0o750, eu, false},
	} {
		if err := os.Chmod(dados, c.modo); err != nil {
			t.Fatal(err)
		}
		if (conferirFechada(dados, c.servico) == nil) != c.aceita {
			t.Error(c.modo, c.servico, "esperado", c.aceita)
		}
	}
}
