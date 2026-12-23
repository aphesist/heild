// heild-assinar é a ferramenta de publicação: roda na máquina de quem publica, nunca no
// servidor. A chave privada fica fora do repositório.
package main

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/aphesist/heild/agente/interno/atualizacao"
)

const ajuda = `heild-assinar, publicação assinada do agente

  chave --saida ARQUIVO
      cria o par de chaves (uma vez, pelo dono); imprime a chave pública, que vai no build
  manifesto --chave ARQUIVO --versao 1.2.3 --canal estavel|piloto --pasta SAIDA plataforma=programa...
      copia os programas, escreve manifesto.json e assina (plataforma: linux-amd64, windows-arm64...)
`

var b64 = base64.RawURLEncoding

func main() {
	if err := executar(os.Args[1:], os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, "Erro:", err)
		os.Exit(1)
	}
}

func executar(args []string, w io.Writer) error {
	if len(args) == 0 {
		fmt.Fprint(w, ajuda)
		return nil
	}
	fs := flag.NewFlagSet(args[0], flag.ContinueOnError)
	saida := fs.String("saida", "", "arquivo da chave privada")
	chave := fs.String("chave", "", "arquivo da chave privada")
	versao := fs.String("versao", "", "versão publicada")
	canal := fs.String("canal", "piloto", "estavel ou piloto")
	pasta := fs.String("pasta", "", "pasta de publicação do canal")
	if err := fs.Parse(args[1:]); err != nil {
		return err
	}
	switch args[0] {
	case "chave":
		return novaChave(w, *saida)
	case "manifesto":
		return manifesto(w, *chave, *versao, *canal, *pasta, fs.Args())
	}
	return fmt.Errorf("comando desconhecido: %s", args[0])
}

func novaChave(w io.Writer, arquivo string) error {
	if arquivo == "" {
		return errors.New("informe --saida (fora do repositório)")
	}
	publica, privada, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return err
	}
	f, err := os.OpenFile(arquivo, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	_, err = f.WriteString(b64.EncodeToString(privada.Seed()) + "\n")
	if errF := f.Close(); err == nil {
		err = errF
	}
	if err != nil {
		return err
	}
	fmt.Fprintf(w, "Chave pública (vai no build, em HEILD_CHAVE_ATUALIZACAO): %s\n", b64.EncodeToString(publica))
	return nil
}

// A barra em `\{` impede que a própria expressão se pareça com uma marca.
var marcaDeVersao = regexp.MustCompile(`heild-versao\{([0-9][0-9A-Za-z.-]{0,40})\}`)

func versoesDoPrograma(b []byte) []string {
	var v []string
	for _, m := range marcaDeVersao.FindAllSubmatch(b, -1) {
		v = append(v, string(m[1]))
	}
	slices.Sort(v)
	return slices.Compact(v)
}

func manifesto(w io.Writer, arquivoChave, versao, canal, pasta string, programas []string) error {
	if arquivoChave == "" || versao == "" || pasta == "" || len(programas) == 0 || (canal != "estavel" && canal != "piloto") {
		return errors.New("informe --chave, --versao, --canal, --pasta e ao menos um plataforma=programa")
	}
	bruto, err := os.ReadFile(arquivoChave)
	if err != nil {
		return err
	}
	semente, err := b64.DecodeString(strings.TrimSpace(string(bruto)))
	if err != nil || len(semente) != ed25519.SeedSize {
		return errors.New("arquivo de chave inválido")
	}
	if err := os.MkdirAll(pasta, 0o755); err != nil {
		return err
	}
	m := atualizacao.Manifesto{Versao: versao, Canal: canal, PublicadoEm: time.Now().UTC().Format(time.RFC3339), Binarios: map[string]atualizacao.Binario{}}
	for _, p := range programas {
		plataforma, caminho, ok := strings.Cut(p, "=")
		if !ok {
			return fmt.Errorf("use plataforma=programa: %s", p)
		}
		b, err := os.ReadFile(caminho)
		if err != nil {
			return err
		}
		// O programa tem de se dizer da versão publicada: se não, o agente o aplica e continua
		// achando que está atrasado.
		if achadas := versoesDoPrograma(b); len(achadas) != 1 || achadas[0] != versao {
			return fmt.Errorf("%s não é da versão %s (no programa: %q): compile com VERSAO=%s", caminho, versao, achadas, versao)
		}
		nome := fmt.Sprintf("agente-heild-%s-%s", versao, plataforma)
		if strings.HasPrefix(plataforma, "windows") {
			nome += ".exe"
		}
		if err := os.WriteFile(filepath.Join(pasta, nome), b, 0o755); err != nil {
			return err
		}
		soma := sha256.Sum256(b)
		m.Binarios[plataforma] = atualizacao.Binario{Arquivo: nome, Tamanho: int64(len(b)), SHA256: hex.EncodeToString(soma[:])}
	}
	corpo, err := json.MarshalIndent(m, "", "  ")
	if err != nil {
		return err
	}
	assinatura := b64.EncodeToString(ed25519.Sign(ed25519.NewKeyFromSeed(semente), corpo))
	if _, err := atualizacao.Verificar(corpo, assinatura, b64.EncodeToString(ed25519.NewKeyFromSeed(semente).Public().(ed25519.PublicKey))); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(pasta, "manifesto.json"), corpo, 0o644); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(pasta, "manifesto.sig"), []byte(assinatura+"\n"), 0o644); err != nil {
		return err
	}
	fmt.Fprintf(w, "Versão %s (%s) publicada em %s\n", versao, canal, pasta)
	return nil
}
