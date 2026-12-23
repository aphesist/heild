package agente

import (
	"context"
	"io/fs"
	"path/filepath"
	"time"

	"github.com/fsnotify/fsnotify"

	"github.com/aphesist/heild/agente/interno/indice"
)

// maximoObservadas: o aviso do sistema é só pista; acima disso, a varredura periódica cobre.
const maximoObservadas = 4000

// observar pede ao sistema avisos de mudança nas pastas; qualquer aviso apenas antecipa a varredura.
func (a *agente) observar(ctx context.Context) {
	var w *fsnotify.Watcher
	defer func() {
		if w != nil {
			w.Close()
		}
	}()
	quantas := 0
	incluir := func(dir string) {
		_ = filepath.WalkDir(dir, func(p string, d fs.DirEntry, err error) error {
			if ctx.Err() != nil || quantas >= maximoObservadas {
				return fs.SkipAll
			}
			if err != nil || !d.IsDir() {
				return nil
			}
			if p != dir && indice.Excluido(d.Name()) {
				return fs.SkipDir
			}
			if w.Add(p) != nil {
				return fs.SkipAll
			}
			quantas++
			return nil
		})
	}
	var eventos chan fsnotify.Event
	var falhas chan error
	for {
		select {
		case <-ctx.Done():
			return
		case <-a.pastasMudaram:
			if w != nil {
				w.Close()
			}
			var err error
			if w, err = fsnotify.NewWatcher(); err != nil {
				a.log.Warn("sem avisos do sistema de arquivos", "erro", semNome(err))
				w, eventos, falhas = nil, nil, nil
				continue
			}
			eventos, falhas, quantas = w.Events, w.Errors, 0
			for _, r := range a.emOrdem() {
				incluir(r.Caminho)
			}
		case e, ok := <-eventos:
			if !ok {
				eventos = nil
				continue
			}
			if indice.Excluido(filepath.Base(e.Name)) {
				continue
			}
			sinalizar(a.pista)
			if e.Has(fsnotify.Create) {
				incluir(e.Name)
			}
			// Uma rajada de avisos vira uma pista só.
			time.Sleep(50 * time.Millisecond)
		case _, ok := <-falhas:
			if !ok {
				falhas = nil
				continue
			}
			sinalizar(a.pista)
		}
	}
}
