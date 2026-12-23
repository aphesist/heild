package sistema

import (
	"errors"
	"fmt"
	"os"

	"golang.org/x/sys/windows"
)

// SIDDoServico é preenchido pelo pacote do serviço (o SID da conta virtual).
var SIDDoServico string

// ConfigProtegida: rodando como o serviço, o config.json tem de ser de Administradores ou do
// Sistema. É lá que está o que pode ser compartilhado: um agente comprometido não se promove.
func ConfigProtegida(caminho string) error {
	eu, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil || eu.User.Sid.String() != SIDDoServico {
		return nil
	}
	sd, err := windows.GetNamedSecurityInfo(caminho, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	dono, _, err := sd.Owner()
	if err != nil {
		return err
	}
	if !dono.IsWellKnown(windows.WinBuiltinAdministratorsSid) && !dono.IsWellKnown(windows.WinLocalSystemSid) {
		return errors.New("o config.json não está protegido (tem de ser dos Administradores): rode `agente-heild pastas` como administrador")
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
