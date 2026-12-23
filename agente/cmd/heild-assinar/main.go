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
  rotacao --chave ANTIGA --nova PUBLICA --saida ELO.json
      declara, com a chave antiga, a chave pública seguinte (depois: manifesto --cadeia)
  manifesto --chave ARQUIVO --confia PUBLICA [--cadeia ELO.json,...] --versao 1.2.3 --canal estavel|piloto --pasta SAIDA plataforma=programa...
      copia os programas, escreve manifesto.json e assina (plataforma: linux-amd64, windows-arm64...).
      --confia é a chave pública do primeiro programa instalado: sem caminho dela até --chave,
      nada é publicado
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
	nova := fs.String("nova", "", "chave pública seguinte")
	cadeia := fs.String("cadeia", "", "declarações de troca de chave, da mais antiga para a mais nova")
	confia := fs.String("confia", "", "chave pública em que os agentes instalados confiam (a do primeiro build)")
	if err := fs.Parse(args[1:]); err != nil {
		return err
	}
	switch args[0] {
	case "chave":
		return novaChave(w, *saida)
	case "rotacao":
		return rotacao(w, *chave, *nova, *saida)
	case "manifesto":
		var elos []string
		if *cadeia != "" {
			elos = strings.Split(*cadeia, ",")
		}
		return manifesto(w, *chave, *confia, *versao, *canal, *pasta, fs.Args(), elos...)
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

func lerChave(arquivo string) (ed25519.PrivateKey, error) {
	bruto, err := os.ReadFile(arquivo)
	if err != nil {
		return nil, err
	}
	semente, err := b64.DecodeString(strings.TrimSpace(string(bruto)))
	if err != nil || len(semente) != ed25519.SeedSize {
		return nil, errors.New("arquivo de chave inválido")
	}
	return ed25519.NewKeyFromSeed(semente), nil
}

func rotacao(w io.Writer, arquivoChave, nova, saida string) error {
	if arquivoChave == "" || saida == "" {
		return errors.New("informe --chave (a antiga), --nova (a pública seguinte) e --saida")
	}
	if b, err := b64.DecodeString(nova); err != nil || len(b) != ed25519.PublicKeySize {
		return errors.New("--nova não é uma chave pública do heild-assinar")
	}
	privada, err := lerChave(arquivoChave)
	if err != nil {
		return err
	}
	b, err := json.Marshal(atualizacao.Elo{Chave: nova, Assinatura: b64.EncodeToString(ed25519.Sign(privada, atualizacao.TextoDoElo(nova)))})
	if err != nil {
		return err
	}
	if err := os.WriteFile(saida, b, 0o644); err != nil {
		return err
	}
	fmt.Fprintf(w, "Declaração gravada em %s: publique com --cadeia, assinando com a chave nova\n", saida)
	return nil
}

// conferirCadeia segue da chave em que os agentes confiam, elo por elo, até a que assina: um
// elo fora do lugar, faltando ou de outra pessoa deixaria parte dos agentes sem atualizar.
func conferirCadeia(confia, assina string, elos []atualizacao.Elo) error {
	atual, err := b64.DecodeString(confia)
	if err != nil || len(atual) != ed25519.PublicKeySize {
		return errors.New("--confia não é uma chave pública do heild-assinar")
	}
	chave := confia
	for i, e := range elos {
		sig, errS := b64.DecodeString(e.Assinatura)
		publica, errP := b64.DecodeString(chave)
		if errS != nil || errP != nil || !ed25519.Verify(publica, atualizacao.TextoDoElo(e.Chave), sig) {
			return fmt.Errorf("a declaração %d de --cadeia não é assinada pela chave anterior a ela", i+1)
		}
		chave = e.Chave
	}
	if chave != assina {
		return errors.New("--chave não é a chave a que --confia e --cadeia chegam")
	}
	return nil
}

func manifesto(w io.Writer, arquivoChave, confia, versao, canal, pasta string, programas []string, cadeia ...string) error {
	if arquivoChave == "" || confia == "" || versao == "" || pasta == "" || len(programas) == 0 || (canal != "estavel" && canal != "piloto") {
		return errors.New("informe --chave, --confia, --versao, --canal, --pasta e ao menos um plataforma=programa")
	}
	privada, err := lerChave(arquivoChave)
	if err != nil {
		return err
	}
	var elos []atualizacao.Elo
	for _, arquivo := range cadeia {
		b, err := os.ReadFile(arquivo)
		if err != nil {
			return err
		}
		var e atualizacao.Elo
		if err := json.Unmarshal(b, &e); err != nil {
			return fmt.Errorf("%s não é uma declaração de chave: %w", arquivo, err)
		}
		elos = append(elos, e)
	}
	assina := b64.EncodeToString(privada.Public().(ed25519.PublicKey))
	if err := conferirCadeia(confia, assina, elos); err != nil {
		return err
	}
	if err := os.MkdirAll(pasta, 0o755); err != nil {
		return err
	}
	m := atualizacao.Manifesto{Cadeia: elos, Versao: versao, Canal: canal, PublicadoEm: time.Now().UTC().Format(time.RFC3339), Binarios: map[string]atualizacao.Binario{}}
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
	assinatura := b64.EncodeToString(ed25519.Sign(privada, corpo))
	// Confere como o programa conferiria, tanto o instalado com a primeira chave quanto o já
	// atualizado com cada uma das seguintes.
	chaves := []string{confia}
	for _, e := range elos {
		chaves = append(chaves, e.Chave)
	}
	for _, k := range chaves {
		if _, err := atualizacao.Verificar(corpo, assinatura, k); err != nil {
			return fmt.Errorf("um agente com a chave %s recusaria este manifesto: %w", k, err)
		}
	}
	if err := os.WriteFile(filepath.Join(pasta, "manifesto.json"), corpo, 0o644); err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(pasta, "manifesto.sig"), []byte(assinatura+"\n"), 0o644); err != nil {
		return err
	}
	fmt.Fprintf(w, "Versão %s (%s) publicada em %s\n", versao, canal, pasta)
	if len(elos) == 0 {
		fmt.Fprintln(w, "Sem --cadeia, só aceita quem foi instalado com esta chave. Se ela já foi trocada, --confia é a do primeiro build.")
	}
	return nil
}
