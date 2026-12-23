package agente

import (
	"context"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/aphesist/heild/agente/interno/config"
	"github.com/aphesist/heild/agente/interno/identidade"
	"github.com/aphesist/heild/agente/interno/raizes"
)

// Vinculado mas sem a lista de pastas declarada na máquina, o agente não fala com o servidor.
func TestNaoSobeSemPastasPermitidas(t *testing.T) {
	var chamadas atomic.Int32
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		chamadas.Add(1)
		http.Error(w, "não", http.StatusServiceUnavailable)
	}))
	defer api.Close()
	trocada := t.TempDir()
	declarada, err := raizes.Declarar(trocada, "")
	if err != nil {
		t.Fatal(err)
	}
	declarada.Identidade = "outro-disco:1"
	for nome, lista := range map[string][]raizes.Permitida{
		"sem lista":      nil,
		"lista antiga":   {{Caminho: trocada}},
		"pasta relativa": {{Caminho: "x", Identidade: "y"}},
	} {
		dados := t.TempDir()
		chave, err := identidade.Nova()
		if err != nil {
			t.Fatal(err)
		}
		if err := chave.Salvar(dados); err != nil {
			t.Fatal(err)
		}
		if err := config.Gravar(dados, config.Config{Servidor: api.URL, DispositivoID: "d1", Nome: "teste", PastasPermitidas: lista}); err != nil {
			t.Fatal(err)
		}
		ctx, cancelar := context.WithTimeout(context.Background(), time.Second)
		if err := Rodar(ctx, Opcoes{Dados: dados, Log: slog.New(slog.DiscardHandler)}); err != nil {
			t.Fatal(nome, err)
		}
		cancelar()
	}
	// Pasta trocada por outra no mesmo lugar: o agente sobe, mas não a abre.
	pol := raizes.Politica{Permitidas: []raizes.Permitida{declarada}}
	if r, err := raizes.Abrir("r1", trocada, pol); err == nil {
		r.Fechar()
		t.Fatal("abriu uma pasta que não é a declarada")
	}
	if n := chamadas.Load(); n != 0 {
		t.Fatalf("o agente chamou o servidor %d vezes", n)
	}
}
