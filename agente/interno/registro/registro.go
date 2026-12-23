// Package registro é o log local: um arquivo por dia, sete dias, sem conteúdo de arquivo.
package registro

import (
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"sync"
	"time"
)

const dias = 7

type diario struct {
	mu    sync.Mutex
	pasta string
	dia   string
	f     *os.File
}

func (d *diario) Write(b []byte) (int, error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	if hoje := time.Now().Format("2006-01-02"); hoje != d.dia || d.f == nil {
		f, err := os.OpenFile(filepath.Join(d.pasta, "agente-"+hoje+".log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o640)
		if err != nil {
			return 0, err
		}
		if d.f != nil {
			d.f.Close()
		}
		d.f, d.dia = f, hoje
		limpar(d.pasta)
	}
	return d.f.Write(b)
}

func limpar(pasta string) {
	nomes, _ := filepath.Glob(filepath.Join(pasta, "agente-*.log"))
	sort.Strings(nomes)
	for len(nomes) > dias {
		_ = os.Remove(nomes[0])
		nomes = nomes[1:]
	}
}

// Novo grava em <dados>/logs e também na saída de erro (o journal do Linux pega dali).
func Novo(dados string) *slog.Logger {
	var w io.Writer = os.Stderr
	pasta := filepath.Join(dados, "logs")
	if err := os.MkdirAll(pasta, 0o750); err == nil {
		w = io.MultiWriter(&diario{pasta: pasta}, os.Stderr)
	}
	return slog.New(slog.NewJSONHandler(w, nil))
}
