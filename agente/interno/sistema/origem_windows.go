package sistema

import (
	"os"
	"path/filepath"
)

// MarcarDaInternet põe a marca da Web no arquivo que o agente gravou: o Office o abre em modo
// protegido, sem rodar macro. Devolve erro onde o sistema de arquivos não guarda a marca (sem
// fluxo alternativo, como em exFAT e em parte dos servidores de rede).
func MarcarDaInternet(root *os.Root, nome string) error {
	const marca = "[ZoneTransfer]\r\nZoneId=3\r\n"
	fluxo := nome + ":Zone.Identifier"
	if root.WriteFile(fluxo, []byte(marca), 0o600) == nil {
		return nil
	}
	// Se o os.Root não aceitar o nome do fluxo, vai pelo caminho da pasta aberta.
	return os.WriteFile(filepath.Join(root.Name(), fluxo), []byte(marca), 0o600)
}
