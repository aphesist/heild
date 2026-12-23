package sistema

import (
	"errors"
	"fmt"
	"os"
	"unsafe"

	"golang.org/x/sys/windows"
)

// SIDDoServico é preenchido pelo pacote do serviço (o SID da conta virtual).
var SIDDoServico string

// ConfigProtegida: rodando como o serviço, o config.json tem de ser de Administradores ou do
// Sistema, e só eles podem gravar. É lá que está o que pode ser compartilhado: um agente
// comprometido não se promove.
func ConfigProtegida(caminho string) error {
	eu, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil || eu.User.Sid.String() != SIDDoServico {
		return nil
	}
	sd, err := windows.GetNamedSecurityInfo(caminho, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	return conferirDescritor(sd)
}

var errDesprotegido = errors.New("o config.json não está protegido (só Administradores podem ser donos dele e gravar): rode `agente-heild pastas` como administrador")

// direitos que mudam o arquivo, o trocam ou mudam quem pode.
const escrever = windows.FILE_WRITE_DATA | windows.FILE_APPEND_DATA | windows.FILE_WRITE_EA | windows.FILE_WRITE_ATTRIBUTES |
	windows.DELETE | windows.WRITE_DAC | windows.WRITE_OWNER | windows.GENERIC_WRITE | windows.GENERIC_ALL

func deAdministrador(s *windows.SID) bool {
	return s.IsWellKnown(windows.WinBuiltinAdministratorsSid) || s.IsWellKnown(windows.WinLocalSystemSid)
}

func conferirDescritor(sd *windows.SECURITY_DESCRIPTOR) error {
	dono, _, err := sd.Owner()
	if err != nil {
		return err
	}
	lista, _, err := sd.DACL()
	if err != nil {
		return err
	}
	// Sem lista, qualquer um faz qualquer coisa.
	if !deAdministrador(dono) || lista == nil {
		return errDesprotegido
	}
	for i := range uint32(lista.AceCount) {
		var ace *windows.ACCESS_ALLOWED_ACE
		if err := windows.GetAce(lista, i, &ace); err != nil {
			return err
		}
		if ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE || ace.Mask&escrever == 0 {
			continue
		}
		if !deAdministrador((*windows.SID)(unsafe.Pointer(&ace.SidStart))) {
			return errDesprotegido
		}
	}
	return nil
}

// ProtegerConfig: Administradores e Sistema com controle total, o serviço só lê.
func ProtegerConfig(caminho string) error {
	sd, err := windows.SecurityDescriptorFromString("O:BAD:PAI(A;;FA;;;BA)(A;;FA;;;SY)(A;;FR;;;" + SIDDoServico + ")")
	if err != nil {
		return err
	}
	dacl, _, err := sd.DACL()
	if err != nil {
		return err
	}
	dono, _, err := sd.Owner()
	if err != nil {
		return err
	}
	err = windows.SetNamedSecurityInfo(caminho, windows.SE_FILE_OBJECT,
		windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, dono, nil, dacl, nil)
	switch {
	case errors.Is(err, os.ErrNotExist):
		return nil
	case errors.Is(err, windows.ERROR_ACCESS_DENIED), errors.Is(err, windows.ERROR_INVALID_OWNER), errors.Is(err, windows.ERROR_PRIVILEGE_NOT_HELD):
		// Sem elevação (desenvolvimento e testes): fica como está.
		if !windows.GetCurrentProcessToken().IsElevated() {
			return nil
		}
	}
	if err != nil {
		return fmt.Errorf("proteger %s: %w", caminho, err)
	}
	return nil
}
