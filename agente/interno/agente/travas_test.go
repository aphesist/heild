package agente

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/aphesist/heild/agente/interno/config"
	"github.com/aphesist/heild/agente/interno/identidade"
	"github.com/aphesist/heild/agente/interno/indice"
	"github.com/aphesist/heild/agente/interno/protocolo"
	"github.com/aphesist/heild/agente/interno/raizes"
)

// Um servidor de arquivos desligado não segura a trava do batimento nem a abertura para sempre.
func TestPastaQueNaoRespondeNaoTrava(t *testing.T) {
	ix, err := indice.Abrir(t.TempDir(), "d1")
	if err != nil {
		t.Fatal(err)
	}
	defer ix.Fechar()
	soltar := make(chan struct{})
	defer close(soltar)
	dentro := make(chan struct{}, 10)
	a := &agente{
		op: Opcoes{Dados: t.TempDir()}, cfg: config.Config{DispositivoID: "d1"}, log: slog.New(slog.DiscardHandler), indice: ix,
		abertas: map[string]*raizes.Raiz{}, problemas: map[string]string{}, prazoParaAbrir: 300 * time.Millisecond,
		abrir: func(string, string, raizes.Politica) (*raizes.Raiz, error) {
			dentro <- struct{}{}
			<-soltar
			return nil, errors.New("voltou tarde")
		},
	}
	fim := make(chan struct{})
	go func() {
		a.aplicar(doServidor{Raizes: []protocolo.Raiz{{ID: "r1", Caminho: "/nas"}}, RaizesVersao: 1})
		close(fim)
	}()
	<-dentro
	livre := make(chan struct{})
	go func() {
		a.montarSaude()
		close(livre)
	}()
	select {
	case <-livre:
	case <-fim:
		t.Fatal("a trava só soltou depois da abertura")
	}
	select {
	case <-fim:
	case <-time.After(30 * time.Second):
		t.Fatal("esperou a pasta para sempre")
	}
	if s := a.montarSaude(); len(s.Pastas) != 1 || s.Pastas[0].OK {
		t.Fatal(s.Pastas)
	}
	// Enquanto a primeira chamada não volta, não se faz outra para a mesma pasta.
	a.reabrirPastas()
	if len(dentro) != 0 {
		t.Fatal("abriu de novo por cima da chamada presa")
	}
}

// Um config.json que a conta do serviço poderia ter escrito não é usado.
func TestConfigSoltoNaoEUsado(t *testing.T) {
	solto := errors.New("config solto")
	antes := configProtegida
	configProtegida = func(string) error { return solto }
	defer func() { configProtegida = antes }()
	dados := t.TempDir()
	declarada, err := raizes.Declarar(t.TempDir(), dados)
	if err != nil {
		t.Fatal(err)
	}
	if err := config.Gravar(dados, config.Config{Servidor: "http://127.0.0.1:9", DispositivoID: "d1", PastasPermitidas: []raizes.Permitida{declarada}}); err != nil {
		t.Fatal(err)
	}
	ctx, fim := context.WithTimeout(context.Background(), 5*time.Second)
	defer fim()
	if err := Rodar(ctx, Opcoes{Dados: dados, Log: slog.New(slog.DiscardHandler)}); !errors.Is(err, solto) {
		t.Fatal("subiu com o config.json solto:", err)
	}
}

func pastasDesligadas(t *testing.T, quantas int) (raizesDoServidor []protocolo.Raiz) {
	for i := range quantas {
		raizesDoServidor = append(raizesDoServidor, protocolo.Raiz{ID: fmt.Sprintf("r%d", i), Caminho: "/nas"})
	}
	return
}

// Sete pastas num servidor desligado custam um prazo, não sete: são pedidas todas juntas.
func TestPastasDesligadasEsperamJuntas(t *testing.T) {
	ix, err := indice.Abrir(t.TempDir(), "d1")
	if err != nil {
		t.Fatal(err)
	}
	defer ix.Fechar()
	soltar := make(chan struct{})
	defer close(soltar)
	// Cada abertura só responde quando as sete tiverem sido pedidas.
	var faltam sync.WaitGroup
	faltam.Add(7)
	todas := make(chan struct{})
	go func() {
		faltam.Wait()
		close(todas)
	}()
	a := &agente{
		op: Opcoes{Dados: t.TempDir()}, cfg: config.Config{DispositivoID: "d1"}, log: slog.New(slog.DiscardHandler), indice: ix,
		abertas: map[string]*raizes.Raiz{}, problemas: map[string]string{}, prazoParaAbrir: 30 * time.Second,
		abrir: func(string, string, raizes.Politica) (*raizes.Raiz, error) {
			faltam.Done()
			select {
			case <-todas:
				return nil, errors.New("abriram juntas")
			case <-soltar:
				return nil, errors.New("voltou tarde")
			}
		},
	}
	a.aplicar(doServidor{Raizes: pastasDesligadas(t, 7), RaizesVersao: 1})
	if len(a.problemas) != 7 {
		t.Fatal(a.problemas)
	}
	for id, motivo := range a.problemas {
		if motivo != "abriram juntas" {
			t.Fatal("abriu uma depois da outra:", id, motivo)
		}
	}
}

// No arranque o batimento já anda enquanto as pastas não respondem.
func TestBatimentoAntesDasPastas(t *testing.T) {
	antesAbrir, antesPrazo, antesProtegida, antesVigiar := abrirRaiz, prazoParaAbrirPadrao, configProtegida, vigiarCada
	soltar := make(chan struct{})
	liberar := sync.OnceFunc(func() { close(soltar) })
	defer func() {
		liberar()
		abrirRaiz, prazoParaAbrirPadrao, configProtegida, vigiarCada = antesAbrir, antesPrazo, antesProtegida, antesVigiar
	}()
	configProtegida = func(string) error { return nil }
	// Longo: se o batimento só começasse depois das pastas, a espera abaixo não o veria.
	prazoParaAbrirPadrao, vigiarCada = time.Minute, time.Hour
	var batidas atomic.Int32
	naAbertura := make(chan int32, 10)
	abrirRaiz = func(string, string, raizes.Politica) (*raizes.Raiz, error) {
		for i := 0; i < 2000 && batidas.Load() < 2; i++ {
			time.Sleep(5 * time.Millisecond)
		}
		naAbertura <- batidas.Load()
		<-soltar
		return nil, errors.New("voltou tarde")
	}
	dados := t.TempDir()
	declarada, err := raizes.Declarar(t.TempDir(), dados)
	if err != nil {
		t.Fatal(err)
	}
	if err := config.Gravar(dados, config.Config{Servidor: "http://127.0.0.1:9", DispositivoID: "d1", PastasPermitidas: []raizes.Permitida{declarada}}); err != nil {
		t.Fatal(err)
	}
	chave, err := identidade.Nova()
	if err != nil {
		t.Fatal(err)
	}
	if err := chave.Salvar(dados); err != nil {
		t.Fatal(err)
	}
	b, _ := json.Marshal(doServidor{Raizes: pastasDesligadas(t, 1), RaizesVersao: 1})
	if err := os.WriteFile(filepath.Join(dados, "servidor-d1.json"), b, 0o600); err != nil {
		t.Fatal(err)
	}
	ctx, fim := context.WithCancel(context.Background())
	acabou := make(chan error, 1)
	go func() {
		acabou <- Rodar(ctx, Opcoes{Dados: dados, Log: slog.New(slog.DiscardHandler), Batida: func() { batidas.Add(1) }})
	}()
	select {
	// Uma batida é a da espera pelo vínculo; a segunda já é a do batimento.
	case n := <-naAbertura:
		if n < 2 {
			t.Error("só bateu depois de abrir as pastas:", n)
		}
	case <-time.After(30 * time.Second):
		t.Error("não chegou a abrir a pasta")
	}
	fim()
	liberar()
	select {
	case err := <-acabou:
		if err != nil {
			t.Error(err)
		}
	case <-time.After(20 * time.Second):
		t.Fatal("não parou")
	}
}
