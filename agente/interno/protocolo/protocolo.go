// Package protocolo é o espelho de pacotes/agente-servidor/src/protocolo.ts (versão 1).
package protocolo

import "time"

const (
	Versao          = 1
	ItensPorLote    = 500
	BytesPorLote    = 1 << 20
	ValidadeToken   = 15 * time.Minute
	PublicoToken    = "heild-agentes"
	FormatoInstante = "2006-01-02T15:04:05.000Z"

	FecharRevogado     = 4001
	FecharTokenVencido = 4002
	FecharSubstituido  = 4003
)

// Raiz é uma pasta que o Administrador escolheu na tela.
type Raiz struct {
	ID               string   `json:"id"`
	Caminho          string   `json:"caminho"`
	PastasDeGravacao []string `json:"pastas_de_gravacao"`
}

// Mensagem vem do servidor pelo canal ou pela espera longa.
type Mensagem struct {
	Tipo string `json:"tipo"`
	// configuracao
	Raizes           []Raiz `json:"raizes,omitempty"`
	RaizesVersao     int    `json:"raizes_versao,omitempty"`
	CanalAtualizacao string `json:"canal_atualizacao,omitempty"`
	// comando
	ID       string       `json:"id,omitempty"`
	Comando  string       `json:"comando,omitempty"`
	Dados    DadosComando `json:"dados,omitempty"`
	ExpiraEm string       `json:"expira_em,omitempty"`
}

// DadosComando é a união dos campos de `buscar` e `gravar`.
type DadosComando struct {
	RaizID        string            `json:"raiz_id,omitempty"`
	Chave         string            `json:"chave,omitempty"`
	URL           string            `json:"url,omitempty"`
	Cabecalhos    map[string]string `json:"cabecalhos,omitempty"`
	TamanhoMaximo int64             `json:"tamanho_maximo,omitempty"`
	Tamanho       int64             `json:"tamanho,omitempty"`
	SHA256        string            `json:"sha256,omitempty"`
}

// Códigos de resultado de comando.
const (
	NaoEncontrado    = "NAO_ENCONTRADO"
	ArquivoMudou     = "ARQUIVO_MUDOU"
	ForaDasPastas    = "FORA_DAS_PASTAS"
	AcessoNegado     = "ACESSO_NEGADO"
	GrandeDemais     = "GRANDE_DEMAIS"
	FalhaEnvio       = "FALHA_ENVIO"
	FalhaDownload    = "FALHA_DOWNLOAD"
	HashNaoConfere   = "HASH_NAO_CONFERE"
	PastaNaoGravavel = "PASTA_NAO_GRAVAVEL"
	ErroGenerico     = "ERRO"
)

type DadosResultado struct {
	Tamanho      int64  `json:"tamanho"`
	SHA256       string `json:"sha256,omitempty"`
	ModificadoEm string `json:"modificado_em,omitempty"`
	Chave        string `json:"chave,omitempty"`
	Situacao     string `json:"situacao,omitempty"`
}

type Resultado struct {
	OK       bool            `json:"ok"`
	Codigo   string          `json:"codigo,omitempty"`
	Mensagem string          `json:"mensagem,omitempty"`
	Dados    *DadosResultado `json:"dados,omitempty"`
}

// Item do índice: `arquivo`, `removido` ou `movido`.
type Item struct {
	Tipo         string  `json:"tipo"`
	Chave        string  `json:"chave"`
	Caminho      string  `json:"caminho,omitempty"`
	Tamanho      *int64  `json:"tamanho,omitempty"`
	ModificadoEm string  `json:"modificado_em,omitempty"`
	SHA256       *string `json:"sha256,omitempty"`
	De           string  `json:"de,omitempty"`
}

type Varredura struct {
	ID    string `json:"id"`
	Final bool   `json:"final"`
}

type Lote struct {
	RaizID    string     `json:"raiz_id"`
	Itens     []Item     `json:"itens"`
	Varredura *Varredura `json:"varredura,omitempty"`
}

type PastaSaude struct {
	RaizID string `json:"raiz_id"`
	OK     bool   `json:"ok"`
	Motivo string `json:"motivo,omitempty"`
}

type Atualizacao struct {
	Versao string `json:"versao"`
	Estado string `json:"estado"`
	Motivo string `json:"motivo,omitempty"`
}

type Saude struct {
	VersaoAgente        string       `json:"versao_agente"`
	UltimaVarreduraEm   *string      `json:"ultima_varredura_em,omitempty"`
	Arquivos            int64        `json:"arquivos"`
	Bytes               int64        `json:"bytes"`
	FilaEnvio           int64        `json:"fila_envio"`
	Pastas              []PastaSaude `json:"pastas"`
	Erros               []string     `json:"erros"`
	PermitidasLocamente []string     `json:"pastas_permitidas_localmente,omitempty"`
	Atualizacao         *Atualizacao `json:"atualizacao,omitempty"`
}
