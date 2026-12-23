package servico

import (
	"os"
	"os/exec"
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

// Junção plantada na pasta de dados antes da instalação não passa.
func TestProtegerDadosRecusaJuncaoDentro(t *testing.T) {
	base := t.TempDir()
	dados, fora := filepath.Join(base, "Heild", "Agente"), filepath.Join(base, "fora")
	for _, d := range []string{dados, fora} {
		if err := os.MkdirAll(d, 0o750); err != nil {
			t.Fatal(err)
		}
	}
	if saida, err := exec.Command("cmd", "/c", "mklink", "/J", filepath.Join(dados, "versoes"), fora).CombinedOutput(); err != nil {
		t.Fatalf("mklink: %v: %s", err, saida)
	}
	if err := ProtegerDados(dados); err == nil {
		t.Fatal("aceitou uma junção na pasta de dados")
	}
}

// O config.json fica do Administradores, e o serviço só lê.
func TestProtegerConfig(t *testing.T) {
	arquivo := filepath.Join(t.TempDir(), "config.json")
	if err := os.WriteFile(arquivo, []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := ProtegerConfig(filepath.Dir(arquivo)); err != nil {
		t.Fatal(err)
	}
	sd, err := windows.GetNamedSecurityInfo(arquivo, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		t.Fatal(err)
	}
	s := sd.String()
	if !strings.HasPrefix(s, "O:BA") || !strings.Contains(s, "(A;;FR;;;"+sidDoServico(Nome)+")") || strings.Count(s, "(A;") != 3 {
		t.Fatal(s)
	}
}

// Pasta criada antes por outro usuário não é assumida: nem a `Heild`, nem a de dados.
func TestProtegerDadosRecusaPastaDeOutroDono(t *testing.T) {
	for _, qual := range []string{"a mãe", "a de dados"} {
		t.Run(qual, func(t *testing.T) {
			dados := filepath.Join(t.TempDir(), "Heild", "Agente")
			if err := os.MkdirAll(dados, 0o750); err != nil {
				t.Fatal(err)
			}
			alheia := dados
			if qual == "a mãe" {
				alheia = filepath.Dir(dados)
			}
			// S-1-5-32-545 = Usuários.
			if err := icacls(alheia, "/setowner", "*S-1-5-32-545"); err != nil {
				t.Fatal(err)
			}
			if err := ProtegerDados(dados); err == nil {
				t.Fatal("assumiu a pasta de outro dono")
			}
			sd, err := windows.GetNamedSecurityInfo(alheia, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION)
			if err != nil {
				t.Fatal(err)
			}
			if !strings.HasPrefix(sd.String(), "O:BU") {
				t.Fatal("mudou antes de recusar", sd.String())
			}
		})
	}
}

// A pasta que não existia nasce fechada.
func TestProtegerDadosCriaFechada(t *testing.T) {
	dados := filepath.Join(t.TempDir(), "Heild", "Agente")
	if err := ProtegerDados(dados); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{filepath.Dir(dados), dados} {
		sd, err := windows.GetNamedSecurityInfo(p, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
		if err != nil {
			t.Fatal(err)
		}
		if s := sd.String(); !strings.HasPrefix(s, "O:BA") || !strings.Contains(s, "D:PAI") || strings.Contains(s, ";BU)") {
			t.Error(p, s)
		}
	}
}

func TestDonoAceito(t *testing.T) {
	sid := func(s string) *windows.SID {
		v, err := windows.StringToSid(s)
		if err != nil {
			t.Fatal(err)
		}
		return v
	}
	for quem, aceito := range map[string]bool{
		"S-1-5-32-544": true, "S-1-5-18": true, sidDoServico(Nome): true,
		"S-1-5-32-545": false, "S-1-1-0": false, "S-1-5-11": false, "S-1-5-21-1-2-3-1001": false,
		sidDoServico("OutroServico"): false,
	} {
		if donoAceito(sid(quem)) != aceito {
			t.Error(quem, "esperado", aceito)
		}
	}
}
