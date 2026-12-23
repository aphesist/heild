//go:build !windows

// Package servico instala o agente como serviço do sistema e o executa como tal.
package servico

import (
	"bytes"
	"context"
	_ "embed"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"os/signal"
	"os/user"
	"path/filepath"
	"syscall"
	"text/template"

	"github.com/aphesist/heild/agente/interno/config"
	"github.com/aphesist/heild/agente/interno/sistema"
)

//go:embed unidade.service
var unidade string

const (
	Nome       = "heild-agente"
	Usuario    = "heild-agente"
	PastaBin   = "/usr/local/lib/heild-agente"
	ArqSystemd = "/etc/systemd/system/heild-agente.service"
)

// Executar roda `trabalho` até o sistema pedir para parar.
func Executar(_ *slog.Logger, trabalho func(context.Context) error) error {
	ctx, parar := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer parar()
	return trabalho(ctx)
}

// Unidade gera o arquivo do systemd.
func Unidade(programa, dados, usuario string) (string, error) {
	var b bytes.Buffer
	err := template.Must(template.New("u").Parse(unidade)).Execute(&b, map[string]string{"Programa": programa, "Dados": dados, "Usuario": usuario})
	return b.String(), err
}

func rodar(nome string, args ...string) error {
	saida, err := exec.Command(nome, args...).CombinedOutput()
	if err != nil {
		return fmt.Errorf("%s %v: %w: %s", nome, args, err, saida)
	}
	return nil
}

func copiar(de, para string) error {
	if de == para {
		return nil
	}
	o, err := os.Open(de)
	if err != nil {
		return err
	}
	defer o.Close()
	d, err := os.OpenFile(para+".novo", os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o755)
	if err != nil {
		return err
	}
	_, err = io.Copy(d, o)
	if errF := d.Close(); err == nil {
		err = errF
	}
	if err != nil {
		return err
	}
	return os.Rename(para+".novo", para)
}

// Pausar só faz falta no Windows: aqui o bit sticky da pasta já protege o que é do root.
func Pausar() (func(), error) { return func() {}, nil }

// fecharPasta deixa a pasta de dados do root, com o serviço no grupo e o bit sticky: ele cria e
// troca o que é dele, mas não apaga, renomeia nem substitui o que é do root (o config.json).
func fecharPasta(dados string, gid int) error {
	if err := os.Chown(dados, 0, gid); err != nil {
		return err
	}
	return os.Chmod(dados, 0o770|os.ModeSticky)
}

// conferirConfig recusa, antes de ler ou proteger, um config.json que não seja do root.
func conferirConfig(dados string) error {
	_, err := sistema.LerDoAdministrador(config.Arquivo(dados))
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	return err
}

// daInstalacao: a pasta é do root ou da conta do serviço (não a de um desenvolvedor).
func daInstalacao(dados string, uidDoServico int) bool {
	info, err := os.Stat(dados)
	if err != nil {
		return false
	}
	s, ok := info.Sys().(*syscall.Stat_t)
	return ok && (s.Uid == 0 || int(s.Uid) == uidDoServico)
}

// ProtegerDados confere a pasta de dados e a cria fechada (0750; instalado, 1770 do root).
func ProtegerDados(dados string) error {
	if err := conferirPastaDeDados(dados); err != nil {
		return err
	}
	if err := os.MkdirAll(dados, 0o750); err != nil {
		return err
	}
	if uid, gid, existe := sistema.ContaNoSistema(); existe && os.Geteuid() == 0 && daInstalacao(dados, uid) {
		if err := fecharPasta(dados, gid); err != nil {
			return err
		}
	}
	if err := conferirConteudo(dados, func(string) error { return nil }); err != nil {
		return err
	}
	return conferirConfig(dados)
}

// Instalar cria a conta sem login, a pasta de dados e o serviço, e o inicia.
func Instalar(dados string, saida io.Writer) error {
	if os.Geteuid() != 0 {
		return errors.New("rode como root (sudo)")
	}
	eu, err := os.Executable()
	if err != nil {
		return err
	}
	if err := conferirPastaDeDados(dados); err != nil {
		return err
	}
	if err := conferirConteudo(dados, func(string) error { return nil }); err != nil {
		return err
	}
	if _, err := user.Lookup(Usuario); err != nil {
		if err := rodar("useradd", "--system", "--user-group", "--no-create-home", "--shell", "/usr/sbin/nologin", Usuario); err != nil {
			return err
		}
	}
	_, gid, existe := sistema.ContaNoSistema()
	if !existe {
		return fmt.Errorf("a conta %s não foi criada", Usuario)
	}
	for _, d := range []string{PastaBin, dados} {
		if err := os.MkdirAll(d, 0o750); err != nil {
			return err
		}
	}
	// O programa e a pasta de dados são do root; o conteúdo da pasta, da conta do serviço.
	if err := os.Chmod(PastaBin, 0o755); err != nil {
		return err
	}
	programa := filepath.Join(PastaBin, "agente-heild")
	if err := copiar(eu, programa); err != nil {
		return err
	}
	// Fechada a pasta antes de olhar o config.json: daqui em diante o serviço não o troca.
	if err := fecharPasta(dados, gid); err != nil {
		return err
	}
	if err := conferirConfig(dados); err != nil {
		return err
	}
	// O que o `vincular` gravou antes (como root) passa para a conta do serviço.
	if err := sistema.HerdarDono(dados); err != nil {
		return err
	}
	if err := ProtegerConfig(dados); err != nil {
		return err
	}
	texto, err := Unidade(programa, dados, Usuario)
	if err != nil {
		return err
	}
	if err := os.WriteFile(ArqSystemd, []byte(texto), 0o644); err != nil {
		return err
	}
	for _, args := range [][]string{{"daemon-reload"}, {"enable", Nome}, {"restart", Nome}} {
		if err := rodar("systemctl", args...); err != nil {
			return err
		}
	}
	fmt.Fprintf(saida, "Serviço %s instalado e iniciado.\nDê leitura nas pastas à conta %s (e gravação só na pasta de recebidos), por exemplo:\n  setfacl -R -m u:%s:rX -m d:u:%s:rX /srv/contabilidade\n", Nome, Usuario, Usuario, Usuario)
	return nil
}

// Desinstalar para e remove o serviço; os dados só com `apagarDados`.
func Desinstalar(dados string, apagarDados bool) error {
	if os.Geteuid() != 0 {
		return errors.New("rode como root (sudo)")
	}
	_ = rodar("systemctl", "disable", "--now", Nome)
	if err := os.Remove(ArqSystemd); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	_ = rodar("systemctl", "daemon-reload")
	if err := os.RemoveAll(PastaBin); err != nil {
		return err
	}
	if apagarDados {
		return os.RemoveAll(dados)
	}
	return nil
}
