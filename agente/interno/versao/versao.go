// Package versao guarda o que o build grava no programa (-ldflags -X).
package versao

import "strings"

// Marca vai inteira para dentro do binário: é por ela que o `heild-assinar` lê a versão de um
// programa de qualquer plataforma, sem executá-lo. O build grava `heild-versao{1.2.3}`. Sem
// valor inicial: ele ficaria no binário ao lado do gravado.
var Marca string

var (
	// Versao do agente, em major.minor.patch.
	Versao = daMarca(Marca)
	// ChaveAtualizacao é a chave pública Ed25519 (base64url) das atualizações assinadas. Vazia
	// (o padrão enquanto o dono não tiver a chave de publicação): o agente não se atualiza.
	ChaveAtualizacao = ""
)

func daMarca(m string) string {
	if m == "" {
		return "0.1.0-dev"
	}
	return strings.TrimSuffix(strings.TrimPrefix(m, "heild-versao{"), "}")
}
