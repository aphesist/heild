package raizes

import (
	"net"
	"os"
	"slices"
	"strings"
	"unicode"
)

// Perigoso: caractere de controle ou de direção do texto. Num nome de arquivo, serve para
// disfarçar a extensão (`relatorio<U+202E>fdp.exe` aparece como `relatorioexe.pdf`).
func Perigoso(r rune) bool {
	return unicode.IsControl(r) || r == 0x061C || r == 0x200E || r == 0x200F || (r >= 0x202A && r <= 0x202E) || (r >= 0x2066 && r <= 0x2069)
}

// Limpar troca os caracteres perigosos, para o nome que vai ser mostrado.
func Limpar(s string) string {
	return strings.Map(func(r rune) rune {
		if Perigoso(r) {
			return '\uFFFD'
		}
		return r
	}, strings.ToValidUTF8(s, "\uFFFD"))
}

// Só o que o escritório troca: documentos, dados fiscais e imagens. Nada que o Windows execute
// ou que faça o Explorador buscar coisa fora ao abrir a pasta (`.url`, `.scf`, `.lnk`).
var extensoesGravaveis = []string{
	".pdf", ".xml", ".txt", ".csv", ".json", ".rtf", ".doc", ".docx", ".odt", ".xls", ".xlsx", ".ods",
	".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp", ".tif", ".tiff",
	".ofx", ".ofc", ".qif", ".rec", ".dec", ".dbk", ".p7s", ".zip",
}

var extensoesExecutaveis = []string{
	".exe", ".scr", ".com", ".bat", ".cmd", ".ps1", ".psm1", ".vbs", ".vbe", ".js", ".jse", ".wsf", ".wsh", ".hta",
	".lnk", ".url", ".scf", ".msi", ".msp", ".jar", ".reg", ".dll", ".cpl", ".pif", ".inf", ".iso", ".img",
	".library-ms", ".searchconnector-ms", ".application", ".appref-ms", ".sh",
}

// NomeGravavel diz se a Heild pode criar um arquivo ou pasta com esse nome. `arquivo` liga a
// conferência de extensão.
func NomeGravavel(nome string, arquivo bool) bool {
	if nome == "" || strings.ContainsFunc(nome, Perigoso) || strings.ContainsAny(nome, `<>:"/\|?*`) {
		return false
	}
	// O Windows come ponto e espaço do fim: `x.url.` vira `x.url`.
	if strings.HasSuffix(nome, ".") || strings.HasSuffix(nome, " ") || strings.EqualFold(nome, "desktop.ini") {
		return false
	}
	if !arquivo {
		return true
	}
	partes := strings.Split(strings.ToLower(nome), ".")
	if len(partes) < 2 || partes[0] == "" && len(partes) == 2 || !slices.Contains(extensoesGravaveis, "."+partes[len(partes)-1]) {
		return false
	}
	// Dupla extensão com cara de programa (`nota.exe.pdf`).
	for _, p := range partes[1 : len(partes)-1] {
		if slices.Contains(extensoesExecutaveis, "."+strings.TrimSpace(p)) {
			return false
		}
	}
	return true
}

// uncParaSi: `\\servidor\...` que volta para a própria máquina (ou é compartilhamento
// administrativo, `C$`) passaria por fora da lista de pastas do sistema.
func uncParaSi(caminho string, nomes []string) bool {
	resto, ok := strings.CutPrefix(strings.ReplaceAll(caminho, "/", `\`), `\\`)
	if !ok {
		return false
	}
	partes := strings.Split(resto, `\`)
	host := strings.ToLower(strings.TrimSuffix(partes[0], "."))
	if len(partes) > 1 && strings.HasSuffix(partes[1], "$") {
		return true
	}
	if ip := net.ParseIP(host); ip != nil && ip.IsLoopback() {
		return true
	}
	curto, _, _ := strings.Cut(host, ".")
	return host == "localhost" || host == "?" || slices.ContainsFunc(nomes, func(n string) bool {
		n = strings.ToLower(n)
		return n != "" && (host == n || (net.ParseIP(host) == nil && curto == n))
	})
}

// meusNomes: o nome e os endereços desta máquina.
func meusNomes() []string {
	var n []string
	if h, err := os.Hostname(); err == nil {
		curto, _, _ := strings.Cut(h, ".")
		n = append(n, h, curto)
	}
	enderecos, _ := net.InterfaceAddrs()
	for _, e := range enderecos {
		if ip, _, err := net.ParseCIDR(e.String()); err == nil {
			n = append(n, ip.String())
		}
	}
	return n
}
