package main

import (
	"errors"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/aphesist/heild/agente/interno/config"
	"github.com/aphesist/heild/agente/interno/raizes"
	"github.com/aphesist/heild/agente/interno/sistema"
)

func TestLimitesDeclarados(t *testing.T) {
	dados, pasta := t.TempDir(), filepath.Join(t.TempDir(), "contab")
	if err := os.Mkdir(pasta, 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := declarar(dados, config.Config{}, limitesLocais{}); err == nil {
		t.Fatal("aceitou vínculo sem pasta")
	}
	c, err := declarar(dados, config.Config{}, limitesLocais{pastas: []string{pasta}, gravacao: []string{`Heild\Recebidos`}, hosts: []string{"Balde.exemplo.com"}, canal: "piloto"})
	if err != nil {
		t.Fatal(err)
	}
	if !c.PastasPermitidas[0].Declarada() || c.PastasDeGravacao[0] != "Heild/Recebidos" || c.HostsDeArquivo[0] != "balde.exemplo.com:443" || c.CanalAtualizacao != "piloto" {
		t.Fatalf("%+v", c)
	}
	// Sem informar de novo, o que havia vale enquanto for a mesma pasta.
	if _, err := declarar(dados, c, limitesLocais{}); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(pasta, pasta+"-antes"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(pasta, 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := declarar(dados, c, limitesLocais{}); err == nil || !strings.Contains(err.Error(), "--pasta-permitida") {
		t.Fatal("reaprovou a pasta trocada", err)
	}
	antiga := config.Config{PastasPermitidas: []raizes.Permitida{{Caminho: pasta}}}
	if _, err := declarar(dados, antiga, limitesLocais{}); err == nil {
		t.Fatal("reaprovou a lista antiga")
	}
	for _, l := range []limitesLocais{{gravacao: []string{"../fora"}}, {gravacao: []string{"/"}}, {hosts: []string{"*.x.com"}}, {canal: "beta"}, {pastas: []string{"/etc"}}} {
		if _, err := declarar(dados, c, limitesLocais{pastas: append([]string{pasta}, l.pastas...), gravacao: l.gravacao, hosts: l.hosts, canal: l.canal}); err == nil {
			t.Errorf("aceitou %+v", l)
		}
	}
}

// Publicar sem chave de atualização (ou com uma errada) não monta pacote nenhum.
func TestConstruirRecusaChaveRuim(t *testing.T) {
	bash, err := exec.LookPath("bash")
	if err != nil || runtime.GOOS != "linux" {
		t.Skip("o roteiro de compilação roda no Linux")
	}
	for nome, ambiente := range map[string][]string{
		"sem chave ao publicar": {"HEILD_EXIGIR_ASSINATURA=1", "HEILD_ASSINATURA_CMD=true", "HEILD_CHAVE_ATUALIZACAO="},
		"chave curta":           {"HEILD_CHAVE_ATUALIZACAO=abc"},
		"chave com lixo":        {"HEILD_CHAVE_ATUALIZACAO=" + strings.Repeat("A", 43) + " -X x=y"},
	} {
		saida := filepath.Join(t.TempDir(), "dist")
		c := exec.Command(bash, "../../empacotamento/construir.sh")
		c.Env = append(append(os.Environ(), "VERSAO=1.0.0", "SAIDA="+saida), ambiente...)
		texto, err := c.CombinedOutput()
		if err == nil || !strings.Contains(string(texto), "HEILD_CHAVE_ATUALIZACAO") {
			t.Errorf("%s: %v %s", nome, err, texto)
		}
		if _, err := os.Stat(saida); err == nil {
			t.Error(nome, ": começou a montar")
		}
	}
}

// Um vínculo novo com o mesmo servidor não troca o que o administrador fixou.
func TestVinculoNovoNaoTrocaOsHostsDoAdministrador(t *testing.T) {
	pasta, dados := t.TempDir(), t.TempDir()
	c, err := declarar(dados, config.Config{}, limitesLocais{pastas: []string{pasta}, hosts: []string{"meu.balde.com"}, canal: "estavel"})
	if err != nil {
		t.Fatal(err)
	}
	c, err = declarar(dados, c, limitesLocais{})
	if err != nil {
		t.Fatal(err)
	}
	fixarDoServidor(&c, []string{"outro.exemplo.com"}, "piloto")
	if strings.Join(c.HostsDeArquivo, ",") != "meu.balde.com:443" || c.CanalAtualizacao != "estavel" {
		t.Fatal(c.HostsDeArquivo, c.CanalAtualizacao)
	}
	var novo config.Config
	fixarDoServidor(&novo, []string{"balde.exemplo.com", "*.tudo"}, "piloto")
	if strings.Join(novo.HostsDeArquivo, ",") != "balde.exemplo.com:443" || novo.CanalAtualizacao != "piloto" {
		t.Fatal(novo.HostsDeArquivo, novo.CanalAtualizacao)
	}
}

// O config.json que a conta do serviço escreveu não serve de partida para `pastas` nem para um
// vínculo novo, que o gravariam de novo como do administrador.
func TestComandosNaoPartemDoConfigDeOutroComoRoot(t *testing.T) {
	if runtime.GOOS == "windows" || os.Geteuid() != 0 {
		t.Skip("precisa de root para trocar o dono")
	}
	pasta, dados := t.TempDir(), t.TempDir()
	arquivo := filepath.Join(dados, "config.json")
	falso := `{"servidor":"https://atacante.exemplo","dispositivo_id":"d","hosts_de_arquivo":["atacante.exemplo:443"]}`
	if err := os.WriteFile(arquivo, []byte(falso), 0o640); err != nil {
		t.Fatal(err)
	}
	if err := os.Chown(arquivo, 65534, 65534); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		{"pastas", "--dados", dados, "--pasta-permitida", pasta},
		{"vincular", "--dados", dados, "--servidor", "http://127.0.0.1:9", "--codigo", "AAAA-BBBB", "--substituir", "--pasta-permitida", pasta},
	} {
		if err := executar(args, io.Discard); !errors.Is(err, sistema.ErrConfigDeOutro) {
			t.Error(args[0], err)
		}
	}
	if b, _ := os.ReadFile(arquivo); string(b) != falso {
		t.Error("regravou o config.json", string(b))
	}
}
