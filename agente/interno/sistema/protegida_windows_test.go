package sistema

import (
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
