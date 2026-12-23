//go:build !windows

package sistema

import (
	"os"
	"path/filepath"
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
