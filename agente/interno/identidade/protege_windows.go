package identidade

import (
	"unsafe"

	"golang.org/x/sys/windows"
)

// DPAPI da máquina: o serviço roda numa conta diferente de quem vinculou. Quem pode LER o
// arquivo é limitado pela permissão da pasta de dados (ver `instalar`).
const opcoes = windows.CRYPTPROTECT_LOCAL_MACHINE | windows.CRYPTPROTECT_UI_FORBIDDEN

func blob(b []byte) *windows.DataBlob {
	return &windows.DataBlob{Size: uint32(len(b)), Data: &b[0]}
}

func copiar(d *windows.DataBlob) []byte {
	defer windows.LocalFree(windows.Handle(unsafe.Pointer(d.Data)))
	return append([]byte(nil), unsafe.Slice(d.Data, d.Size)...)
}

func proteger(b []byte) ([]byte, error) {
	var saida windows.DataBlob
	if err := windows.CryptProtectData(blob(b), nil, nil, 0, nil, opcoes, &saida); err != nil {
		return nil, err
	}
	return copiar(&saida), nil
}

func desproteger(b []byte) ([]byte, error) {
	var saida windows.DataBlob
	if err := windows.CryptUnprotectData(blob(b), nil, nil, 0, nil, opcoes, &saida); err != nil {
		return nil, err
	}
	return copiar(&saida), nil
}
