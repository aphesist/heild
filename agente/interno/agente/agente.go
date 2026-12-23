// Package agente junta tudo: canal, varredura, envio, comandos e saúde.
package agente

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"log/slog"
	mrand "math/rand/v2"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"

	"github.com/aphesist/heild/agente/interno/cliente"
	"github.com/aphesist/heild/agente/interno/config"
	"github.com/aphesist/heild/agente/interno/identidade"
	"github.com/aphesist/heild/agente/interno/indice"
	"github.com/aphesist/heild/agente/interno/limites"
	"github.com/aphesist/heild/agente/interno/protocolo"
	"github.com/aphesist/heild/agente/interno/raizes"
	"github.com/aphesist/heild/agente/interno/sistema"
)

// doServidor é a última configuração recebida: vale também enquanto o servidor não responde.
type doServidor struct {
	Raizes           []protocolo.Raiz `json:"raizes"`
	RaizesVersao     int              `json:"raizes_versao"`
	CanalAtualizacao string           `json:"canal_atualizacao"`
}

// Opcoes de Rodar.
type Opcoes struct {
	Dados string
	Log   *slog.Logger
	// Conectado é chamado quando o servidor responde pela primeira vez (o supervisor espera isso
	// depois de uma atualização).
	Conectado func()
	// Atualizado: uma versão nova foi baixada e conferida; o processo deve sair para trocar.
	Atualizado func()
	// Batida é chamado enquanto o agente anda; o supervisor encerra quem para de chamar.
	Batida func()
}

type agente struct {
	op       Opcoes
	log      *slog.Logger
	cfg      config.Config
	cliente  *cliente.Cliente
	indice   *indice.Indice
	varredor *indice.Varredor
	politica raizes.Politica
	envio    *limites.Banda

	mu        sync.Mutex
	servidor  doServidor
	abertas   map[string]*raizes.Raiz
	problemas map[string]string
	erros     []string
	ultima    time.Time
	duracao   time.Duration
	// A varredura em curso é cancelada quando as pastas mudam.
	cancelarVarredura context.CancelFunc

	pedirVarredura chan struct{}
	pista          chan struct{}
	temEnvio       chan struct{}
	pedirSaude     chan struct{}
	pastasMudaram  chan struct{}
	comandos       chan protocolo.Mensagem
	vistos         map[string]*atendido
	conectou       sync.Once
	revogar        context.CancelCauseFunc
}

func sinalizar(c chan struct{}) {
	select {
	case c <- struct{}{}:
	default:
	}
}

func novoID() string {
	b := make([]byte, 12)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

// esperar com variação, para muitos agentes não voltarem todos juntos.
func esperar(ctx context.Context, d time.Duration) bool {
	t := time.NewTimer(d + mrand.N(d/4+time.Millisecond))
	defer t.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-t.C:
		return true
	}
}

var errVinculoMudou = errors.New("o vínculo mudou")

const batidaCada = 20 * time.Second

func (o Opcoes) bater() {
	if o.Batida != nil {
		o.Batida()
	}
}

// marcaDe: qualquer mudança na configuração (novo vínculo, outras pastas) recomeça o agente.
func marcaDe(c config.Config) string {
	b, _ := json.Marshal(c)
	return string(b)
}

// Rodar trabalha até o contexto acabar. Sem vínculo, espera o vínculo; revogado, fica parado;
// vinculado de novo, recomeça sozinho.
func Rodar(ctx context.Context, op Opcoes) error {
	for {
		err := umVinculo(ctx, op)
		if !errors.Is(err, errVinculoMudou) || ctx.Err() != nil {
			return err
		}
		op.Log.Info("novo vínculo: recomeçando")
	}
}

func esperarOutraConfiguracao(ctx context.Context, op Opcoes, marca string) bool {
	for {
		select {
		case <-ctx.Done():
			return false
		case <-time.After(3 * time.Second):
		}
		op.bater()
		if c, err := config.Ler(op.Dados); err == nil && marcaDe(c) != marca {
			return true
		}
	}
}

func umVinculo(ctx context.Context, op Opcoes) error {
	var cfg config.Config
	for avisou := false; ; {
		op.bater()
		c, err := config.Ler(op.Dados)
		if err == nil {
			if errP := sistema.ConfigProtegida(config.Arquivo(op.Dados)); errP != nil {
				err = errP
			}
		}
		if err == nil && len(c.Declaradas()) > 0 {
			cfg = c
			break
		}
		if err != nil && !errors.Is(err, config.ErrSemVinculo) {
			return err
		}
		// Espera em vez de sair: sair faria o serviço reiniciar sem parar.
		if !avisou {
			if err != nil {
				op.Log.Info("aguardando o vínculo (agente-heild vincular)")
			} else {
				op.Log.Error("o agente não sobe sem as pastas permitidas: declare-as com `agente-heild pastas --pasta-permitida PASTA`")
			}
			avisou = true
		}
		if !esperar(ctx, 3*time.Second) {
			return nil
		}
	}
	chave, err := identidade.Ler(op.Dados)
	if err != nil {
		return err
	}
	cli, err := cliente.Novo(cfg, chave)
	if err != nil {
		return err
	}
	ix, err := indice.Abrir(op.Dados, cfg.DispositivoID)
	if err != nil {
		return err
	}
	defer ix.Fechar()
	sistema.BaixaPrioridade()

	assentar := 2 * time.Minute
	if s := cfg.AssentarSegundos; s != 0 {
		assentar = max(0, time.Duration(s*float64(time.Second)))
	}
	disco, envio := cfg.DiscoMiBs, cfg.EnvioMiBs
	if disco == 0 {
		disco = config.DiscoPadraoMiBs
	}
	if envio == 0 {
		envio = config.EnvioPadraoMiBs
	}
	a := &agente{
		op: op, log: op.Log, cfg: cfg, cliente: cli, indice: ix,
		politica:       raizes.Politica{PastaDeDados: op.Dados, Permitidas: cfg.Declaradas()},
		envio:          limites.NovaBanda(envio),
		abertas:        map[string]*raizes.Raiz{},
		problemas:      map[string]string{},
		vistos:         map[string]*atendido{},
		pedirVarredura: make(chan struct{}, 1),
		pista:          make(chan struct{}, 1),
		temEnvio:       make(chan struct{}, 1),
		pedirSaude:     make(chan struct{}, 1),
		pastasMudaram:  make(chan struct{}, 1),
		comandos:       make(chan protocolo.Mensagem, 200),
	}
	a.varredor = &indice.Varredor{Indice: ix, Disco: limites.NovaBanda(disco), NovoID: novoID, AoEnfileirar: func() { sinalizar(a.temEnvio) },
		Assentar: assentar, MaximoHash: indice.MaximoHashPadrao, PrazoArquivo: indice.PrazoArquivoPadrao, PrazoHash: indice.PrazoHashPadrao}
	defer a.fecharRaizes()
	a.carregarDoServidor()

	trabalho, revogar := context.WithCancelCause(ctx)
	defer revogar(nil)
	a.revogar = revogar

	var wg sync.WaitGroup
	wg.Go(func() {
		if esperarOutraConfiguracao(trabalho, op, marcaDe(cfg)) {
			revogar(errVinculoMudou)
		}
	})
	// O batimento passa pela trava e pelo índice: agente travado para de bater, e o supervisor age.
	wg.Go(func() {
		for {
			a.mu.Lock()
			a.mu.Unlock() //nolint:staticcheck // só confere que a trava anda
			if _, _, _, err := a.indice.Totais(); err == nil {
				op.bater()
			}
			select {
			case <-trabalho.Done():
				return
			case <-time.After(batidaCada):
			}
		}
	})
	for _, f := range []func(context.Context){a.ligarCanal, a.varrer, a.enviar, a.saude, a.observar, a.atualizar} {
		wg.Go(func() { f(trabalho) })
	}
	for range 3 {
		wg.Go(func() { a.atender(trabalho) })
	}
	wg.Wait()

	if errors.Is(context.Cause(trabalho), errVinculoMudou) {
		return errVinculoMudou
	}
	if errors.Is(context.Cause(trabalho), cliente.ErrRevogado) && ctx.Err() == nil {
		// Parado, mas vivo (sair faria o serviço reiniciar sem parar), até vincularem de novo.
		op.Log.Error("dispositivo revogado pelo escritório: o agente não lê nem envia mais nada")
		if esperarOutraConfiguracao(ctx, op, marcaDe(cfg)) {
			return errVinculoMudou
		}
	}
	return nil
}

// falhou trata o erro de uma chamada: revogação para tudo; o resto vai para a saúde e o log.
func (a *agente) falhou(ctx context.Context, o string, err error) {
	if errors.Is(err, cliente.ErrRevogado) {
		a.revogar(cliente.ErrRevogado)
		return
	}
	if ctx.Err() != nil {
		return
	}
	a.log.Warn(o, "erro", semNome(err))
	a.anotarErro(o + ": " + semNome(err))
}

func (a *agente) anotarErro(m string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if len(m) > 300 {
		m = m[:300]
	}
	a.erros = append(a.erros, m)
	if len(a.erros) > 20 {
		a.erros = a.erros[len(a.erros)-20:]
	}
}

func (a *agente) respondeu() {
	a.conectou.Do(func() {
		a.log.Info("conectado ao servidor")
		if a.op.Conectado != nil {
			a.op.Conectado()
		}
	})
}

/* ---------- Configuração que vem do servidor ---------- */

func (a *agente) arquivoServidor() string {
	return filepath.Join(a.op.Dados, "servidor-"+a.cfg.DispositivoID+".json")
}

func (a *agente) carregarDoServidor() {
	var s doServidor
	b, err := os.ReadFile(a.arquivoServidor())
	if err != nil || json.Unmarshal(b, &s) != nil {
		a.servidor.RaizesVersao = -1
		return
	}
	a.aplicar(s)
}

func (a *agente) versaoDasRaizes() int {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.servidor.RaizesVersao
}

// aplicar abre as pastas novas, fecha as que saíram e esquece o índice delas.
func (a *agente) aplicar(s doServidor) {
	a.mu.Lock()
	if a.cancelarVarredura != nil {
		a.cancelarVarredura()
	}
	antigas := a.abertas
	a.abertas, a.problemas = map[string]*raizes.Raiz{}, map[string]string{}
	manter := map[string]bool{}
	for _, r := range s.Raizes {
		manter[r.ID] = true
		aberta, err := raizes.Abrir(r.ID, r.Caminho, a.politica)
		if err != nil {
			a.problemas[r.ID] = err.Error()
			a.log.Warn("pasta não aberta", "caminho", r.Caminho, "erro", semNome(err))
			continue
		}
		a.abertas[r.ID] = aberta
	}
	a.servidor = s
	a.mu.Unlock()
	if len(s.Raizes) == 0 {
		a.log.Warn("vinculado, sem pastas repassadas: nada é lido até o escritório configurar as pastas na Heild")
	}
	for _, r := range antigas {
		_ = r.Fechar()
	}
	if err := a.indice.Esquecer(manter); err != nil {
		a.log.Error("índice local", "erro", err.Error())
	}
	b, _ := json.Marshal(s)
	if err := config.GravarAtomico(a.arquivoServidor(), b, 0o600); err != nil {
		a.log.Error("gravar servidor.json", "erro", err.Error())
	}
	sinalizar(a.pedirVarredura)
	sinalizar(a.pastasMudaram)
}

func (a *agente) fecharRaizes() {
	a.mu.Lock()
	defer a.mu.Unlock()
	for _, r := range a.abertas {
		_ = r.Fechar()
	}
	a.abertas = map[string]*raizes.Raiz{}
}

// raiz pelo id, com a configuração dela.
func (a *agente) raiz(id string) (*raizes.Raiz, protocolo.Raiz, bool) {
	a.mu.Lock()
	defer a.mu.Unlock()
	aberta, ok := a.abertas[id]
	if !ok {
		return nil, protocolo.Raiz{}, false
	}
	for _, r := range a.servidor.Raizes {
		if r.ID == id {
			return aberta, r, true
		}
	}
	return nil, protocolo.Raiz{}, false
}

func (a *agente) emOrdem() []*raizes.Raiz {
	a.mu.Lock()
	defer a.mu.Unlock()
	r := make([]*raizes.Raiz, 0, len(a.abertas))
	for _, x := range a.abertas {
		r = append(r, x)
	}
	sort.Slice(r, func(i, j int) bool { return r[i].ID < r[j].ID })
	return r
}

// reabrirPastas tenta de novo as que não abriram (compartilhamento que demorou a montar) e
// reabre as que mudaram de lugar no disco.
func (a *agente) reabrirPastas() {
	a.mu.Lock()
	defer a.mu.Unlock()
	mudou := false
	for _, r := range a.servidor.Raizes {
		if aberta, ok := a.abertas[r.ID]; ok {
			if aberta.Atual() {
				continue
			}
			_ = aberta.Fechar()
			delete(a.abertas, r.ID)
		}
		aberta, err := raizes.Abrir(r.ID, r.Caminho, a.politica)
		if err != nil {
			a.problemas[r.ID] = err.Error()
			continue
		}
		a.abertas[r.ID] = aberta
		delete(a.problemas, r.ID)
		mudou = true
	}
	if mudou {
		sinalizar(a.pastasMudaram)
	}
}

/* ---------- Canal ---------- */

func (a *agente) receber(m protocolo.Mensagem) {
	switch m.Tipo {
	case "revogado":
		a.revogar(cliente.ErrRevogado)
	case "configuracao":
		if m.RaizesVersao != a.versaoDasRaizes() {
			a.log.Info("pastas autorizadas atualizadas", "quantas", len(m.Raizes))
			a.aplicar(doServidor{m.Raizes, m.RaizesVersao, m.CanalAtualizacao})
		}
	case "comando":
		a.mu.Lock()
		antes := a.vistos[m.ID]
		if antes == nil {
			a.vistos[m.ID] = &atendido{quando: time.Now()}
		}
		for id, v := range a.vistos {
			if time.Since(v.quando) > 10*time.Minute {
				delete(a.vistos, id)
			}
		}
		var pronto *protocolo.Resultado
		if antes != nil {
			pronto = antes.resultado
		}
		a.mu.Unlock()
		if antes != nil {
			// Entregue de novo depois de uma queda: se já foi feito, só a resposta se perdeu.
			if pronto != nil {
				go a.responder(context.Background(), m.ID, *pronto)
			}
			return
		}
		select {
		case a.comandos <- m:
		default:
			// Fila cheia: esquece, e o servidor entrega de novo na próxima conexão.
			a.mu.Lock()
			delete(a.vistos, m.ID)
			a.mu.Unlock()
		}
	}
}

// ligarCanal mantém o WebSocket; se ele não abre (proxy), usa a espera longa e tenta o
// WebSocket de novo de tempos em tempos.
func (a *agente) ligarCanal(ctx context.Context) {
	espera := time.Second
	falhasDeCanal := 0
	for ctx.Err() == nil {
		if falhasDeCanal >= 2 {
			a.esperaLonga(ctx, 10*time.Minute)
			falhasDeCanal = 1
			continue
		}
		inicio := time.Now()
		err := a.cliente.Canal(ctx, func() {
			falhasDeCanal = 0
			a.respondeu()
			sinalizar(a.temEnvio)
			sinalizar(a.pedirSaude)
		}, a.receber)
		var naoAbriu *cliente.ErroCanal
		if errors.As(err, &naoAbriu) {
			falhasDeCanal++
		}
		if time.Since(inicio) > time.Minute {
			espera = time.Second
		}
		if err == nil {
			// Canal vencido: volta já, com um pedido novo.
			espera = time.Second
			continue
		}
		a.falhou(ctx, "canal", err)
		if !esperar(ctx, espera) {
			return
		}
		espera = min(2*espera, time.Minute)
	}
}

func (a *agente) esperaLonga(ctx context.Context, por time.Duration) {
	a.log.Info("usando a espera longa (o WebSocket não passou)")
	fim := time.Now().Add(por)
	retomar := true
	espera := time.Second
	for ctx.Err() == nil && time.Now().Before(fim) {
		mensagens, err := a.cliente.Comandos(ctx, a.versaoDasRaizes(), retomar)
		if err != nil {
			a.falhou(ctx, "espera longa", err)
			retomar = true
			if !esperar(ctx, espera) {
				return
			}
			espera = min(2*espera, time.Minute)
			continue
		}
		retomar, espera = false, time.Second
		a.respondeu()
		for _, m := range mensagens {
			a.receber(m)
		}
	}
}

/* ---------- Varredura e envio ---------- */

func (a *agente) intervalo() time.Duration {
	if a.cfg.VarreduraMinutos > 0 {
		return time.Duration(a.cfg.VarreduraMinutos * float64(time.Minute))
	}
	return 15 * time.Minute
}

func (a *agente) varrer(ctx context.Context) {
	relogio := time.NewTicker(a.intervalo())
	defer relogio.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-a.pedirVarredura:
		case <-relogio.C:
		case <-a.pista:
			// Aviso do sistema de arquivos: espera assentar e não varre em cima da anterior.
			a.mu.Lock()
			descanso := max(5*time.Second, 10*a.duracao, time.Until(a.ultima.Add(30*time.Second)))
			a.mu.Unlock()
			select {
			case <-ctx.Done():
				return
			case <-a.pedirVarredura:
			case <-time.After(min(descanso, a.intervalo())):
			}
		}
		a.umaVarredura(ctx)
		select {
		case <-a.pista:
		default:
		}
	}
}

func (a *agente) umaVarredura(ctx context.Context) {
	ctx, cancelar := context.WithCancel(ctx)
	defer cancelar()
	a.mu.Lock()
	a.cancelarVarredura = cancelar
	a.mu.Unlock()
	inicio := time.Now()
	a.reabrirPastas()
	for _, r := range a.emOrdem() {
		res, err := a.varredor.Varrer(ctx, r)
		if ctx.Err() != nil {
			return
		}
		a.mu.Lock()
		switch {
		case err != nil:
			a.problemas[r.ID] = "não foi possível ler a pasta: " + err.Error()
		case len(res.PastasSemAcesso) > 0:
			a.problemas[r.ID] = "sem acesso a: " + res.PastasSemAcesso[0]
		default:
			delete(a.problemas, r.ID)
		}
		a.mu.Unlock()
		// O que ficou para depois por estar fresco é lido quando assentar.
		if res.Adiados > 0 && a.varredor.Assentar > 0 {
			time.AfterFunc(a.varredor.Assentar+time.Second, func() { sinalizar(a.pista) })
		}
		if err != nil {
			a.log.Warn("varredura", "raiz", r.Caminho, "erro", semNome(err))
			continue
		}
		a.log.Info("varredura", "raiz", r.Caminho, "vistos", res.Vistos, "enviados", res.Enviados, "movidos", res.Movidos,
			"removidos", res.Removidos, "adiados", res.Adiados, "ms", time.Since(inicio).Milliseconds())
	}
	a.mu.Lock()
	a.ultima, a.duracao = time.Now(), time.Since(inicio)
	a.mu.Unlock()
	sinalizar(a.pedirSaude)
}

func (a *agente) enviar(ctx context.Context) {
	espera := time.Second
	for ctx.Err() == nil {
		lote, fim, err := a.indice.Lote()
		if err != nil {
			a.falhou(ctx, "ler a fila", err)
		}
		if fim == nil {
			select {
			case <-ctx.Done():
				return
			case <-a.temEnvio:
			case <-time.After(30 * time.Second):
			}
			continue
		}
		err = a.mandar(ctx, lote)
		if err != nil {
			a.falhou(ctx, "enviar o índice", err)
			if !esperar(ctx, espera) {
				return
			}
			espera = min(2*espera, time.Minute)
			continue
		}
		espera = time.Second
		a.respondeu()
		if err := a.indice.Confirmar(fim); err != nil {
			a.falhou(ctx, "confirmar o envio", err)
		}
	}
}

// mandar o lote; se o servidor recusar a entrada, separa o item ruim para a fila não travar.
func (a *agente) mandar(ctx context.Context, lote protocolo.Lote) error {
	err := a.cliente.Indice(ctx, lote)
	var es *cliente.ErroServidor
	if !errors.As(err, &es) || es.Status != 400 {
		return err
	}
	final := lote.Varredura != nil && lote.Varredura.Final
	if len(lote.Itens) <= 1 {
		a.anotarErro("um arquivo não foi aceito no índice: " + es.Mensagem)
		a.log.Error("item recusado pelo servidor", "erro", es.Mensagem)
		if len(lote.Itens) == 1 && final {
			// O fim da varredura ainda precisa chegar; se também for recusado, desiste dele.
			lote.Itens = []protocolo.Item{}
			return a.mandar(ctx, lote)
		}
		return nil
	}
	meio := len(lote.Itens) / 2
	primeiro, segundo := lote, lote
	primeiro.Itens, segundo.Itens = lote.Itens[:meio], lote.Itens[meio:]
	if primeiro.Varredura != nil {
		primeiro.Varredura = &protocolo.Varredura{ID: lote.Varredura.ID}
	}
	if err := a.mandar(ctx, primeiro); err != nil {
		return err
	}
	return a.mandar(ctx, segundo)
}
