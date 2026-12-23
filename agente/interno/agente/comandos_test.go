package agente

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/aphesist/heild/agente/interno/cliente"
	"github.com/aphesist/heild/agente/interno/config"
	"github.com/aphesist/heild/agente/interno/identidade"
	"github.com/aphesist/heild/agente/interno/limites"
	"github.com/aphesist/heild/agente/interno/protocolo"
	"github.com/aphesist/heild/agente/interno/raizes"
)

// armazem faz o papel do armazenamento: guarda o que recebe e entrega o que se manda.
type armazem struct {
	*httptest.Server
	mu        sync.Mutex
	recebido  []byte
	entrega   string
	aoReceber func()
}

func bancada(t *testing.T, teto []string) (*agente, *armazem, string) {
	t.Helper()
	s := &armazem{}
	s.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		s.mu.Lock()
		defer s.mu.Unlock()
		if r.Method == http.MethodGet {
			_, _ = io.WriteString(w, s.entrega)
			return
		}
		if s.aoReceber != nil {
			s.aoReceber()
		}
		s.recebido, _ = io.ReadAll(r.Body)
	}))
	t.Cleanup(s.Close)
	t.Setenv("NO_PROXY", "127.0.0.1")
	pasta := t.TempDir()
	declarada, err := raizes.Declarar(pasta, "")
	if err != nil {
		t.Fatal(err)
	}
	cfg := config.Config{Servidor: s.URL, DispositivoID: "d", PastasDeGravacao: teto}
	chave, err := identidade.Nova()
	if err != nil {
		t.Fatal(err)
	}
	cli, err := cliente.Novo(cfg, chave)
	if err != nil {
		t.Fatal(err)
	}
	raiz, err := raizes.Abrir("r1", pasta, raizes.Politica{Permitidas: []raizes.Permitida{declarada}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = raiz.Fechar() })
	return &agente{
		log: slog.New(slog.DiscardHandler), cfg: cfg, cliente: cli, envio: limites.NovaBanda(1000),
		abertas:  map[string]*raizes.Raiz{"r1": raiz},
		servidor: doServidor{Raizes: []protocolo.Raiz{{ID: "r1", Caminho: pasta, PastasDeGravacao: []string{"Heild", "Contratos"}}}},
		pista:    make(chan struct{}, 1),
	}, s, pasta
}

func escrever(t *testing.T, caminho, texto string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(caminho), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(caminho, []byte(texto), 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestBuscar(t *testing.T) {
	a, s, pasta := bancada(t, nil)
	ctx := context.Background()
	original := filepath.Join(pasta, "Padaria", "nota.pdf")
	escrever(t, original, "conteúdo da nota")
	pedir := func(chave string, maximo int64) protocolo.Resultado {
		return a.buscar(ctx, protocolo.DadosComando{RaizID: "r1", Chave: chave, URL: s.URL + "/envio", TamanhoMaximo: maximo})
	}
	if r := pedir("Padaria/nota.pdf", 0); !r.OK || string(s.recebido) != "conteúdo da nota" || r.Dados.Tamanho != int64(len(s.recebido)) {
		t.Fatalf("%+v %q", r, s.recebido)
	}
	for chave, codigo := range map[string]string{"Padaria/sumiu.pdf": protocolo.NaoEncontrado, "../fora": protocolo.ForaDasPastas, "/etc/passwd": protocolo.ForaDasPastas} {
		if r := pedir(chave, 0); r.OK || r.Codigo == "" || (codigo == protocolo.NaoEncontrado && r.Codigo != codigo) {
			t.Error(chave, r.Codigo)
		}
	}
	if r := pedir("Padaria/nota.pdf", 3); r.Codigo != protocolo.GrandeDemais {
		t.Error(r)
	}
	if r := a.buscar(ctx, protocolo.DadosComando{RaizID: "outra", Chave: "x", URL: s.URL}); r.Codigo != protocolo.ForaDasPastas {
		t.Error(r)
	}
	// Endereço que a máquina não aceita: nada sai, e não se insiste.
	s.recebido = nil
	if r := a.buscar(ctx, protocolo.DadosComando{RaizID: "r1", Chave: "Padaria/nota.pdf", URL: "https://roubo.invalid/x"}); r.Codigo != protocolo.FalhaEnvio || s.recebido != nil {
		t.Error(r)
	}
	// Muda a cada envio: nunca se entrega uma mistura como se fosse o arquivo.
	n := 0
	s.aoReceber = func() {
		n++
		escrever(t, original, "conteúdo da nota"+strings.Repeat("!", n))
	}
	if r := pedir("Padaria/nota.pdf", 0); r.OK || r.Codigo != protocolo.ArquivoMudou {
		t.Errorf("%+v", r)
	}
}

func TestGravar(t *testing.T) {
	a, s, pasta := bancada(t, nil)
	ctx := context.Background()
	s.entrega = "guia gerada"
	soma := sha256.Sum256([]byte(s.entrega))
	pedir := func(chave string) protocolo.Resultado {
		return a.gravar(ctx, protocolo.DadosComando{RaizID: "r1", Chave: chave, URL: s.URL + "/g", Tamanho: int64(len(s.entrega)), SHA256: hex.EncodeToString(soma[:])})
	}
	r := pedir("Heild/Recebidos/guia.pdf")
	if !r.OK || r.Dados.Chave != "Heild/Recebidos/guia.pdf" {
		t.Fatalf("%+v", r)
	}
	if b, err := os.ReadFile(filepath.Join(pasta, "Heild", "Recebidos", "guia.pdf")); err != nil || string(b) != s.entrega {
		t.Fatal(string(b), err)
	}
	// Ponto no fim do nome de uma pasta sai, como o Windows faria.
	if r := pedir("Heild/Padaria S.A./guia.pdf"); !r.OK || r.Dados.Chave != "Heild/Padaria S.A/guia.pdf" {
		t.Fatalf("%+v", r)
	}
	// Tipos que fazem o Windows executar ou buscar coisa fora, e nomes que enganam.
	for _, nome := range []string{"a.url", "a.scf", "a.lnk", "a.library-ms", "a.exe", "a.hta", "a.exe.pdf", "a\u202Efdp.pdf", "a\n.pdf", "desktop.ini", "a.pdf.", ".heild-tmp-a.pdf"} {
		if r := pedir("Heild/" + nome); r.OK || r.Codigo != protocolo.ForaDasPastas {
			t.Errorf("gravou %q: %+v", nome, r)
		}
	}
	// A tela manda gravar em Contratos, mas o teto desta máquina é só `Heild`.
	if r := pedir("Contratos/x.pdf"); r.Codigo != protocolo.PastaNaoGravavel {
		t.Errorf("fora do teto local: %+v", r)
	}
	// E o teto local não dispensa o que a tela definiu.
	b, s2, _ := bancada(t, []string{"Outra"})
	b.servidor.Raizes[0].PastasDeGravacao = []string{"Heild"}
	if r := b.gravar(ctx, protocolo.DadosComando{RaizID: "r1", Chave: "Outra/x.pdf", URL: s2.URL}); r.Codigo != protocolo.PastaNaoGravavel {
		t.Errorf("fora do que a tela definiu: %+v", r)
	}
	for _, fora := range []string{"guia.pdf", "Clientes/guia.pdf", "Heild/../x.pdf"} {
		if r := pedir(fora); r.OK {
			t.Errorf("gravou fora: %q", fora)
		}
	}
	s.entrega = "outra coisa"
	if r := pedir("Heild/trocada.pdf"); r.Codigo != protocolo.HashNaoConfere {
		t.Errorf("%+v", r)
	}
	if sobras, _ := filepath.Glob(filepath.Join(pasta, "Heild", ".heild-tmp-*")); len(sobras) != 0 {
		t.Error("sobrou temporário", sobras)
	}
}

// Nome de arquivo de cliente não vai para o registro da máquina.
func TestErroSemNomeDeArquivo(t *testing.T) {
	a, _, pasta := bancada(t, nil)
	var registro strings.Builder
	a.log = slog.New(slog.NewTextHandler(&registro, nil))
	_, err := os.Open(filepath.Join(pasta, "Cliente Sigiloso", "holerite.pdf"))
	a.falhou(context.Background(), "ler", fmt.Errorf("lote: %w", err))
	a.log.Warn("publicar", "erro", semNome(&os.LinkError{Op: "link", Old: "Cliente Sigiloso/a", New: "Cliente Sigiloso/b", Err: os.ErrExist}))
	if s := registro.String(); strings.Contains(s, "Sigiloso") || strings.Contains(s, "holerite") || !strings.Contains(s, "open") {
		t.Fatal(s)
	}
}

// gravar põe a marca da Web; num disco que não a guarda, .doc, .xls e .rtf são recusados.
func TestGravarMarcaAOrigem(t *testing.T) {
	a, s, pasta := bancada(t, nil)
	antes := marcarDaInternet
	defer func() { marcarDaInternet = antes }()
	var marcados []string
	var semMarca error
	marcarDaInternet = func(_ *os.Root, nome string) error {
		marcados = append(marcados, nome)
		return semMarca
	}
	s.entrega = "planilha"
	soma := sha256.Sum256([]byte(s.entrega))
	pedir := func(chave string) protocolo.Resultado {
		return a.gravar(context.Background(), protocolo.DadosComando{RaizID: "r1", Chave: chave, URL: s.URL + "/g", Tamanho: int64(len(s.entrega)), SHA256: hex.EncodeToString(soma[:])})
	}
	if r := pedir("Heild/um.xls"); !r.OK || len(marcados) != 1 {
		t.Fatalf("%+v %v", r, marcados)
	}
	semMarca = errors.New("sem fluxo alternativo")
	for _, nome := range []string{"dois.xls", "tres.DOC", "quatro.rtf"} {
		if r := pedir("Heild/" + nome); r.OK {
			t.Error("gravou sem a marca:", nome)
		}
		if _, err := os.Stat(filepath.Join(pasta, "Heild", nome)); err == nil {
			t.Error("ficou no disco:", nome)
		}
	}
	if len(marcados) != 4 {
		t.Error(marcados)
	}
	if r := pedir("Heild/cinco.pdf"); !r.OK || len(a.erros) != 1 {
		t.Errorf("%+v %v", r, a.erros)
	}
	if sobras, _ := filepath.Glob(filepath.Join(pasta, "Heild", ".heild-tmp-*")); len(sobras) != 0 {
		t.Error("sobrou temporário", sobras)
	}
}

// Onde não há link, o arquivo é copiado: a cópia também precisa da marca.
func TestCopiaSemMarcaNaoFica(t *testing.T) {
	dir := t.TempDir()
	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	defer root.Close()
	escrever(t, filepath.Join(dir, "tmp"), "planilha")
	antes := marcarDaInternet
	defer func() { marcarDaInternet = antes }()
	marcarDaInternet = func(*os.Root, string) error { return errors.New("sem fluxo alternativo") }
	if err := copiarExclusivo(root, "tmp", "a.xls", 0o600); !errors.Is(err, errSemMarca) {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "a.xls")); err == nil {
		t.Fatal("a cópia sem marca ficou")
	}
	if err := copiarExclusivo(root, "tmp", "a.pdf", 0o600); err != nil {
		t.Fatal(err)
	}
}
