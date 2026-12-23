package servico

import (
	"os"
	"path/filepath"
	"slices"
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

func TestConteudoComAtalho(t *testing.T) {
	d, fora := t.TempDir(), t.TempDir()
	if err := os.MkdirAll(filepath.Join(d, "versoes", "1.0.0"), 0o755); err != nil {
		t.Fatal(err)
	}
	nada := func(string) error { return nil }
	if err := conferirConteudo(d, nada); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(fora, filepath.Join(d, "versoes", "atalho")); err != nil {
		t.Skip("sem permissão para criar link")
	}
	if conferirConteudo(d, nada) == nil {
		t.Fatal("aceitou um atalho dentro da pasta de dados")
	}
}

// Ao reabrir a herança da pasta de dados, o config.json e os temporários dele ficam de fora.
func TestParaReabrir(t *testing.T) {
	d := t.TempDir()
	for _, n := range []string{"chave", "config.json", "Config.JSON.bak", ".tmp-123", "indice-d1.db"} {
		if err := os.WriteFile(filepath.Join(d, n), nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	entradas, err := os.ReadDir(d)
	if err != nil {
		t.Fatal(err)
	}
	if nomes := paraReabrir(entradas); !slices.Equal(nomes, []string{"Config.JSON.bak", "chave", "indice-d1.db"}) {
		t.Fatal(nomes)
	}
}
