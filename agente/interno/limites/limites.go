// Package limites é o teto de banda (disco e rede): o agente não pode atrapalhar o escritório.
package limites

import (
	"context"
	"io"
	"sync"
	"time"
)

// Banda é um balde de fichas em bytes por segundo, dividido por quem usar.
type Banda struct {
	mu     sync.Mutex
	porSeg float64
	saldo  float64
	ultimo time.Time
	rajada float64
}

// NovaBanda com o limite em MiB/s; zero ou negativo desliga o limite.
func NovaBanda(mibPorSegundo float64) *Banda {
	p := mibPorSegundo * (1 << 20)
	return &Banda{porSeg: p, saldo: p / 4, rajada: p / 4, ultimo: time.Now()}
}

// Gastar espera o necessário para n bytes caberem no limite.
func (b *Banda) Gastar(ctx context.Context, n int) error {
	if b == nil || b.porSeg <= 0 {
		return ctx.Err()
	}
	b.mu.Lock()
	agora := time.Now()
	b.saldo = min(b.rajada, b.saldo+agora.Sub(b.ultimo).Seconds()*b.porSeg)
	b.ultimo = agora
	b.saldo -= float64(n)
	falta := -b.saldo
	b.mu.Unlock()
	if falta <= 0 {
		return ctx.Err()
	}
	t := time.NewTimer(time.Duration(falta / b.porSeg * float64(time.Second)))
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

type leitor struct {
	ctx   context.Context
	r     io.Reader
	banda *Banda
}

// Ler devolve um leitor que respeita o limite.
func (b *Banda) Ler(ctx context.Context, r io.Reader) io.Reader { return &leitor{ctx, r, b} }

func (l *leitor) Read(p []byte) (int, error) {
	if len(p) > 64<<10 {
		p = p[:64<<10]
	}
	n, err := l.r.Read(p)
	if n > 0 {
		if e := l.banda.Gastar(l.ctx, n); e != nil {
			return n, e
		}
	}
	return n, err
}
