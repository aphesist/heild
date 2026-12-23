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
)

// Config é escrita no vínculo; o resto o dono da máquina pode ajustar (limites e pastas permitidas).
type Config struct {
	Servidor      string `json:"servidor"`
	EscritorioID  string `json:"escritorio_id"`
	DispositivoID string `json:"dispositivo_id"`
	Nome          string `json:"nome"`
	// Proxy HTTP(S) explícito; vazio usa o do sistema.
	Proxy string `json:"proxy,omitempty"`
	// PastasPermitidas é o limite LOCAL e obrigatório, com os caminhos reais: só o que estiver
	// dentro delas é aceito, mesmo que a tela peça outra pasta. Sem a lista o agente não sobe.
	PastasPermitidas []string `json:"pastas_permitidas,omitempty"`
	// Limites em MiB por segundo (0 = o padrão).
	DiscoMiBs float64 `json:"disco_mib_s,omitempty"`
	EnvioMiBs float64 `json:"envio_mib_s,omitempty"`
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

// ErrSemVinculo: a máquina ainda não foi vinculada.
var ErrSemVinculo = errors.New("este servidor ainda não foi vinculado: rode `agente-heild vincular`")

func Ler(dados string) (Config, error) {
	var c Config
	b, err := os.ReadFile(arquivo(dados))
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
	return GravarAtomico(arquivo(dados), b, 0o600)
}

// GravarAtomico grava num temporário e renomeia: queda no meio não deixa arquivo pela metade.
func GravarAtomico(caminho string, b []byte, modo fs.FileMode) error {
	f, err := os.CreateTemp(filepath.Dir(caminho), ".tmp-*")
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
