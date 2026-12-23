//go:build !windows

package sistema

import "os"

// MarcarDaInternet só existe no Windows.
func MarcarDaInternet(*os.Root, string) error { return nil }
