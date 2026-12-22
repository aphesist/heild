package servico

import (
	"os"
	"path/filepath"
	"testing"
)

func TestSIDDoServico(t *testing.T) {
	// Valor público da conta NT SERVICE\TrustedInstaller.
	if s := sidDoServico("TrustedInstaller"); s != "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464" {
		t.Fatal(s)
	}
}

func TestSoMexeEmPastaDoAgente(t *testing.T) {
	d := t.TempDir()
	if err := conferirPastaDeDados(filepath.Join(d, "nova")); err != nil {
		t.Fatal(err)
	}
	for _, n := range []string{"chave", "config.json", "indice-x.db", "servidor-x.json", ".tmp-1"} {
		if err := os.WriteFile(filepath.Join(d, n), nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	if err := conferirPastaDeDados(d); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(d, "planilha.xlsx"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{d, "relativa", string(filepath.Separator)} {
		if conferirPastaDeDados(p) == nil {
			t.Fatal("devia recusar", p)
		}
	}
}
