// Package versao guarda o que o build grava no programa (-ldflags -X).
package versao

var (
	// Versao do agente, em major.minor.patch.
	Versao = "0.1.0-dev"
	// ChaveAtualizacao é a chave pública Ed25519 (base64url) das atualizações assinadas. Vazia
	// (o padrão enquanto o dono não tiver a chave de publicação): o agente não se atualiza.
	ChaveAtualizacao = ""
)
