//go:build !windows

package sistema

import (
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"testing"
)

// Nem a pasta nem o config.json passam para a conta do serviço.
func TestHerdarDonoDeixaOConfig(t *testing.T) {
	d := t.TempDir()
	for _, n := range []string{"chave", "config.json", "logs/agente.log"} {
		p := filepath.Join(d, n)
		if err := os.MkdirAll(filepath.Dir(p), 0o750); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	var trocados []string
	if err := herdar(d, 7, 8, func(_ *os.Root, p string, uid, gid int) error {
		if uid != 7 || gid != 8 {
			t.Error(p, uid, gid)
		}
		trocados = append(trocados, p)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	slices.Sort(trocados)
	if !slices.Equal(trocados, []string{"chave", "logs", "logs/agente.log"}) {
		t.Fatal(trocados)
	}
}

// O que some durante a caminhada não derruba o comando, e temporário não muda de dono.
func TestHerdarDonoComOServicoTrabalhando(t *testing.T) {
	d := t.TempDir()
	for _, n := range []string{"a", "b/c", "d", ".tmp-1"} {
		p := filepath.Join(d, n)
		if err := os.MkdirAll(filepath.Dir(p), 0o750); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	var trocados []string
	err := herdar(d, 7, 8, func(_ *os.Root, p string, _, _ int) error {
		trocados = append(trocados, p)
		if p == "a" {
			// Some a pasta que ainda ia ser lida e o arquivo que ainda ia ser trocado.
			if err := os.RemoveAll(filepath.Join(d, "b")); err != nil {
				t.Fatal(err)
			}
			return fs.ErrNotExist
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(trocados, "d") || slices.Contains(trocados, ".tmp-1") {
		t.Fatal(trocados)
	}
}
