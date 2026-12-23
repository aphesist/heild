//go:build !windows

package sistema

import (
	"errors"
	"os"
	"os/user"
	"strconv"
	"syscall"
)

// ContaDoServico é o usuário sem login que roda o agente.
const ContaDoServico = "heild-agente"

// ConfigProtegida: rodando como o serviço, o config.json tem de ser do root e sem escrita para
// os outros. É lá que está o que pode ser compartilhado: um agente comprometido não se promove.
func ConfigProtegida(caminho string) error {
	u, err := user.Current()
	if err != nil || u.Username != ContaDoServico {
		return nil
	}
	return conferirDono(caminho, 0)
}

func conferirDono(caminho string, admin uint32) error {
	info, err := os.Lstat(caminho)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	s, ok := info.Sys().(*syscall.Stat_t)
	if !ok || !info.Mode().IsRegular() || s.Uid != admin || info.Mode().Perm()&0o022 != 0 {
		return errors.New("o config.json não está protegido (tem de ser do root): rode `sudo agente-heild pastas` para gravar de novo")
	}
	return nil
}

// ProtegerConfig deixa o config.json do root, legível pela conta do serviço. Sem ser root (ou
// antes de a conta existir) não há o que fazer: `instalar` chama de novo.
func ProtegerConfig(caminho string) error {
	if os.Geteuid() != 0 {
		return nil
	}
	u, err := user.Lookup(ContaDoServico)
	if err != nil {
		return nil
	}
	gid, err := strconv.Atoi(u.Gid)
	if err != nil {
		return err
	}
	if err := os.Lchown(caminho, 0, gid); err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		return err
	}
	return os.Chmod(caminho, 0o640)
}
