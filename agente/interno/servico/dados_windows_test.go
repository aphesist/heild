package servico

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/sys/windows"

	"github.com/aphesist/heild/agente/interno/sistema"
)

// pastaComConfig cria a pasta de dados com um config.json fechado, como o `vincular` deixa.
func pastaComConfig(t *testing.T) (dados, arquivo string) {
	t.Helper()
	dados = filepath.Join(t.TempDir(), "Heild", "Agente")
	if err := os.MkdirAll(dados, 0o750); err != nil {
		t.Fatal(err)
	}
	arquivo = filepath.Join(dados, "config.json")
	if err := os.WriteFile(arquivo, []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := ProtegerConfig(dados); err != nil {
		t.Fatal(err)
	}
	return dados, arquivo
}

func sddl(t *testing.T, caminho string) string {
	t.Helper()
	sd, err := windows.GetNamedSecurityInfo(caminho, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		t.Fatal(err)
	}
	return sd.String()
}

// O acesso de leitura que havia antes da instalação sai.
func TestProtegerDadosTiraAcessoAntigo(t *testing.T) {
	dados, arquivo := pastaComConfig(t)
	// S-1-1-0 = Todos.
	for _, p := range []string{dados, arquivo, filepath.Dir(dados)} {
		if err := icacls(p, "/grant", "*S-1-1-0:R"); err != nil {
			t.Fatal(err)
		}
	}
	if err := ProtegerDados(dados); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{filepath.Dir(dados), dados, arquivo} {
		s := sddl(t, p)
		if strings.Contains(s, ";WD)") || !strings.HasPrefix(s, "O:BA") {
			t.Errorf("%s: %s", p, s)
		}
		// O serviço (que ainda nem existe) entra na pasta de dados e no que há nela, não na mãe.
		if strings.Contains(s, sidDoServico(Nome)) != (p != filepath.Dir(dados)) {
			t.Errorf("acesso do serviço em %s: %s", p, s)
		}
	}
}

// Pasta em que outro pode escrever, apagar ou mudar a permissão não é assumida.
func TestProtegerDadosRecusaPastaAberta(t *testing.T) {
	for _, direito := range []string{"F", "W", "(WDAC)", "(WO)", "(D)", "(DC)"} {
		for _, qual := range []string{"a mãe", "a de dados"} {
			t.Run(qual+" "+direito, func(t *testing.T) {
				dados := filepath.Join(t.TempDir(), "Heild", "Agente")
				if err := os.MkdirAll(dados, 0o750); err != nil {
					t.Fatal(err)
				}
				aberta := dados
				if qual == "a mãe" {
					aberta = filepath.Dir(dados)
				}
				if err := icacls(aberta, "/grant", "*S-1-1-0:"+direito); err != nil {
					t.Fatal(err)
				}
				antes := sddl(t, aberta)
				if err := ProtegerDados(dados); err == nil {
					t.Fatal("assumiu a pasta aberta:", antes)
				}
				// Fechar a mãe propaga a herança para a de dados: o que não pode sair é a entrada posta.
				if depois := sddl(t, aberta); !strings.Contains(depois, ";;;WD)") {
					t.Fatal("fechou em vez de recusar", antes, depois)
				}
			})
		}
	}
}

// O config.json em que outro pode gravar não recebe o aval de ser protegido.
func TestProtegerDadosRecusaConfigAberto(t *testing.T) {
	dados, arquivo := pastaComConfig(t)
	if err := icacls(arquivo, "/grant", "*S-1-1-0:W"); err != nil {
		t.Fatal(err)
	}
	antes := sddl(t, arquivo)
	if err := ProtegerDados(dados); !errors.Is(err, sistema.ErrConfigDeOutro) {
		t.Fatal("aceitou o config.json aberto:", err)
	}
	if depois := sddl(t, arquivo); depois != antes {
		t.Fatal("mudou antes de recusar", antes, depois)
	}
}

// A pasta mãe que é uma junção é recusada, e nada é criado do outro lado.
func TestProtegerDadosRecusaMaeQueEJuncao(t *testing.T) {
	base := t.TempDir()
	fora := filepath.Join(base, "fora")
	if err := os.MkdirAll(fora, 0o750); err != nil {
		t.Fatal(err)
	}
	mae := filepath.Join(base, "Heild")
	if saida, err := exec.Command("cmd", "/c", "mklink", "/J", mae, fora).CombinedOutput(); err != nil {
		t.Fatalf("mklink: %v: %s", err, saida)
	}
	if err := ProtegerDados(filepath.Join(mae, "Agente")); err == nil {
		t.Fatal("aceitou a mãe que é uma junção")
	}
	if entradas, err := os.ReadDir(fora); err != nil || len(entradas) != 0 {
		t.Fatal("criou do outro lado", entradas, err)
	}
}

// Um link físico faria a mudança de permissão alcançar o config.json por outro nome.
func TestProtegerDadosRecusaLinkFisico(t *testing.T) {
	dados, arquivo := pastaComConfig(t)
	if err := os.Mkdir(filepath.Join(dados, "versoes"), 0o750); err != nil {
		t.Fatal(err)
	}
	if err := os.Link(arquivo, filepath.Join(dados, "versoes", "x")); err != nil {
		t.Fatal(err)
	}
	if err := ProtegerDados(dados); err == nil {
		t.Fatal("aceitou um link físico")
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
	// Quem está instalando vale quando elevado (num administrador, o dono é a conta).
	token := windows.GetCurrentProcessToken()
	eu, err := token.GetTokenUser()
	if err != nil {
		t.Fatal(err)
	}
	if donoAceito(eu.User.Sid) != token.IsElevated() {
		t.Error("quem está instalando, elevado:", token.IsElevated())
	}
}
