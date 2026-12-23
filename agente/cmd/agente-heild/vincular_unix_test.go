//go:build !windows

package main

import (
	"bytes"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"syscall"
	"testing"
	"time"
)

// Ctrl+C durante o pedido não deixa o serviço parado, e a falha ao religar é avisada.
func TestInterromperOVinculoReligaOServico(t *testing.T) {
	servidor := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Sem consumir o corpo, o servidor não percebe que o cliente desistiu.
		if _, err := io.Copy(io.Discard, r.Body); err != nil {
			t.Error(err)
		}
		if err := syscall.Kill(os.Getpid(), syscall.SIGINT); err != nil {
			t.Error(err)
		}
		select {
		case <-r.Context().Done():
		case <-time.After(10 * time.Second):
			t.Error("o pedido não foi cancelado")
		}
	}))
	defer servidor.Close()
	t.Setenv("NO_PROXY", "127.0.0.1")
	antes := pausarServico
	defer func() { pausarServico = antes }()
	religou := 0
	pausarServico = func() (func() error, error) {
		return func() error {
			religou++
			return errors.New("o serviço não iniciou")
		}, nil
	}
	var saida bytes.Buffer
	err := executar([]string{"vincular", "--dados", t.TempDir(), "--servidor", servidor.URL, "--codigo", "AAAA-BBBB", "--pasta-permitida", t.TempDir()}, &saida)
	if err == nil || religou != 1 || !strings.Contains(saida.String(), "ficou parado") {
		t.Fatal(err, religou, saida.String())
	}
}
