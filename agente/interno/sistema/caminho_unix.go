//go:build !windows

package sistema

import "path/filepath"

// CaminhoReal resolve os links até o destino final.
func CaminhoReal(p string) (string, error) { return filepath.EvalSymlinks(p) }
