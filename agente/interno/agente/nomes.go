package agente

import (
	"errors"
	"io/fs"
	"os"
	"runtime"
	"strings"

	"github.com/aphesist/heild/agente/interno/indice"
	"github.com/aphesist/heild/agente/interno/raizes"
)

// semNome tira do erro o caminho: nome de arquivo de cliente não vai para o registro da máquina.
func semNome(err error) string {
	var pe *fs.PathError
	if errors.As(err, &pe) {
		return pe.Op + ": " + pe.Err.Error()
	}
	var le *os.LinkError
	if errors.As(err, &le) {
		return le.Op + ": " + le.Err.Error()
	}
	return err.Error()
}

// sob: a chave está dentro da pasta (relativa, com `/`).
func sob(chave, pasta string) bool {
	p := pasta + "/"
	if len(chave) <= len(p) {
		return false
	}
	if runtime.GOOS == "windows" {
		return strings.EqualFold(chave[:len(p)], p)
	}
	return strings.HasPrefix(chave, p)
}

func sobAlguma(chave string, pastas []string) bool {
	for _, p := range pastas {
		if p != "" && sob(chave, p) {
			return true
		}
	}
	return false
}

// nomesDeGravacao confere cada trecho do que a Heild quer criar. O ponto e o espaço no fim de
// uma pasta (`Padaria S.A.`) saem, como o Windows faria; o resto é recusado.
func nomesDeGravacao(partes []string) ([]string, bool) {
	ultimo := len(partes) - 1
	limpas := make([]string, len(partes))
	for i, p := range partes {
		if i < ultimo {
			p = strings.TrimRight(p, ". ")
		}
		if !raizes.NomeGravavel(p, i == ultimo) || indice.Excluido(p) {
			return nil, false
		}
		limpas[i] = p
	}
	return limpas, true
}

func chaveDe(partes []string) string {
	s := make([]string, len(partes))
	for i, p := range partes {
		s[i] = raizes.Segmento(p)
	}
	return strings.Join(s, "/")
}
