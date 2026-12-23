package sistema

import (
	"errors"
	"fmt"
	"math/rand/v2"
	"os"
	"path/filepath"
	"strconv"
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
	if !deAdministrador(dono) {
		return ErrConfigDeOutro
	}
	ok, err := SoConfiaveisEscrevem(sd, escrever, deAdministrador)
	if err != nil {
		return err
	}
	if !ok {
		return ErrConfigDeOutro
	}
	return nil
}

// DireitosDeEscrita numa pasta: criar, apagar (ela ou o que há dentro) e mudar quem pode.
const DireitosDeEscrita = escrever | 0x40 // FILE_DELETE_CHILD

// SoConfiaveisEscrevem diz se a lista de acesso só dá os `direitos` a quem é `confiavel`.
func SoConfiaveisEscrevem(sd *windows.SECURITY_DESCRIPTOR, direitos uint32, confiavel func(*windows.SID) bool) (bool, error) {
	lista, _, err := sd.DACL()
	if errors.Is(err, windows.ERROR_OBJECT_NOT_FOUND) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	// Sem lista, qualquer um faz qualquer coisa.
	if lista == nil {
		return false, nil
	}
	for i := range uint32(lista.AceCount) {
		var ace *windows.ACCESS_ALLOWED_ACE
		if err := windows.GetAce(lista, i, &ace); err != nil {
			return false, err
		}
		// A que só vale para o que for criado dentro não dá acesso a este objeto.
		if ace.Header.AceFlags&windows.INHERIT_ONLY_ACE != 0 {
			continue
		}
		switch ace.Header.AceType {
		case windows.ACCESS_ALLOWED_ACE_TYPE:
			if uint32(ace.Mask)&direitos != 0 && !confiavel((*windows.SID)(unsafe.Pointer(&ace.SidStart))) {
				return false, nil
			}
		case windows.ACCESS_DENIED_ACE_TYPE:
		default:
			// Permissão de um tipo que não se sabe ler: não se confia.
			return false, nil
		}
	}
	return true, nil
}

// LerDoAdministrador lê o config.json. Elevado (os comandos do administrador), só lê o que só
// o administrador grava: o dono e a lista são conferidos no mesmo arquivo aberto que é lido.
func LerDoAdministrador(caminho string) ([]byte, error) {
	f, err := os.Open(caminho)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	if windows.GetCurrentProcessToken().IsElevated() {
		sd, err := windows.GetSecurityInfo(windows.Handle(f.Fd()), windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
		if err != nil {
			return nil, err
		}
		if err := conferirDescritor(sd); err != nil {
			return nil, err
		}
	}
	return lerTudo(f)
}

// descritorDoConfig: Administradores e Sistema com controle total, o serviço só lê.
func descritorDoConfig() (*windows.SECURITY_DESCRIPTOR, error) {
	texto := "O:BAD:PAI(A;;FA;;;BA)(A;;FA;;;SY)"
	if SIDDoServico != "" {
		texto += "(A;;FR;;;" + SIDDoServico + ")"
	}
	return windows.SecurityDescriptorFromString(texto)
}

// CriarTemporarioDoAdministrador cria o arquivo já com a lista final, sem compartilhar: na
// pasta de dados um arquivo comum nasce com escrita para o serviço, e um identificador aberto
// nesse intervalo continuaria valendo depois de fechada a permissão.
func CriarTemporarioDoAdministrador(pasta string) (*os.File, error) {
	// Sem elevação (desenvolvimento) não há como dar o arquivo aos Administradores.
	if !windows.GetCurrentProcessToken().IsElevated() {
		return os.CreateTemp(pasta, ".tmp-*")
	}
	sd, err := descritorDoConfig()
	if err != nil {
		return nil, err
	}
	atributos := windows.SecurityAttributes{Length: uint32(unsafe.Sizeof(windows.SecurityAttributes{})), SecurityDescriptor: sd}
	for range 100 {
		caminho := filepath.Join(pasta, ".tmp-"+strconv.FormatUint(rand.Uint64(), 36))
		nome, err := windows.UTF16PtrFromString(caminho)
		if err != nil {
			return nil, err
		}
		h, err := windows.CreateFile(nome, windows.GENERIC_READ|windows.GENERIC_WRITE, 0, &atributos, windows.CREATE_NEW, windows.FILE_ATTRIBUTE_NORMAL, 0)
		if errors.Is(err, windows.ERROR_FILE_EXISTS) {
			continue
		}
		if err != nil {
			return nil, fmt.Errorf("criar o temporário do config.json: %w", err)
		}
		return os.NewFile(uintptr(h), caminho), nil
	}
	return nil, errors.New("não foi possível criar o temporário do config.json")
}

// ProtegerConfig: Administradores e Sistema com controle total, o serviço só lê.
func ProtegerConfig(caminho string) error {
	sd, err := descritorDoConfig()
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
