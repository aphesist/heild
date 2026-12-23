package sistema

import (
	"os"
	"path/filepath"
)

// MarcarDaInternet põe a marca da Web no arquivo que o agente gravou: o Office o abre em modo
// protegido, sem rodar macro. Onde o sistema de arquivos não tem fluxo alternativo, não faz nada.
func MarcarDaInternet(root *os.Root, nome string) {
	const marca = "[ZoneTransfer]\r\nZoneId=3\r\n"
	fluxo := nome + ":Zone.Identifier"
	if root.WriteFile(fluxo, []byte(marca), 0o600) == nil {
		return
	}
	// Se o os.Root não aceitar o nome do fluxo, vai pelo caminho da pasta aberta.
	_ = os.WriteFile(filepath.Join(root.Name(), fluxo), []byte(marca), 0o600)
}
