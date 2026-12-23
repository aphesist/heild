//go:build !windows

package sistema

import (
	"io/fs"
	"os"
	"syscall"
)

// HerdarDono passa o que está na pasta para o dono dela: `vincular` e `instalar` rodam como
// root e o serviço, como a conta própria, precisa ler a chave e a configuração. Tudo por
// dentro da pasta (os.Root): como ela é da conta do serviço, um link posto ali não faz o root
// trocar o dono de um arquivo de fora.
func HerdarDono(pasta string) error {
	info, err := os.Stat(pasta)
	if err != nil {
		return err
	}
	s, ok := info.Sys().(*syscall.Stat_t)
	if !ok || os.Geteuid() != 0 {
		return nil
	}
	raiz, err := os.OpenRoot(pasta)
	if err != nil {
		return err
	}
	defer raiz.Close()
	return fs.WalkDir(raiz.FS(), ".", func(p string, _ fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		// O config.json é do root: nunca passa, nem por um instante, para a conta do serviço.
		if p == "config.json" {
			return nil
		}
		return raiz.Lchown(p, int(s.Uid), int(s.Gid))
	})
}
