// Package sistema junta o que muda de um sistema para o outro.
package sistema

import (
	"os"

	"golang.org/x/sys/windows"
)

// IDArquivo identifica o arquivo no volume (índice do NTFS): sobrevive a mover e renomear.
type IDArquivo struct{ Volume, Indice uint64 }

func IDDoAberto(f *os.File) IDArquivo {
	var i windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(windows.Handle(f.Fd()), &i); err != nil {
		return IDArquivo{}
	}
	return IDArquivo{uint64(i.VolumeSerialNumber), uint64(i.FileIndexHigh)<<32 | uint64(i.FileIndexLow)}
}

// EspacoLivre em bytes no disco da pasta.
func EspacoLivre(pasta string) (uint64, error) {
	p, err := windows.UTF16PtrFromString(pasta)
	if err != nil {
		return 0, err
	}
	var livre uint64
	if err := windows.GetDiskFreeSpaceEx(p, &livre, nil, nil); err != nil {
		return 0, err
	}
	return livre, nil
}

// BaixaPrioridade: o servidor do escritório tem mais o que fazer.
func BaixaPrioridade() {
	_ = windows.SetPriorityClass(windows.CurrentProcess(), windows.BELOW_NORMAL_PRIORITY_CLASS)
}
