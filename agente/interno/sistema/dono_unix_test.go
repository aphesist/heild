//go:build !windows

package sistema

import (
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
