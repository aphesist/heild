// Package identidade guarda o par de chaves do dispositivo. A privada nasce aqui e não sai.
package identidade

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/aphesist/heild/agente/interno/config"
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

// Credencial é o que identifica o dispositivo num pedido (nada disso é segredo sem a chave).
type Credencial struct {
	EscritorioID, DispositivoID, Selo string
}

// Esquema do cabeçalho `Authorization` do dispositivo.
const Esquema = "Heild-Agente"

// TextoAssinado é o que a assinatura cobre: método, caminho com a consulta, hash do corpo,
// hora e um número que só vale uma vez. Quem vir o pedido passar não consegue fazer outro.
func TextoAssinado(metodo, caminho string, corpo []byte, ms int64, nonce string, cred Credencial) string {
	soma := sha256.Sum256(corpo)
	return strings.Join([]string{"heild-pedido-v1", metodo, caminho, hex.EncodeToString(soma[:]), strconv.FormatInt(ms, 10), nonce, cred.EscritorioID, cred.DispositivoID}, "\n")
}

// Autorizacao assina um pedido; `agora` já corrigido pelo relógio do servidor.
func (c *Chave) Autorizacao(metodo, caminho string, corpo []byte, cred Credencial, agora time.Time) string {
	n := make([]byte, 16)
	_, _ = rand.Read(n)
	nonce, ms := b64.EncodeToString(n), agora.UnixMilli()
	return fmt.Sprintf("%s esc=%s,id=%s,pk=%s,selo=%s,ts=%d,n=%s,sig=%s", Esquema,
		b64.EncodeToString([]byte(cred.EscritorioID)), b64.EncodeToString([]byte(cred.DispositivoID)),
		c.Publica(), cred.Selo, ms, nonce, c.Assinar(TextoAssinado(metodo, caminho, corpo, ms, nonce, cred)))
}
