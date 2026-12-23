// Package cliente fala com a API da Heild. Só conexão de saída: HTTPS e WebSocket na 443.
package cliente

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"

	"github.com/aphesist/heild/agente/interno/config"
	"github.com/aphesist/heild/agente/interno/identidade"
	"github.com/aphesist/heild/agente/interno/protocolo"
	"github.com/aphesist/heild/agente/interno/sistema"
	"github.com/aphesist/heild/agente/interno/versao"
)

// ErrRevogado: o escritório revogou este dispositivo. Não adianta insistir.
var ErrRevogado = errors.New("este dispositivo foi revogado pelo escritório")

// ErroServidor é uma recusa da API, com o código estável.
type ErroServidor struct {
	Status   int
	Codigo   string
	Mensagem string
}

func (e *ErroServidor) Error() string {
	return fmt.Sprintf("o servidor recusou (%d %s): %s", e.Status, e.Codigo, e.Mensagem)
}

type Cliente struct {
	base  *url.URL
	cfg   config.Config
	chave *identidade.Chave
	http  *http.Client

	arquivos destinos

	mu     sync.Mutex
	desvio time.Duration
}

// Endereco confere o endereço do servidor: HTTPS sempre, menos na própria máquina (testes).
func Endereco(s string) (*url.URL, error) {
	u, err := url.Parse(strings.TrimSuffix(s, "/"))
	if err != nil || u.Host == "" || u.User != nil || u.RawQuery != "" {
		return nil, fmt.Errorf("endereço do servidor inválido: %q", s)
	}
	if u.Scheme != "https" && !(u.Scheme == "http" && local(u.Hostname())) {
		return nil, fmt.Errorf("o servidor precisa ser https: %q", s)
	}
	return u, nil
}

func local(host string) bool {
	if host == "localhost" {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func transporte(proxy string) *http.Transport {
	t := http.DefaultTransport.(*http.Transport).Clone()
	doAmbiente := t.Proxy
	t.Proxy = func(r *http.Request) (*url.URL, error) {
		if proxy != "" {
			return url.Parse(comEsquema(proxy))
		}
		if u, err := doAmbiente(r); u != nil || err != nil {
			return u, err
		}
		if p := sistema.ProxyDoSistema(); p != "" && !local(r.URL.Hostname()) {
			return url.Parse(comEsquema(p))
		}
		return nil, nil
	}
	t.ResponseHeaderTimeout = 45 * time.Second
	return t
}

func comEsquema(p string) string {
	if strings.Contains(p, "://") {
		return p
	}
	return "http://" + p
}

func novoHTTP(proxy string) *http.Client {
	return &http.Client{
		Transport: transporte(proxy),
		// Redirecionamento levaria o pedido assinado para outro lugar: não se segue.
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
}

func Novo(cfg config.Config, chave *identidade.Chave) (*Cliente, error) {
	base, err := Endereco(cfg.Servidor)
	if err != nil {
		return nil, err
	}
	return &Cliente{base: base, cfg: cfg, chave: chave, http: novoHTTP(cfg.Proxy), arquivos: novosDestinos(base, cfg.HostsDeArquivo, cfg.Proxy)}, nil
}

// Agora é o relógio corrigido pelo do servidor (servidor de escritório com hora errada acontece).
func (c *Cliente) Agora() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return time.Now().Add(c.desvio)
}

func (c *Cliente) acertarRelogio(h http.Header) {
	d, err := http.ParseTime(h.Get("Date"))
	if err != nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	dif := time.Until(d)
	if dif.Abs() < 30*time.Second {
		dif = 0
	}
	if (dif - c.desvio).Abs() > 30*time.Second {
		c.desvio = dif
	}
}

// autorizacao assina este pedido (e só ele) com a chave do dispositivo.
func (c *Cliente) autorizacao(metodo, caminho string, corpo []byte) string {
	cred := identidade.Credencial{EscritorioID: c.cfg.EscritorioID, DispositivoID: c.cfg.DispositivoID, Selo: c.cfg.Selo}
	return c.chave.Autorizacao(metodo, caminho, corpo, cred, c.Agora())
}

type envelope struct {
	Resultado string          `json:"resultado"`
	Codigo    string          `json:"codigo"`
	Mensagem  string          `json:"mensagem"`
	Dados     json.RawMessage `json:"dados"`
}

func ler(r *http.Response, dados any) error {
	if r.StatusCode == http.StatusNoContent {
		return nil
	}
	var e envelope
	err := json.NewDecoder(io.LimitReader(r.Body, 8<<20)).Decode(&e)
	if r.StatusCode/100 != 2 {
		if e.Codigo == "DISPOSITIVO_REVOGADO" {
			return ErrRevogado
		}
		return &ErroServidor{r.StatusCode, e.Codigo, e.Mensagem}
	}
	if err != nil {
		return fmt.Errorf("resposta ilegível do servidor: %w", err)
	}
	if dados != nil && len(e.Dados) > 0 {
		return json.Unmarshal(e.Dados, dados)
	}
	return nil
}

func (c *Cliente) pedir(ctx context.Context, metodo, caminho string, corpo, dados any) error {
	var bruto []byte
	if corpo != nil {
		b, err := json.Marshal(corpo)
		if err != nil {
			return err
		}
		bruto = b
	}
	for tentativa := 0; ; tentativa++ {
		req, err := http.NewRequestWithContext(ctx, metodo, c.base.String()+caminho, bytes.NewReader(bruto))
		if err != nil {
			return err
		}
		req.Header.Set("Authorization", c.autorizacao(metodo, caminho, bruto))
		req.Header.Set("User-Agent", "heild-agente/"+versao.Versao)
		if corpo != nil {
			req.Header.Set("Content-Type", "application/json")
		}
		r, err := c.http.Do(req)
		if err != nil {
			return err
		}
		c.acertarRelogio(r.Header)
		err = ler(r, dados)
		r.Body.Close()
		var es *ErroServidor
		if errors.As(err, &es) && es.Status == 401 && tentativa == 0 {
			// Relógio corrigido agora: assina de novo, uma vez.
			continue
		}
		return err
	}
}

func comPrazo(ctx context.Context, d time.Duration) (context.Context, context.CancelFunc) {
	return context.WithTimeout(ctx, d)
}

func (c *Cliente) Indice(ctx context.Context, lote protocolo.Lote) error {
	ctx, f := comPrazo(ctx, time.Minute)
	defer f()
	return c.pedir(ctx, "POST", "/v1/agentes/indice", lote, nil)
}

func (c *Cliente) Resultado(ctx context.Context, id string, r protocolo.Resultado) error {
	ctx, f := comPrazo(ctx, 20*time.Second)
	defer f()
	return c.pedir(ctx, "POST", "/v1/agentes/comandos/"+url.PathEscape(id)+"/resultado", r, nil)
}

func (c *Cliente) Saude(ctx context.Context, s protocolo.Saude) error {
	ctx, f := comPrazo(ctx, 20*time.Second)
	defer f()
	return c.pedir(ctx, "POST", "/v1/agentes/saude", s, nil)
}

// Comandos é a espera longa.
func (c *Cliente) Comandos(ctx context.Context, raizesVersao int, retomar bool) ([]protocolo.Mensagem, error) {
	ctx, f := comPrazo(ctx, 45*time.Second)
	defer f()
	q := "/v1/agentes/comandos?espera=25&raizes_versao=" + strconv.Itoa(raizesVersao)
	if retomar {
		q += "&retomar=1"
	}
	var d struct {
		Mensagens []protocolo.Mensagem `json:"mensagens"`
	}
	err := c.pedir(ctx, "GET", q, nil, &d)
	return d.Mensagens, err
}

// ErroCanal: o WebSocket não abriu (proxy que não deixa, por exemplo).
type ErroCanal struct{ causa error }

func (e *ErroCanal) Error() string { return "o canal não abriu: " + e.causa.Error() }
func (e *ErroCanal) Unwrap() error { return e.causa }

// Canal abre o WebSocket e entrega as mensagens até cair.
func (c *Cliente) Canal(ctx context.Context, abriu func(), receber func(protocolo.Mensagem)) error {
	u := *c.base
	u.Scheme = strings.Replace(u.Scheme, "http", "ws", 1)
	u.Path += "/v1/agentes/canal"
	ctxAbrir, fim := comPrazo(ctx, 20*time.Second)
	defer fim()
	conn, r, err := websocket.Dial(ctxAbrir, u.String(), &websocket.DialOptions{
		HTTPClient: c.http,
		HTTPHeader: http.Header{"Authorization": {c.autorizacao("GET", "/v1/agentes/canal", nil)}, "User-Agent": {"heild-agente/" + versao.Versao}},
	})
	if err != nil {
		if r != nil {
			c.acertarRelogio(r.Header)
			if r.Body != nil {
				var es *ErroServidor
				switch e := ler(r, nil); {
				case errors.Is(e, ErrRevogado):
					return ErrRevogado
				case errors.As(e, &es) && es.Status == 401:
					return e
				}
			}
		}
		return &ErroCanal{err}
	}
	defer conn.CloseNow()
	conn.SetReadLimit(1 << 20)
	abriu()
	ctxLer, parar := context.WithCancel(ctx)
	defer parar()
	go func() {
		t := time.NewTicker(30 * time.Second)
		defer t.Stop()
		for {
			select {
			case <-ctxLer.Done():
				return
			case <-t.C:
				p, f := comPrazo(ctxLer, 15*time.Second)
				err := conn.Ping(p)
				f()
				if err != nil {
					parar()
					return
				}
			}
		}
	}()
	for {
		_, b, err := conn.Read(ctxLer)
		if err != nil {
			switch websocket.CloseStatus(err) {
			case protocolo.FecharRevogado:
				return ErrRevogado
			case protocolo.FecharCanalVencido:
				// O canal dura pouco: volta já, com um pedido novo.
				return nil
			}
			return err
		}
		var m protocolo.Mensagem
		if err := json.Unmarshal(b, &m); err != nil {
			return fmt.Errorf("mensagem ilegível: %w", err)
		}
		receber(m)
	}
}

// Enviar faz o PUT dos bytes no endereço pré-assinado (sem a credencial do dispositivo).
// semURL tira do erro o endereço pedido: a URL pré-assinada é uma credencial e não vai a log.
func semURL(err error) error {
	var ue *url.Error
	if errors.As(err, &ue) {
		return fmt.Errorf("%s: %w", ue.Op, ue.Err)
	}
	return err
}

func (c *Cliente) Enviar(ctx context.Context, endereco string, cabecalhos map[string]string, corpo io.Reader, tamanho int64) error {
	if tamanho == 0 {
		corpo = http.NoBody
	}
	req, err := http.NewRequestWithContext(ctx, "PUT", endereco, corpo)
	if err != nil {
		return semURL(err)
	}
	req.ContentLength = tamanho
	r, err := c.arquivos.pedir(req, cabecalhos)
	if err != nil {
		return semURL(err)
	}
	defer r.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(r.Body, 64<<10))
	if r.StatusCode/100 != 2 {
		return fmt.Errorf("o envio foi recusado (%d)", r.StatusCode)
	}
	return nil
}

// Receber faz o GET do endereço pré-assinado.
func (c *Cliente) Receber(ctx context.Context, endereco string, cabecalhos map[string]string) (io.ReadCloser, error) {
	req, err := http.NewRequestWithContext(ctx, "GET", endereco, nil)
	if err != nil {
		return nil, semURL(err)
	}
	r, err := c.arquivos.pedir(req, cabecalhos)
	if err != nil {
		return nil, semURL(err)
	}
	if r.StatusCode != 200 {
		r.Body.Close()
		return nil, fmt.Errorf("o download foi recusado (%d)", r.StatusCode)
	}
	return r.Body, nil
}

// Oferta de atualização: o manifesto assinado, byte a byte.
type Oferta struct {
	Canal      string `json:"canal"`
	Manifesto  string `json:"manifesto"`
	Assinatura string `json:"assinatura"`
}

func (c *Cliente) Atualizacao(ctx context.Context, atual string) (*Oferta, error) {
	ctx, f := comPrazo(ctx, 30*time.Second)
	defer f()
	var o Oferta
	if err := c.pedir(ctx, "GET", "/v1/agentes/atualizacao?versao="+url.QueryEscape(atual), nil, &o); err != nil || o.Manifesto == "" {
		return nil, err
	}
	return &o, nil
}

func (c *Cliente) BaixarVersao(ctx context.Context, canal, arquivo string, para io.Writer, maximo int64) error {
	ctx, f := comPrazo(ctx, 15*time.Minute)
	defer f()
	caminho := "/v1/agentes/atualizacao/" + url.PathEscape(canal) + "/" + url.PathEscape(arquivo)
	req, err := http.NewRequestWithContext(ctx, "GET", c.base.String()+caminho, nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", c.autorizacao("GET", caminho, nil))
	r, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer r.Body.Close()
	if r.StatusCode != 200 {
		return ler(r, nil)
	}
	_, err = io.Copy(para, io.LimitReader(r.Body, maximo+1))
	return err
}

// PedidoVinculo e Vinculo: a única chamada sem credencial.
type PedidoVinculo struct {
	Codigo          string `json:"codigo"`
	ChavePublica    string `json:"chave_publica"`
	Prova           string `json:"prova"`
	NomeDispositivo string `json:"nome_dispositivo"`
	Sistema         string `json:"sistema"`
	Arquitetura     string `json:"arquitetura"`
	VersaoAgente    string `json:"versao_agente"`
}

type Vinculo struct {
	DispositivoID string `json:"dispositivo_id"`
	EscritorioID  string `json:"escritorio_id"`
	Nome          string `json:"nome"`
	// Selo, hosts de arquivo e canal ficam gravados na máquina e não mudam depois.
	Selo             string   `json:"selo"`
	HostsDeArquivo   []string `json:"hosts_de_arquivo"`
	CanalAtualizacao string   `json:"canal_atualizacao"`
}

func Vincular(ctx context.Context, servidor, proxy string, p PedidoVinculo) (Vinculo, error) {
	var v Vinculo
	base, err := Endereco(servidor)
	if err != nil {
		return v, err
	}
	b, err := json.Marshal(p)
	if err != nil {
		return v, err
	}
	ctx, f := comPrazo(ctx, 30*time.Second)
	defer f()
	req, err := http.NewRequestWithContext(ctx, "POST", base.String()+"/v1/agentes/vinculo", bytes.NewReader(b))
	if err != nil {
		return v, err
	}
	req.Header.Set("Content-Type", "application/json")
	r, err := novoHTTP(proxy).Do(req)
	if err != nil {
		return v, err
	}
	defer r.Body.Close()
	err = ler(r, &v)
	return v, err
}
