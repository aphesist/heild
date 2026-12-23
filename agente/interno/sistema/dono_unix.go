//go:build !windows

package sistema

import (
	"errors"
	"io/fs"
	"os"
	"path"
	"strings"
	"syscall"
)

// HerdarDono passa o que está na pasta para a conta que a usa: `vincular` e `instalar` rodam
// como root e o serviço precisa ler a chave. Numa instalação a pasta é do root, e o conteúdo
// vai para a conta do serviço; numa pasta de outra pessoa (desenvolvimento), para o dono dela.
// Tudo por dentro da pasta (os.Root): um link posto ali não faz o root trocar o dono de um
// arquivo de fora.
func HerdarDono(pasta string) error {
	info, err := os.Stat(pasta)
	if err != nil {
		return err
	}
	s, ok := info.Sys().(*syscall.Stat_t)
	if !ok || os.Geteuid() != 0 {
		return nil
	}
	uid, gid := int(s.Uid), int(s.Gid)
	if uid == 0 {
		var existe bool
		if uid, gid, existe = ContaNoSistema(); !existe {
			return nil
		}
	}
	return herdar(pasta, uid, gid, (*os.Root).Lchown)
}

func herdar(pasta string, uid, gid int, trocar func(*os.Root, string, int, int) error) error {
	raiz, err := os.OpenRoot(pasta)
	if err != nil {
		return err
	}
	defer raiz.Close()
	return fs.WalkDir(raiz.FS(), ".", func(p string, _ fs.DirEntry, err error) error {
		// O serviço pode estar trabalhando: o que sumiu no meio da caminhada não é erro.
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		// A própria pasta não muda de dono, e o config.json é do root: nunca passa, nem por um
		// instante, para a conta do serviço. Temporário é gravação em andamento de quem o criou.
		if p == "." || p == "config.json" || strings.HasPrefix(path.Base(p), ".tmp-") {
			return nil
		}
		if err := trocar(raiz, p, uid, gid); !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		return nil
	})
}
