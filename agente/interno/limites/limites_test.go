package limites

import (
	"bytes"
	"context"
	"io"
	"testing"
	"time"
)

func TestBanda(t *testing.T) {
	b := NovaBanda(4) // 4 MiB/s, rajada de 1 MiB
	inicio := time.Now()
	n, err := io.Copy(io.Discard, b.Ler(context.Background(), bytes.NewReader(make([]byte, 3<<20))))
	if err != nil || n != 3<<20 {
		t.Fatal(n, err)
	}
	// Só o piso: máquina carregada demora mais, e isso não é defeito.
	if d := time.Since(inicio); d < 350*time.Millisecond {
		t.Fatalf("3 MiB a 4 MiB/s levaram %s", d)
	}
	ctx, cancelar := context.WithCancel(context.Background())
	cancelar()
	if _, err := io.Copy(io.Discard, b.Ler(ctx, bytes.NewReader(make([]byte, 8<<20)))); err == nil {
		t.Fatal("cancelado devia parar")
	}
}
