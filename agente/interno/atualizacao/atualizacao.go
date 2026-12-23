// Package atualizacao só aplica o que o dono da chave de publicação assinou. Um servidor
// comprometido pode oferecer arquivos, mas não instala nada: sem assinatura, não roda.
package atualizacao

import (
	"cmp"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/aphesist/heild/agente/interno/cliente"
	"github.com/aphesist/heild/agente/interno/config"
	"github.com/aphesist/heild/agente/interno/protocolo"
	"github.com/aphesist/heild/agente/interno/versao"
)

const maximoPrograma = 200 << 20

type Binario struct {
	Arquivo string `json:"arquivo"`
	Tamanho int64  `json:"tamanho"`
	SHA256  string `json:"sha256"`
}

// Elo declara a chave de publicação seguinte, assinado pela anterior.
type Elo struct {
	Chave      string `json:"chave"`
	Assinatura string `json:"assinatura"`
}

const maximoDeElos = 8

// TextoDoElo é o que a chave antiga assina. O prefixo impede que a assinatura de um manifesto
// valha como declaração de chave, e o contrário.
func TextoDoElo(chaveNova string) []byte { return []byte("heild-rotacao-v1\n" + chaveNova) }

type Manifesto struct {
	// Cadeia leva quem confia numa chave antiga até a que assinou este manifesto. Vai dentro
	// de todo manifesto depois de uma troca, para quem ficou desligado também chegar lá.
	Cadeia      []Elo              `json:"cadeia,omitempty"`
	Versao      string             `json:"versao"`
	Canal       string             `json:"canal"`
	PublicadoEm string             `json:"publicado_em"`
	Binarios    map[string]Binario `json:"binarios"`
}

var (
	nomeVersao  = regexp.MustCompile(`^\d{1,5}\.\d{1,5}\.\d{1,5}(-[0-9A-Za-z.]{1,20})?$`)
	nomeArquivo = regexp.MustCompile(`^agente-heild[A-Za-z0-9_.-]{0,80}$`)
)

// Plataforma é a chave do binário deste computador no manifesto.
func Plataforma() string { return runtime.GOOS + "-" + runtime.GOARCH }

// Programa é o nome do executável.
func Programa() string {
	if runtime.GOOS == "windows" {
		return "agente-heild.exe"
	}
	return "agente-heild"
}

func chavePublicaDe(s string) (ed25519.PublicKey, bool) {
	b, err := base64.RawURLEncoding.DecodeString(s)
	return b, err == nil && len(b) == ed25519.PublicKeySize
}

func assinou(chave ed25519.PublicKey, texto []byte, assinatura string) bool {
	sig, err := base64.RawURLEncoding.DecodeString(strings.TrimSpace(assinatura))
	return err == nil && ed25519.Verify(chave, texto, sig)
}

// Verificar confere a assinatura sobre os bytes exatos do manifesto, com a chave gravada no
// programa ou com uma que ela (direta ou indiretamente) tenha declarado.
func Verificar(manifesto []byte, assinatura, chavePublica string) (Manifesto, error) {
	var m Manifesto
	chave, ok := chavePublicaDe(chavePublica)
	if !ok {
		return m, errors.New("este agente foi compilado sem chave de publicação válida")
	}
	// A cadeia é lida antes de conferir: nada dela vale sem a assinatura de cada elo.
	errLido := json.Unmarshal(manifesto, &m)
	confere := assinou(chave, manifesto, assinatura)
	if !confere && errLido == nil && len(m.Cadeia) <= maximoDeElos {
		for _, e := range m.Cadeia {
			nova, ok := chavePublicaDe(e.Chave)
			if ok && assinou(chave, TextoDoElo(e.Chave), e.Assinatura) {
				chave = nova
			}
		}
		confere = assinou(chave, manifesto, assinatura)
	}
	if !confere {
		return Manifesto{}, errors.New("a assinatura da atualização não confere")
	}
	if errLido != nil {
		return Manifesto{}, errLido
	}
	if !nomeVersao.MatchString(m.Versao) {
		return m, errors.New("versão inválida no manifesto")
	}
	return m, nil
}

// MaisNova diz se `a` é posterior a `b` (nunca se volta a uma versão anterior por atualização).
func MaisNova(a, b string) bool {
	partes := func(v string) ([3]int, string) {
		base, pre, _ := strings.Cut(v, "-")
		var n [3]int
		for i, p := range strings.SplitN(base, ".", 3) {
			n[i], _ = strconv.Atoi(p)
		}
		return n, pre
	}
	na, pa := partes(a)
	nb, pb := partes(b)
	for i := range na {
		if na[i] != nb[i] {
			return na[i] > nb[i]
		}
	}
	// 1.0.0 é posterior a 1.0.0-rc1.
	if (pa == "") != (pb == "") {
		return pa == ""
	}
	return compararPre(pa, pb) > 0
}

var trechos = regexp.MustCompile(`\d+|[^\d.]+|\.`)

// compararPre compara o sufixo lendo os números como números: rc10 vem depois de rc9.
func compararPre(a, b string) int {
	x, y := trechos.FindAllString(a, -1), trechos.FindAllString(b, -1)
	for i := 0; i < len(x) && i < len(y); i++ {
		m, errM := strconv.ParseUint(x[i], 10, 64)
		n, errN := strconv.ParseUint(y[i], 10, 64)
		var d int
		if errM == nil && errN == nil {
			d = cmp.Compare(m, n)
		} else {
			d = strings.Compare(x[i], y[i])
		}
		if d != 0 {
			return d
		}
	}
	return cmp.Compare(len(x), len(y))
}

func Pasta(dados string) string { return filepath.Join(dados, "versoes") }

// Ler um marcador (`atual`, `pendente`).
func Ler(dados, nome string) string {
	b, _ := os.ReadFile(filepath.Join(Pasta(dados), nome))
	v := strings.TrimSpace(string(b))
	if !nomeVersao.MatchString(v) {
		return ""
	}
	return v
}

func Marcar(dados, nome, v string) error {
	if v == "" {
		err := os.Remove(filepath.Join(Pasta(dados), nome))
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	return config.GravarAtomico(filepath.Join(Pasta(dados), nome), []byte(v+"\n"), 0o640)
}

func recusadas(dados string) []string {
	b, _ := os.ReadFile(filepath.Join(Pasta(dados), "recusadas"))
	return strings.Fields(string(b))
}

// Recusar guarda a versão que não subiu, para não tentar de novo.
func Recusar(dados, v string) error {
	return config.GravarAtomico(filepath.Join(Pasta(dados), "recusadas"), []byte(strings.Join(append(recusadas(dados), v), "\n")+"\n"), 0o640)
}

// Uma versão que não conecta no prazo pode ser culpa da rede: é tentada de novo, cada vez
// mais tarde, e na terceira é recusada.
const (
	PrazosParaRecusar = 3
	recuoDoPrazo      = 6 * time.Hour
)

type adiada struct {
	Vezes  int       `json:"vezes"`
	Depois time.Time `json:"depois"`
}

func adiadas(dados string) map[string]adiada {
	m := map[string]adiada{}
	b, err := os.ReadFile(filepath.Join(Pasta(dados), "adiadas.json"))
	if err == nil && json.Unmarshal(b, &m) != nil {
		m = map[string]adiada{}
	}
	return m
}

// Adiar registra que a versão não conectou no prazo.
func Adiar(dados, v string, agora time.Time) error {
	m := adiadas(dados)
	a := m[v]
	a.Vezes++
	a.Depois = agora.Add(recuoDoPrazo << min(a.Vezes-1, 4))
	m[v] = a
	b, _ := json.Marshal(m)
	err := config.GravarAtomico(filepath.Join(Pasta(dados), "adiadas.json"), b, 0o640)
	if a.Vezes >= PrazosParaRecusar {
		return errors.Join(err, Recusar(dados, v))
	}
	return err
}

// Aceitavel diz se a versão pode ser baixada agora.
func Aceitavel(dados, v string, agora time.Time) bool {
	return !slices.Contains(recusadas(dados), v) && !agora.Before(adiadas(dados)[v].Depois)
}

// Estado da última atualização, para a saúde.
func Estado(dados string) *protocolo.Atualizacao {
	b, err := os.ReadFile(filepath.Join(Pasta(dados), "estado.json"))
	var e protocolo.Atualizacao
	if err != nil || json.Unmarshal(b, &e) != nil || e.Versao == "" {
		return nil
	}
	return &e
}

func GravarEstado(dados, v, estado, motivo string) {
	// O servidor limita o campo; um erro longo não pode fazer a saúde inteira ser recusada.
	if r := []rune(motivo); len(r) > 140 {
		motivo = string(r[:140])
	}
	b, _ := json.Marshal(protocolo.Atualizacao{Versao: v, Estado: estado, Motivo: motivo})
	_ = os.MkdirAll(Pasta(dados), 0o750)
	_ = config.GravarAtomico(filepath.Join(Pasta(dados), "estado.json"), b, 0o640)
}

func conferirPrograma(caminho string, b Binario) error {
	f, err := os.Open(caminho)
	if err != nil {
		return err
	}
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(h, f)
	if err != nil {
		return err
	}
	if n != b.Tamanho || hex.EncodeToString(h.Sum(nil)) != b.SHA256 {
		return errors.New("o programa baixado não bate com o manifesto assinado")
	}
	return nil
}

// Conferida devolve o programa de uma versão baixada, depois de conferir tudo de novo. É o que
// o supervisor chama antes de executar.
func Conferida(dados, v, chavePublica string) (string, error) {
	if !nomeVersao.MatchString(v) {
		return "", errors.New("versão inválida")
	}
	dir := filepath.Join(Pasta(dados), v)
	bruto, err := os.ReadFile(filepath.Join(dir, "manifesto.json"))
	if err != nil {
		return "", err
	}
	sig, err := os.ReadFile(filepath.Join(dir, "manifesto.sig"))
	if err != nil {
		return "", err
	}
	m, err := Verificar(bruto, string(sig), chavePublica)
	if err != nil {
		return "", err
	}
	b, ok := m.Binarios[Plataforma()]
	if !ok || m.Versao != v {
		return "", errors.New("o manifesto não é desta versão")
	}
	caminho := filepath.Join(dir, Programa())
	return caminho, conferirPrograma(caminho, b)
}

// Procurar pergunta ao servidor, confere e baixa. Devolve a versão que ficou pendente.
func Procurar(ctx context.Context, cli *cliente.Cliente, dados, canal string) (string, error) {
	if versao.ChaveAtualizacao == "" {
		return "", nil
	}
	o, err := cli.Atualizacao(ctx, versao.Versao)
	if err != nil || o == nil {
		return "", err
	}
	bruto, err := base64.StdEncoding.DecodeString(o.Manifesto)
	if err != nil {
		return "", errors.New("manifesto ilegível")
	}
	m, err := Verificar(bruto, o.Assinatura, versao.ChaveAtualizacao)
	if err != nil {
		GravarEstado(dados, "0.0.0", "recusada", err.Error())
		return "", err
	}
	// Versão de piloto não entra num agente do canal estável, mesmo que o servidor mande.
	if canal != "piloto" && m.Canal != "estavel" {
		return "", nil
	}
	// Também contra a versão já aplicada: um programa que se diga menor do que o manifesto
	// faria a mesma versão ser baixada e aplicada sem fim, em todos os escritórios juntos.
	atual := Ler(dados, "atual")
	if !MaisNova(m.Versao, versao.Versao) || (atual != "" && !MaisNova(m.Versao, atual)) || !Aceitavel(dados, m.Versao, time.Now()) || Ler(dados, "pendente") == m.Versao {
		return "", nil
	}
	b, ok := m.Binarios[Plataforma()]
	if !ok || !nomeArquivo.MatchString(b.Arquivo) || b.Tamanho <= 0 || b.Tamanho > maximoPrograma {
		return "", fmt.Errorf("a versão %s não tem programa válido para %s", m.Versao, Plataforma())
	}
	dir := filepath.Join(Pasta(dados), m.Versao)
	if err := os.MkdirAll(dir, 0o750); err != nil {
		return "", err
	}
	parcial := filepath.Join(dir, Programa()+".parcial")
	defer os.Remove(parcial)
	f, err := os.OpenFile(parcial, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o750)
	if err != nil {
		return "", err
	}
	ctx, fim := context.WithTimeout(ctx, 30*time.Minute)
	defer fim()
	err = cli.BaixarVersao(ctx, o.Canal, b.Arquivo, f, b.Tamanho)
	if errF := f.Close(); err == nil {
		err = errF
	}
	if err == nil {
		err = conferirPrograma(parcial, b)
	}
	if err != nil {
		GravarEstado(dados, m.Versao, "recusada", err.Error())
		return "", err
	}
	if err := os.Rename(parcial, filepath.Join(dir, Programa())); err != nil {
		return "", err
	}
	if err := config.GravarAtomico(filepath.Join(dir, "manifesto.json"), bruto, 0o640); err != nil {
		return "", err
	}
	if err := config.GravarAtomico(filepath.Join(dir, "manifesto.sig"), []byte(o.Assinatura), 0o640); err != nil {
		return "", err
	}
	GravarEstado(dados, m.Versao, "aplicando", "")
	return m.Versao, Marcar(dados, "pendente", m.Versao)
}

// Limpar apaga versões que não são a atual, a anterior nem a pendente.
func Limpar(dados string) {
	entradas, err := os.ReadDir(Pasta(dados))
	if err != nil {
		return
	}
	atual, pendente, anterior := Ler(dados, "atual"), Ler(dados, "pendente"), Ler(dados, "anterior")
	for _, e := range entradas {
		if e.IsDir() && nomeVersao.MatchString(e.Name()) && e.Name() != atual && e.Name() != pendente && e.Name() != anterior {
			_ = os.RemoveAll(filepath.Join(Pasta(dados), e.Name()))
		}
	}
}
