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
	if !donoCerto(info, admin) {
		return ErrConfigDeOutro
	}
	return nil
}

func donoCerto(info os.FileInfo, admin uint32) bool {
	s, ok := info.Sys().(*syscall.Stat_t)
	return ok && info.Mode().IsRegular() && s.Uid == admin && info.Mode().Perm()&0o022 == 0
}

// LerDoAdministrador lê o config.json. Como root (os comandos do administrador), só lê o que
// é do root: o dono é conferido no mesmo arquivo aberto que é lido.
func LerDoAdministrador(caminho string) ([]byte, error) {
	return lerDoDono(caminho, os.Geteuid() == 0, 0)
}

func lerDoDono(caminho string, exigir bool, admin uint32) ([]byte, error) {
	// Sem bloquear: um FIFO posto no lugar não prende quem lê.
	modo := os.O_RDONLY | syscall.O_NONBLOCK
	if exigir {
		modo |= syscall.O_NOFOLLOW
	}
	f, err := os.OpenFile(caminho, modo, 0)
	if errors.Is(err, syscall.ELOOP) {
		return nil, ErrConfigDeOutro
	}
	if err != nil {
		return nil, err
	}
	defer f.Close()
	if exigir {
		info, err := f.Stat()
		if err != nil {
			return nil, err
		}
		if !donoCerto(info, admin) {
			return nil, ErrConfigDeOutro
		}
	}
	return lerTudo(f)
}

// CriarTemporarioDoAdministrador: no Unix o temporário nasce 0600 e de quem o cria.
func CriarTemporarioDoAdministrador(pasta string) (*os.File, error) {
	return os.CreateTemp(pasta, ".tmp-*")
}

// ContaNoSistema devolve o uid e o gid da conta do serviço, se ela existe.
func ContaNoSistema() (uid, gid int, existe bool) {
	u, err := user.Lookup(ContaDoServico)
	if err != nil {
		return 0, 0, false
	}
	uid, errU := strconv.Atoi(u.Uid)
	gid, errG := strconv.Atoi(u.Gid)
	return uid, gid, errU == nil && errG == nil
}

// ProtegerConfig deixa o config.json do root, legível pela conta do serviço. Sem ser root (ou
// antes de a conta existir) não há o que fazer: `instalar` chama de novo.
func ProtegerConfig(caminho string) error {
	if os.Geteuid() != 0 {
		return nil
	}
	_, gid, existe := ContaNoSistema()
	if !existe {
		return nil
	}
	return protegerDoDono(caminho, 0, gid)
}

// protegerDoDono só muda um arquivo que já é do administrador, e muda o mesmo que abriu e
// conferiu: entre o caminho e o arquivo a conta do serviço pode trocar o que está lá.
func protegerDoDono(caminho string, admin uint32, gid int) error {
	f, err := os.OpenFile(caminho, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if errors.Is(err, syscall.ELOOP) {
		return ErrConfigDeOutro
	}
	if err != nil {
		return err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return err
	}
	if !donoCerto(info, admin) {
		return ErrConfigDeOutro
	}
	if err := f.Chown(int(admin), gid); err != nil {
		return err
	}
	return f.Chmod(0o640)
}
