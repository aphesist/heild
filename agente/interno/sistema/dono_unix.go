//go:build !windows

package sistema

import (
	"io/fs"
	"os"
	"path/filepath"
	"syscall"
)

// HerdarDono passa o que está na pasta para o dono dela: `vincular` roda como root e o serviço,
// como a conta própria, precisa ler a chave e a configuração.
func HerdarDono(pasta string) error {
	info, err := os.Stat(pasta)
	if err != nil {
		return err
	}
	s, ok := info.Sys().(*syscall.Stat_t)
	if !ok || os.Geteuid() != 0 {
		return nil
	}
	return filepath.WalkDir(pasta, func(p string, _ fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		return os.Lchown(p, int(s.Uid), int(s.Gid))
	})
}
