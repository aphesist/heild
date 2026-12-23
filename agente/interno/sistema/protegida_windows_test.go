package sistema

import (
	"errors"
	"os"
	"os/exec"
	"testing"

	"golang.org/x/sys/windows"
)

// Dono de administrador não basta: ninguém além deles pode gravar no config.json.
func TestDescritorDoConfig(t *testing.T) {
	const servico = "S-1-5-80-1-2-3-4-5"
	for sddl, serve := range map[string]bool{
		"O:BAD:PAI(A;;FA;;;BA)(A;;FA;;;SY)(A;;FR;;;" + servico + ")":  true,
		"O:SYD:PAI(A;;FA;;;BA)(A;;FR;;;BU)":                           true,
		"O:BAD:PAI(A;;FA;;;BA)(A;;0x1301bf;;;" + servico + ")":        false,
		"O:BAD:PAI(A;;FA;;;BA)(A;;FRFW;;;" + servico + ")":            false,
		"O:BAD:PAI(A;;FA;;;BA)(A;;WD;;;BU)":                           false,
		"O:BAD:PAI(A;;FA;;;BA)(A;;SD;;;WD)":                           false,
		"O:BUD:PAI(A;;FA;;;BA)":                                       false,
		"O:" + servico + "D:PAI(A;;FA;;;BA)(A;;FR;;;" + servico + ")": false,
	} {
		sd, err := windows.SecurityDescriptorFromString(sddl)
		if err != nil {
			t.Fatal(sddl, err)
		}
		if (conferirDescritor(sd) == nil) != serve {
			t.Error(sddl, "esperado", serve)
		}
	}
}

// Numa pasta em que outros gravam, o temporário do config.json já nasce fechado.
func TestTemporarioDoConfigNasceFechado(t *testing.T) {
	if !windows.GetCurrentProcessToken().IsElevated() {
		t.Skip("precisa de elevação para dar o arquivo aos Administradores")
	}
	pasta := t.TempDir()
	// S-1-1-0 = Todos, com modificar herdado.
	if saida, err := exec.Command("icacls", pasta, "/grant", "*S-1-1-0:(OI)(CI)M").CombinedOutput(); err != nil {
		t.Fatal(err, string(saida))
	}
	f, err := CriarTemporarioDoAdministrador(pasta)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	sd, err := windows.GetSecurityInfo(windows.Handle(f.Fd()), windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		t.Fatal(err)
	}
	if err := conferirDescritor(sd); err != nil {
		t.Fatal(err, sd.String())
	}
	// Sem compartilhar: ninguém o abre enquanto está sendo escrito.
	if g, err := os.Open(f.Name()); err == nil {
		g.Close()
		t.Error("abriu o temporário em uso")
	}
	if _, err := f.WriteString("{}"); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	if b, err := LerDoAdministrador(f.Name()); err != nil || string(b) != "{}" {
		t.Fatal(string(b), err)
	}
	if saida, err := exec.Command("icacls", f.Name(), "/grant", "*S-1-1-0:W").CombinedOutput(); err != nil {
		t.Fatal(err, string(saida))
	}
	if _, err := LerDoAdministrador(f.Name()); !errors.Is(err, ErrConfigDeOutro) {
		t.Error("leu o que outro pode gravar:", err)
	}
}
