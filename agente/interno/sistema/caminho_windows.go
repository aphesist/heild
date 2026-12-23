package sistema

import (
	"io/fs"
	"strings"

	"golang.org/x/sys/windows"
)

// CaminhoReal pergunta ao Windows onde o caminho vai dar. `filepath.EvalSymlinks` não resolve
// junção, e uma junção levaria para fora do que a política conferiu.
func CaminhoReal(p string) (string, error) {
	nome, err := windows.UTF16PtrFromString(p)
	if err != nil {
		return "", err
	}
	// Sem FILE_FLAG_OPEN_REPARSE_POINT, a abertura segue links e junções até o fim.
	h, err := windows.CreateFile(nome, 0, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
	if err != nil {
		return "", &fs.PathError{Op: "abrir", Path: p, Err: err}
	}
	defer windows.CloseHandle(h)
	buf := make([]uint16, 32768)
	n, err := windows.GetFinalPathNameByHandle(h, &buf[0], uint32(len(buf)), 0)
	if err != nil || n == 0 || int(n) >= len(buf) {
		return "", &fs.PathError{Op: "resolver", Path: p, Err: err}
	}
	final := windows.UTF16ToString(buf[:n])
	if resto, ok := strings.CutPrefix(final, `\\?\UNC\`); ok {
		return `\\` + resto, nil
	}
	return strings.TrimPrefix(final, `\\?\`), nil
}
