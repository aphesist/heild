package agente

import (
	"context"
	"errors"
	"log/slog"
	"testing"
	"time"

	"github.com/aphesist/heild/agente/interno/config"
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
	case <-time.After(5 * time.Second):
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
