//go:build !windows

package sistema

import "testing"

// O número e o tamanho do ioctl têm de ser os do cabeçalho do XFS; fora do XFS ele falha, e
// vale a identidade de antes.
func TestGeometriaXFS(t *testing.T) {
	if ioctlGeometriaXFS != 0x80705864 || inicioDoUUID != 64 {
		t.Fatalf("%#x %d", ioctlGeometriaXFS, inicioDoUUID)
	}
	pasta := t.TempDir()
	if _, err := uuidXFS(pasta); err == nil {
		t.Skip("a pasta temporária está em XFS")
	}
	if id, err := IdentidadeDaPasta(pasta); err != nil || id == "" {
		t.Fatal(id, err)
	}
}
