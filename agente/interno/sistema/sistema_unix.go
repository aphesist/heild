//go:build !windows

// Package sistema junta o que muda de um sistema para o outro.
package sistema

import (
	"os"
	"syscall"
)

// IDArquivo identifica o arquivo no disco (dispositivo e inode): sobrevive a mover e renomear.
type IDArquivo struct{ Volume, Indice uint64 }

func IDDoAberto(f *os.File) IDArquivo {
	i, err := f.Stat()
	if err != nil {
		return IDArquivo{}
	}
	if s, ok := i.Sys().(*syscall.Stat_t); ok {
		return IDArquivo{uint64(s.Dev), uint64(s.Ino)}
	}
	return IDArquivo{}
}

// EspacoLivre em bytes no disco da pasta.
func EspacoLivre(pasta string) (uint64, error) {
	var s syscall.Statfs_t
	if err := syscall.Statfs(pasta, &s); err != nil {
		return 0, err
	}
	return uint64(s.Bavail) * uint64(s.Bsize), nil //nolint:unconvert
}

// BaixaPrioridade: o servidor do escritório tem mais o que fazer.
func BaixaPrioridade() { _ = syscall.Setpriority(syscall.PRIO_PROCESS, 0, 10) }
