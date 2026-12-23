//go:build !windows

package identidade

// No Linux, a proteção é o dono do arquivo e o modo 0600.
func proteger(b []byte) ([]byte, error)    { return b, nil }
func desproteger(b []byte) ([]byte, error) { return b, nil }
