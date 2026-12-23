//go:build !windows

package sistema

import (
	"errors"
	"testing"
)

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

func TestVolumeDoXFSEOUUID(t *testing.T) {
	uuid := func() (string, error) { return "aabb", nil }
	for _, c := range []struct {
		tipo     uint32
		uuid     func() (string, error)
		esperado string
	}{
		{magicoXFS, uuid, "aabb"},
		{magicoXFS, func() (string, error) { return "", errors.New("sem ioctl") }, "1.2"},
		{0xef53, uuid, "1.2"},
	} {
		if v := volumeDe(c.tipo, "1.2", c.uuid); v != c.esperado {
			t.Error(c.tipo, v)
		}
	}
}
