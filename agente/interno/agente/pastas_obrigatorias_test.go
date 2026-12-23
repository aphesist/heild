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
)

// Vinculado mas sem a lista de pastas declarada na máquina, o agente não fala com o servidor.
func TestNaoSobeSemPastasPermitidas(t *testing.T) {
	var chamadas atomic.Int32
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		chamadas.Add(1)
		http.Error(w, "não", http.StatusServiceUnavailable)
	}))
	defer api.Close()
	dados := t.TempDir()
	chave, err := identidade.Nova()
	if err != nil {
		t.Fatal(err)
	}
	if err := chave.Salvar(dados); err != nil {
		t.Fatal(err)
	}
	if err := config.Gravar(dados, config.Config{Servidor: api.URL, DispositivoID: "d1", Nome: "teste"}); err != nil {
		t.Fatal(err)
	}
	ctx, cancelar := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancelar()
	if err := Rodar(ctx, Opcoes{Dados: dados, Log: slog.New(slog.DiscardHandler)}); err != nil {
		t.Fatal(err)
	}
	if n := chamadas.Load(); n != 0 {
		t.Fatalf("o agente chamou o servidor %d vezes", n)
	}
}
