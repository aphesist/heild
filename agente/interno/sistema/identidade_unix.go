//go:build !windows

package sistema

import (
	"fmt"
	"os"
	"strings"
	"syscall"
	"unsafe"
)

// sistemas de arquivos de rede: o que identifica o volume é de onde ele foi montado.
var deRede = map[int64]bool{0x6969: true, 0xff534d42: true, 0xfe534d42: true, 0x517b: true}

// IdentidadeDaPasta diz QUE pasta está num caminho (volume e id do diretório), em valores que
// sobrevivem a reinício. Outro disco no mesmo ponto de montagem dá outra resposta.
func IdentidadeDaPasta(caminho string) (string, error) {
	info, err := os.Stat(caminho)
	if err != nil {
		return "", err
	}
	s, ok := info.Sys().(*syscall.Stat_t)
	if !ok || !info.IsDir() {
		return "", fmt.Errorf("%s não é uma pasta", caminho)
	}
	var fs syscall.Statfs_t
	if err := syscall.Statfs(caminho, &fs); err != nil {
		return "", err
	}
	// O id do sistema de arquivos vem do disco; o número do dispositivo (st_dev) muda entre
	// reinícios em vários casos, por isso não entra.
	volume := volumeDe(uint32(fs.Type), fmt.Sprintf("%x.%x", uint32(fs.Fsid.X__val[0]), uint32(fs.Fsid.X__val[1])),
		func() (string, error) { return uuidXFS(caminho) })
	if deRede[int64(uint32(fs.Type))] || volume == "0.0" {
		volume = origemDaMontagem(caminho)
	}
	return fmt.Sprintf("%s:%d", volume, s.Ino), nil
}

const (
	magicoXFS = 0x58465342
	// XFS_IOC_FSGEOMETRY_V1 = _IOR('X', 100, struct xfs_fsop_geom_v1). Não pede privilégio.
	ioctlGeometriaXFS uintptr = 2<<30 | tamanhoGeometriaXFS<<16 | 'X'<<8 | 100
	// A estrutura tem 112 bytes, com o UUID depois de oito campos de 32 bits e quatro de 64.
	tamanhoGeometriaXFS = 112
	inicioDoUUID        = 8*4 + 4*8
)

// volumeDe: no XFS o id do sistema de arquivos vem do número do dispositivo, que muda quando os
// discos são renumerados; vale o UUID.
func volumeDe(tipo uint32, fsid string, uuid func() (string, error)) string {
	if tipo == magicoXFS {
		if u, err := uuid(); err == nil {
			return u
		}
	}
	return fsid
}

func uuidXFS(caminho string) (string, error) {
	f, err := os.Open(caminho)
	if err != nil {
		return "", err
	}
	defer f.Close()
	var geometria [tamanhoGeometriaXFS]byte
	if _, _, errno := syscall.Syscall(syscall.SYS_IOCTL, f.Fd(), ioctlGeometriaXFS, uintptr(unsafe.Pointer(&geometria[0]))); errno != 0 {
		return "", errno
	}
	return fmt.Sprintf("%x", geometria[inicioDoUUID:inicioDoUUID+16]), nil
}

// origemDaMontagem lê o mountinfo: a origem (`//nas/contab`, `servidor:/dados`) do ponto de
// montagem mais fundo que contém o caminho.
func origemDaMontagem(caminho string) string {
	b, err := os.ReadFile("/proc/self/mountinfo")
	if err != nil {
		return "?"
	}
	ponto, origem := "", "?"
	for _, linha := range strings.Split(string(b), "\n") {
		antes, depois, ok := strings.Cut(linha, " - ")
		a, d := strings.Fields(antes), strings.Fields(depois)
		if !ok || len(a) < 5 || len(d) < 2 {
			continue
		}
		m := strings.ReplaceAll(a[4], `\040`, " ")
		if len(m) >= len(ponto) && (caminho == m || strings.HasPrefix(caminho, strings.TrimSuffix(m, "/")+"/")) {
			ponto, origem = m, d[1]
		}
	}
	return origem
}
