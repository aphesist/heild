//go:build !windows

package sistema

// ProxyDoSistema: no Linux valem as variáveis HTTPS_PROXY/NO_PROXY, já tratadas pelo Go.
func ProxyDoSistema() string { return "" }
