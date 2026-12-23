package sistema

import (
	"strings"
	"unsafe"

	"golang.org/x/sys/windows"
)

var (
	winhttp     = windows.NewLazySystemDLL("winhttp.dll")
	obterPadrao = winhttp.NewProc("WinHttpGetDefaultProxyConfiguration")
	liberar     = windows.NewLazySystemDLL("kernel32.dll").NewProc("GlobalFree")
)

// ProxyDoSistema lê o proxy de máquina do Windows (`netsh winhttp set proxy`), que é o que
// vale para um serviço.
func ProxyDoSistema() string {
	var info struct {
		Tipo   uint32
		Proxy  *uint16
		Exceto *uint16
	}
	if r, _, _ := obterPadrao.Call(uintptr(unsafe.Pointer(&info))); r == 0 || info.Proxy == nil {
		return ""
	}
	proxy := windows.UTF16PtrToString(info.Proxy)
	for _, p := range []*uint16{info.Proxy, info.Exceto} {
		if p != nil {
			_, _, _ = liberar.Call(uintptr(unsafe.Pointer(p)))
		}
	}
	// Pode vir "host:porta" ou "http=h:p;https=h:p".
	for _, parte := range strings.Split(proxy, ";") {
		if v, ok := strings.CutPrefix(parte, "https="); ok {
			return v
		}
	}
	if strings.Contains(proxy, "=") {
		return ""
	}
	return proxy
}
