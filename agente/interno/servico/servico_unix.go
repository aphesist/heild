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
	"strconv"
	"syscall"
	"text/template"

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

// ProtegerDados confere a pasta de dados e a cria fechada (0750).
func ProtegerDados(dados string) error {
	if err := conferirPastaDeDados(dados); err != nil {
		return err
	}
	if err := os.MkdirAll(dados, 0o750); err != nil {
		return err
	}
	return conferirConteudo(dados, func(string) error { return nil })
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
	u, err := user.Lookup(Usuario)
	if err != nil {
		return err
	}
	uid, _ := strconv.Atoi(u.Uid)
	gid, _ := strconv.Atoi(u.Gid)
	for _, d := range []string{PastaBin, dados} {
		if err := os.MkdirAll(d, 0o750); err != nil {
			return err
		}
	}
	// O programa é do root (o serviço não o altera); os dados são da conta do serviço.
	if err := os.Chmod(PastaBin, 0o755); err != nil {
		return err
	}
	programa := filepath.Join(PastaBin, "agente-heild")
	if err := copiar(eu, programa); err != nil {
		return err
	}
	// O que o `vincular` gravou antes (como root) passa para a conta do serviço.
	if err := os.Chown(dados, uid, gid); err != nil {
		return err
	}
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
