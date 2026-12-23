// Package config é o que fica na máquina: a pasta de dados e o arquivo de configuração local.
package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"

	"github.com/aphesist/heild/agente/interno/raizes"
	"github.com/aphesist/heild/agente/interno/sistema"
)

// Config é escrita no vínculo; o resto o dono da máquina pode ajustar (limites e pastas permitidas).
type Config struct {
	Servidor      string `json:"servidor"`
	EscritorioID  string `json:"escritorio_id"`
	DispositivoID string `json:"dispositivo_id"`
	Nome          string `json:"nome"`
	// Proxy HTTP(S) explícito; vazio usa o do sistema.
	Proxy string `json:"proxy,omitempty"`
	// PastasPermitidas é o limite LOCAL e obrigatório: só o que estiver dentro delas é aceito,
	// mesmo que a tela peça outra pasta. Sem a lista o agente não sobe. Muda só por `vincular`
	// ou `pastas` (administrador): a conta do serviço não escreve neste arquivo.
	PastasPermitidas []raizes.Permitida `json:"pastas_permitidas,omitempty"`
	// PastasDeGravacao é o teto local de onde se grava, relativo a cada pasta (padrão: `Heild`).
	PastasDeGravacao []string `json:"pastas_de_gravacao,omitempty"`
	// HostsDeArquivo são os únicos endereços (`host` ou `host:porta`) para onde os arquivos
	// vão e de onde vêm, além do próprio servidor. Fixados no vínculo.
	HostsDeArquivo []string `json:"hosts_de_arquivo,omitempty"`
	// CanalAtualizacao fixado no vínculo (`estavel` ou `piloto`): o servidor não muda depois.
	CanalAtualizacao string `json:"canal_atualizacao,omitempty"`
	// O que o administrador informou na linha de comando vale mais que o servidor, inclusive
	// num vínculo novo com o mesmo servidor.
	HostsDoAdministrador bool `json:"hosts_do_administrador,omitempty"`
	CanalDoAdministrador bool `json:"canal_do_administrador,omitempty"`
	// Selo é a marca do servidor sobre a chave pública deste dispositivo, mandada em cada pedido.
	Selo string `json:"selo,omitempty"`
	// Limites em MiB por segundo (0 = o padrão).
	DiscoMiBs float64 `json:"disco_mib_s,omitempty"`
	EnvioMiBs float64 `json:"envio_mib_s,omitempty"`
	// AssentarSegundos: arquivo alterado há menos que isso entra no índice sem hash e é lido
	// depois (0 = 120; negativo = lê na hora).
	AssentarSegundos float64 `json:"assentar_segundos,omitempty"`
	// VarreduraMinutos é o intervalo da varredura completa (0 = 15).
	VarreduraMinutos float64 `json:"varredura_minutos,omitempty"`
	// AtualizacaoMinutos é o intervalo da busca por versão nova (0 = um minuto depois de subir
	// e a cada 6 horas).
	AtualizacaoMinutos float64 `json:"atualizacao_minutos,omitempty"`
}

const (
	DiscoPadraoMiBs = 40
	EnvioPadraoMiBs = 10
)

// PastaPadrao é onde ficam chave, índice, registro e versões.
func PastaPadrao() string {
	if p := os.Getenv("HEILD_AGENTE_DADOS"); p != "" {
		return p
	}
	if runtime.GOOS == "windows" {
		base := os.Getenv("ProgramData")
		if base == "" {
			base = `C:\ProgramData`
		}
		return filepath.Join(base, "Heild", "Agente")
	}
	return "/var/lib/heild-agente"
}

func arquivo(dados string) string { return filepath.Join(dados, "config.json") }

// Arquivo é o caminho do config.json.
func Arquivo(dados string) string { return arquivo(dados) }

// ErrSemVinculo: a máquina ainda não foi vinculada.
var ErrSemVinculo = errors.New("este servidor ainda não foi vinculado: rode `agente-heild vincular`")

func Ler(dados string) (Config, error) {
	var c Config
	b, err := sistema.LerDoAdministrador(arquivo(dados))
	if errors.Is(err, fs.ErrNotExist) {
		return c, ErrSemVinculo
	}
	if err != nil {
		return c, err
	}
	if err := json.Unmarshal(b, &c); err != nil {
		return c, fmt.Errorf("config.json: %w", err)
	}
	if c.Servidor == "" || c.DispositivoID == "" {
		return c, ErrSemVinculo
	}
	return c, nil
}

func Gravar(dados string, c Config) error {
	b, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	return gravar(arquivo(dados), b, 0o600, sistema.CriarTemporarioDoAdministrador)
}

// GravarAtomico grava num temporário e renomeia: queda no meio não deixa arquivo pela metade.
func GravarAtomico(caminho string, b []byte, modo fs.FileMode) error {
	return gravar(caminho, b, modo, func(pasta string) (*os.File, error) { return os.CreateTemp(pasta, ".tmp-*") })
}

func gravar(caminho string, b []byte, modo fs.FileMode, criar func(string) (*os.File, error)) error {
	f, err := criar(filepath.Dir(caminho))
	if err != nil {
		return err
	}
	defer os.Remove(f.Name())
	_, err = f.Write(b)
	if err == nil {
		err = f.Chmod(modo)
	}
	if err == nil {
		err = f.Sync()
	}
	if errF := f.Close(); err == nil {
		err = errF
	}
	if err != nil {
		return err
	}
	return os.Rename(f.Name(), caminho)
}

// Declaradas são as pastas permitidas que foram gravadas como se deve.
func (c Config) Declaradas() []raizes.Permitida {
	var d []raizes.Permitida
	for _, p := range c.PastasPermitidas {
		if p.Declarada() {
			d = append(d, p)
		}
	}
	return d
}

// TetoDeGravacao é o limite local de gravação, com o padrão.
func (c Config) TetoDeGravacao() []string {
	if len(c.PastasDeGravacao) > 0 {
		return c.PastasDeGravacao
	}
	return []string{"Heild"}
}
