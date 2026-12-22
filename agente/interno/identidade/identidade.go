// Package identidade guarda o par de chaves do dispositivo. A privada nasce aqui e não sai.
package identidade

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"time"

	"github.com/aphesist/heild/agente/interno/config"
	"github.com/aphesist/heild/agente/interno/protocolo"
)

var b64 = base64.RawURLEncoding

type Chave struct{ privada ed25519.PrivateKey }

func arquivo(dados string) string { return filepath.Join(dados, "chave") }

// Nova cria o par de chaves, ainda só na memória (grava depois que o vínculo der certo).
func Nova() (*Chave, error) {
	_, privada, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	return &Chave{privada}, nil
}

// Salvar guarda a privada (0600; no Windows, cifrada pelo DPAPI da máquina).
func (c *Chave) Salvar(dados string) error {
	protegida, err := proteger(c.privada.Seed())
	if err != nil {
		return fmt.Errorf("proteger a chave: %w", err)
	}
	return config.GravarAtomico(arquivo(dados), protegida, 0o600)
}

func Ler(dados string) (*Chave, error) {
	b, err := os.ReadFile(arquivo(dados))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, config.ErrSemVinculo
	}
	if err != nil {
		return nil, err
	}
	semente, err := desproteger(b)
	if err != nil {
		return nil, fmt.Errorf("ler a chave do dispositivo: %w", err)
	}
	if len(semente) != ed25519.SeedSize {
		return nil, errors.New("a chave do dispositivo está corrompida")
	}
	return &Chave{ed25519.NewKeyFromSeed(semente)}, nil
}

func (c *Chave) Publica() string { return b64.EncodeToString(c.privada.Public().(ed25519.PublicKey)) }

func (c *Chave) Assinar(mensagem string) string {
	return b64.EncodeToString(ed25519.Sign(c.privada, []byte(mensagem)))
}

// Token é um JWT EdDSA de 15 minutos; `agora` já corrigido pelo relógio do servidor.
func (c *Chave) Token(escritorioID, dispositivoID string, agora time.Time) string {
	cabecalho := b64.EncodeToString([]byte(`{"alg":"EdDSA","typ":"JWT"}`))
	corpo, _ := json.Marshal(map[string]any{
		"iss": dispositivoID, "sub": dispositivoID, "esc": escritorioID, "aud": protocolo.PublicoToken,
		"iat": agora.Unix(), "exp": agora.Add(protocolo.ValidadeToken).Unix(),
	})
	parte := cabecalho + "." + b64.EncodeToString(corpo)
	return parte + "." + c.Assinar(parte)
}
