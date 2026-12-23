package servico

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/sys/windows"
)

// Quem cria a pasta antes da instalação não fica com acesso a ela.
func TestProtegerDadosTiraAcessoAntigo(t *testing.T) {
	dados := filepath.Join(t.TempDir(), "Heild", "Agente")
	if err := os.MkdirAll(dados, 0o750); err != nil {
		t.Fatal(err)
	}
	arquivo := filepath.Join(dados, "config.json")
	if err := os.WriteFile(arquivo, []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	// S-1-1-0 = Todos.
	for _, p := range []string{dados, arquivo, filepath.Dir(dados)} {
		if err := icacls(p, "/grant", "*S-1-1-0:F"); err != nil {
			t.Fatal(err)
		}
	}
	if err := ProtegerDados(dados); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{filepath.Dir(dados), dados, arquivo} {
		sd, err := windows.GetNamedSecurityInfo(p, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
		if err != nil {
			t.Fatal(err)
		}
		s := sd.String()
		if strings.Contains(s, ";WD)") || !strings.HasPrefix(s, "O:BA") {
			t.Errorf("%s: %s", p, s)
		}
		// O serviço (que ainda nem existe) entra na pasta de dados e no que há nela, não na mãe.
		if strings.Contains(s, sidDoServico(Nome)) != (p != filepath.Dir(dados)) {
			t.Errorf("acesso do serviço em %s: %s", p, s)
		}
	}
}
