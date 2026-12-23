// Package raizes é a única porta de entrada nos arquivos do escritório. Nada fora das pastas
// autorizadas: sem seguir link ou atalho (junção no Windows), sem `..`, sem caminho absoluto.
package raizes

import (
	"encoding/base64"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"unicode/utf8"

	"github.com/aphesist/heild/agente/interno/sistema"
)

var (
	// ErrFora: o caminho sairia da pasta autorizada (ou passa por um link).
	ErrFora = errors.New("fora das pastas autorizadas")
	// ErrRecusada: a pasta não pode ser compartilhada neste computador.
	ErrRecusada = errors.New("pasta recusada")
)

const marcaBytes = "~b64~"

// Segmento transforma o nome de um arquivo no pedaço da chave. Nome que não é UTF-8 (acontece
// no Linux) vai em base64, para voltar byte a byte.
func Segmento(nome string) string {
	if utf8.ValidString(nome) && !strings.HasPrefix(nome, marcaBytes) {
		return nome
	}
	return marcaBytes + base64.RawURLEncoding.EncodeToString([]byte(nome))
}

// Exibir é o caminho para gente, a partir da chave.
func Exibir(chave string) string {
	partes := strings.Split(chave, "/")
	for i, p := range partes {
		if n, err := nomeDe(p); err == nil {
			partes[i] = strings.ToValidUTF8(n, "\uFFFD")
		}
	}
	return strings.Join(partes, "/")
}

func nomeDe(segmento string) (string, error) {
	if !strings.HasPrefix(segmento, marcaBytes) {
		return segmento, nil
	}
	b, err := base64.RawURLEncoding.DecodeString(segmento[len(marcaBytes):])
	return string(b), err
}

// Partes confere a chave e devolve os nomes no disco.
func Partes(chave string) ([]string, error) {
	if chave == "" || len(chave) > 8000 {
		return nil, ErrFora
	}
	partes := strings.Split(chave, "/")
	for i, p := range partes {
		n, err := nomeDe(p)
		if err != nil || n == "" || n == "." || n == ".." || strings.ContainsRune(n, 0) || strings.ContainsRune(n, '/') {
			return nil, ErrFora
		}
		// No Windows, `\` separa pastas e `:` abre fluxo alternativo ou unidade.
		if runtime.GOOS == "windows" && strings.ContainsAny(n, `\:`) {
			return nil, ErrFora
		}
		if !filepath.IsLocal(n) {
			return nil, ErrFora
		}
		partes[i] = n
	}
	return partes, nil
}

// Raiz aberta: tudo por dentro dela passa pelo os.Root (que já não deixa escapar) e por uma
// conferência a mais de que nenhum trecho é link.
type Raiz struct {
	ID      string
	Caminho string
	r       *os.Root
}

// Politica diz o que esta máquina aceita compartilhar, qualquer que seja o pedido da tela.
type Politica struct {
	// PastaDeDados do agente (chave privada e índice): nunca, nem contendo nem contida.
	PastaDeDados string
	// Permitidas são as pastas declaradas nesta máquina, já com o caminho real (`Declarar`).
	// Só o que estiver dentro delas é aceito; vazia, nada é. O servidor não mexe nesta lista.
	Permitidas []string
}

func normal(p string) string {
	p = filepath.Clean(p)
	if runtime.GOOS == "windows" {
		p = strings.ToLower(p)
	}
	return p
}

// dentro: `p` é `base` ou está abaixo dela.
func dentro(p, base string) bool {
	p, base = normal(p), normal(base)
	return p == base || strings.HasPrefix(p, strings.TrimSuffix(base, string(filepath.Separator))+string(filepath.Separator))
}

func proibidas() []string {
	if runtime.GOOS == "windows" {
		p := []string{}
		for _, v := range []string{"SystemRoot", "ProgramFiles", "ProgramFiles(x86)", "ProgramData"} {
			if d := os.Getenv(v); d != "" {
				p = append(p, d)
			}
		}
		return p
	}
	return []string{"/etc", "/proc", "/sys", "/dev", "/root", "/boot", "/run", "/usr", "/bin", "/sbin", "/lib", "/var/lib", "/var/run", "/var/log", "/var/backups", "/var/spool", "/var/mail"}
}

// real resolve links e junções; o que não existe fica como veio.
func real(p string) string {
	if r, err := sistema.CaminhoReal(p); err == nil {
		return r
	}
	return p
}

func recusa(m string) (string, error) { return "", fmt.Errorf("%w: %s", ErrRecusada, m) }

// Declarar confere uma pasta que o dono da máquina quer permitir e devolve o caminho real dela,
// que é o que se guarda: trocar depois um trecho por um link não leva a permissão junto.
func Declarar(caminho, pastaDeDados string) (string, error) {
	resolvido, err := (Politica{PastaDeDados: pastaDeDados}).conferirLugar(caminho)
	if err != nil {
		return "", err
	}
	if info, err := os.Stat(resolvido); err != nil || !info.IsDir() {
		return recusa("a pasta não existe neste computador")
	}
	return resolvido, nil
}

// Conferir recusa a pasta que não pode ser compartilhada. O caminho é resolvido antes: um link
// que aponta para /etc ou para fora das permitidas não passa.
func (pol Politica) Conferir(caminho string) (string, error) {
	resolvido, err := pol.conferirLugar(caminho)
	if err != nil {
		return "", err
	}
	if len(pol.Permitidas) == 0 {
		return recusa("nenhuma pasta foi declarada como permitida neste computador")
	}
	for _, p := range pol.Permitidas {
		if dentro(resolvido, p) {
			return resolvido, nil
		}
	}
	return recusa("não está entre as pastas permitidas neste computador")
}

// conferirLugar aplica o que vale para qualquer pasta, declarada ou não.
func (pol Politica) conferirLugar(caminho string) (string, error) {
	if !filepath.IsAbs(caminho) {
		return recusa("o caminho não é completo")
	}
	// Sem saber onde o caminho vai dar, não se libera (salvo o que nem existe: abrir falha).
	resolvido, err := sistema.CaminhoReal(filepath.Clean(caminho))
	if errors.Is(err, fs.ErrNotExist) {
		resolvido = filepath.Clean(caminho)
	} else if err != nil {
		return recusa("não foi possível conferir para onde o caminho leva")
	}
	if normal(resolvido) == normal(filepath.VolumeName(resolvido)+string(filepath.Separator)) {
		return recusa("o disco inteiro não pode ser compartilhado")
	}
	for _, p := range proibidas() {
		if dentro(resolvido, p) || dentro(p, resolvido) {
			return recusa("é pasta do sistema, ou contém uma")
		}
	}
	if pol.PastaDeDados != "" && (dentro(resolvido, real(pol.PastaDeDados)) || dentro(real(pol.PastaDeDados), resolvido)) {
		return recusa("contém os dados do próprio agente")
	}
	return resolvido, nil
}

// Abrir a raiz depois de conferida pela política.
func Abrir(id, caminho string, pol Politica) (*Raiz, error) {
	resolvido, err := pol.Conferir(caminho)
	if err != nil {
		return nil, err
	}
	r, err := os.OpenRoot(resolvido)
	if err != nil {
		return nil, err
	}
	raiz := &Raiz{ID: id, Caminho: resolvido, r: r}
	// Se o caminho foi trocado entre a conferência e a abertura, o que abriu não serve.
	if depois, err := pol.Conferir(caminho); err != nil || depois != resolvido || !raiz.Atual() {
		r.Close()
		return nil, fmt.Errorf("%w: a pasta mudou enquanto era aberta", ErrRecusada)
	}
	return raiz, nil
}

func (r *Raiz) Fechar() error { return r.r.Close() }

// Atual diz se o caminho ainda leva à mesma pasta que foi aberta (um disco remontado muda).
func (r *Raiz) Atual() bool {
	aberta, err1 := r.r.Stat(".")
	agora, err2 := os.Stat(r.Caminho)
	return err1 == nil && err2 == nil && os.SameFile(aberta, agora)
}

// Root dá o os.Root para varrer e gravar.
func (r *Raiz) Root() *os.Root { return r.r }

// semLink confere que cada trecho existente do caminho é pasta (ou o arquivo final), nunca link,
// junção ou outra coisa. Devolve a informação do último.
func (r *Raiz) semLink(partes []string) (fs.FileInfo, error) {
	caminho := ""
	var info fs.FileInfo
	for i, p := range partes {
		caminho = filepath.Join(caminho, p)
		var err error
		info, err = r.r.Lstat(caminho)
		if err != nil {
			return nil, err
		}
		// Junção do Windows aparece como ModeIrregular.
		if info.Mode()&(fs.ModeSymlink|fs.ModeIrregular) != 0 {
			return nil, ErrFora
		}
		if i < len(partes)-1 && !info.IsDir() {
			return nil, ErrFora
		}
		if i == len(partes)-1 && !info.Mode().IsRegular() && !info.IsDir() {
			return nil, ErrFora
		}
	}
	return info, nil
}

// AbrirArquivo abre para leitura um arquivo comum da raiz.
func (r *Raiz) AbrirArquivo(chave string) (*os.File, fs.FileInfo, error) {
	partes, err := Partes(chave)
	if err != nil {
		return nil, nil, err
	}
	antes, err := r.semLink(partes)
	if err != nil {
		return nil, nil, err
	}
	if !antes.Mode().IsRegular() {
		return nil, nil, ErrFora
	}
	f, err := r.r.Open(filepath.Join(partes...))
	if err != nil {
		return nil, nil, err
	}
	depois, err := f.Stat()
	// Se trocaram o arquivo por outro entre a conferência e a abertura, não serve.
	if err != nil || !os.SameFile(antes, depois) {
		f.Close()
		return nil, nil, ErrFora
	}
	return f, depois, nil
}

// CriarPasta cria, um nível por vez, as pastas que faltam; nenhuma existente pode ser link.
func (r *Raiz) CriarPasta(partes []string) (string, error) {
	caminho := ""
	for _, p := range partes {
		caminho = filepath.Join(caminho, p)
		info, err := r.r.Lstat(caminho)
		if errors.Is(err, fs.ErrNotExist) {
			if err = r.r.Mkdir(caminho, 0o775); err != nil && !errors.Is(err, fs.ErrExist) {
				return "", err
			}
			info, err = r.r.Lstat(caminho)
		}
		if err != nil {
			return "", err
		}
		if !info.IsDir() || info.Mode()&(fs.ModeSymlink|fs.ModeIrregular) != 0 {
			return "", ErrFora
		}
	}
	return caminho, nil
}
