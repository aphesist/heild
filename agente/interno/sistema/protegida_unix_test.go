//go:build !windows

package sistema

import (
	"errors"
	"os"
	"path/filepath"
	"syscall"
	"testing"
)

// A regra que o serviço aplica: config.json do administrador e sem escrita para os outros.
func TestConfigTemDonoCerto(t *testing.T) {
	d := t.TempDir()
	c := filepath.Join(d, "config.json")
	eu := uint32(os.Getuid())
	if err := conferirDono(c, eu); err != nil {
		t.Fatal("sem arquivo não há o que recusar", err)
	}
	if err := os.WriteFile(c, []byte("{}"), 0o640); err != nil {
		t.Fatal(err)
	}
	if err := conferirDono(c, eu); err != nil {
		t.Fatal(err)
	}
	if conferirDono(c, eu+1) == nil {
		t.Fatal("aceitou arquivo de outro dono")
	}
	if err := os.Chmod(c, 0o660); err != nil {
		t.Fatal(err)
	}
	if conferirDono(c, eu) == nil {
		t.Fatal("aceitou escrita de grupo")
	}
	if err := os.Remove(c); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("/etc/hostname", c); err != nil {
		t.Fatal(err)
	}
	if conferirDono(c, 0) == nil {
		t.Fatal("aceitou um link")
	}
}

// Quem manda como root só lê o que é do root: nem de outro dono, nem gravável, nem por link.
func TestLerSoDoAdministrador(t *testing.T) {
	d := t.TempDir()
	c := filepath.Join(d, "config.json")
	eu := uint32(os.Getuid())
	if _, err := lerDoDono(c, true, eu); !errors.Is(err, os.ErrNotExist) {
		t.Fatal(err)
	}
	if err := os.WriteFile(c, []byte("{}"), 0o640); err != nil {
		t.Fatal(err)
	}
	if b, err := lerDoDono(c, true, eu); err != nil || string(b) != "{}" {
		t.Fatal(string(b), err)
	}
	recusado := func(oque string, admin uint32) {
		t.Helper()
		if _, err := lerDoDono(c, true, admin); !errors.Is(err, ErrConfigDeOutro) {
			t.Fatal(oque, err)
		}
	}
	recusado("de outro dono", eu+1)
	if err := os.Chmod(c, 0o660); err != nil {
		t.Fatal(err)
	}
	recusado("com escrita de grupo", eu)
	if err := os.Remove(c); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("/etc/hostname", c); err != nil {
		t.Fatal(err)
	}
	recusado("um link", 0)
	if err := os.Remove(c); err != nil {
		t.Fatal(err)
	}
	// Um FIFO no lugar não prende quem lê.
	if err := syscall.Mkfifo(c, 0o640); err != nil {
		t.Fatal(err)
	}
	recusado("um FIFO", eu)
}

// Só se fecha o que já é do administrador: o que a conta do serviço pôs no lugar não ganha o
// aval, nem um link leva a mudança para outro arquivo.
func TestProtegerSoOQueEDoAdministrador(t *testing.T) {
	d := t.TempDir()
	c := filepath.Join(d, "config.json")
	eu, gid := uint32(os.Getuid()), os.Getgid()
	if err := protegerDoDono(c, eu, gid); err != nil {
		t.Fatal("sem arquivo não há o que fechar", err)
	}
	if err := os.WriteFile(c, []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := protegerDoDono(c, eu+1, gid); !errors.Is(err, ErrConfigDeOutro) {
		t.Fatal("de outro dono:", err)
	}
	if info, _ := os.Stat(c); info.Mode().Perm() != 0o600 {
		t.Fatal("mudou o que recusou", info.Mode())
	}
	if err := protegerDoDono(c, eu, gid); err != nil {
		t.Fatal(err)
	}
	if info, _ := os.Stat(c); info.Mode().Perm() != 0o640 {
		t.Fatal(info.Mode())
	}
	alvo := filepath.Join(d, "alvo")
	if err := os.WriteFile(alvo, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(c); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(alvo, c); err != nil {
		t.Fatal(err)
	}
	if err := protegerDoDono(c, eu, gid); !errors.Is(err, ErrConfigDeOutro) {
		t.Fatal("um link:", err)
	}
	if info, _ := os.Stat(alvo); info.Mode().Perm() != 0o600 {
		t.Fatal("seguiu o link", info.Mode())
	}
}
