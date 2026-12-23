// Package raizes é a única porta de entrada nos arquivos do escritório. Nada fora das pastas
// autorizadas: sem seguir link ou atalho (junção no Windows), sem `..`, sem caminho absoluto.
package raizes

import (
	"encoding/base64"
	"encoding/json"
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
	if utf8.ValidString(nome) && !strings.HasPrefix(nome, marcaBytes) && !strings.ContainsFunc(nome, Perigoso) {
		return nome
	}
	return marcaBytes + base64.RawURLEncoding.EncodeToString([]byte(nome))
}

// Exibir é o caminho para gente, a partir da chave.
func Exibir(chave string) string {
	partes := strings.Split(chave, "/")
	for i, p := range partes {
		if n, err := nomeDe(p); err == nil {
			partes[i] = Limpar(n)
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
	// Ganchos dos testes de corrida: entre a conferência e a abertura.
	aoConferir func(chave string)
}

// Politica diz o que esta máquina aceita compartilhar, qualquer que seja o pedido da tela.
type Politica struct {
	// PastaDeDados do agente (chave privada e índice): nunca, nem contendo nem contida.
	PastaDeDados string
	// Permitidas são as pastas declaradas nesta máquina. Só o que estiver dentro delas é
	// aceito; vazia, nada é. O servidor não mexe nesta lista.
	Permitidas []Permitida
}

// Permitida é uma pasta declarada: o caminho real e que pasta era (volume e id do diretório).
type Permitida struct {
	Caminho    string `json:"caminho"`
	Identidade string `json:"identidade"`
}

// Vale confere que o que está no caminho declarado ainda é a mesma pasta, sem link no meio.
func (pol Politica) Vale(p Permitida) error {
	resolvido, err := pol.conferirLugar(p.Caminho)
	if err != nil {
		return err
	}
	if normal(resolvido) != normal(p.Caminho) {
		return fmt.Errorf("%w: a pasta declarada %s hoje leva a outro lugar", ErrRecusada, p.Caminho)
	}
	id, err := sistema.IdentidadeDaPasta(resolvido)
	if err != nil {
		return fmt.Errorf("%w: a pasta declarada %s não está acessível", ErrRecusada, p.Caminho)
	}
	if id != p.Identidade {
		return fmt.Errorf("%w: a pasta declarada %s foi trocada (outro disco ou outra pasta no mesmo lugar); declare de novo com `agente-heild pastas`", ErrRecusada, p.Caminho)
	}
	return nil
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

// Declarar confere uma pasta que o dono da máquina quer permitir e devolve o que se guarda: o
// caminho real e a identidade. Trocar depois por um link ou outro disco não leva a permissão.
func Declarar(caminho, pastaDeDados string) (Permitida, error) {
	resolvido, err := (Politica{PastaDeDados: pastaDeDados}).conferirLugar(caminho)
	if err != nil {
		return Permitida{}, err
	}
	id, err := sistema.IdentidadeDaPasta(resolvido)
	if err != nil {
		_, err = recusa("a pasta não existe neste computador")
		return Permitida{}, err
	}
	return Permitida{resolvido, id}, nil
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
	var motivo error
	for _, p := range pol.Permitidas {
		if dentro(resolvido, p.Caminho) {
			if motivo = pol.Vale(p); motivo == nil {
				return resolvido, nil
			}
		}
	}
	if motivo != nil {
		return "", motivo
	}
	return recusa("não está entre as pastas permitidas neste computador")
}

// conferirLugar aplica o que vale para qualquer pasta, declarada ou não.
func (pol Politica) conferirLugar(caminho string) (string, error) {
	if !filepath.IsAbs(caminho) {
		return recusa("o caminho não é completo")
	}
	if runtime.GOOS == "windows" && uncParaSi(caminho, meusNomes()) {
		return recusa("é um caminho de rede para a própria máquina ou um compartilhamento administrativo")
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
	// O Windows ignora ponto e espaço no fim: o nome abriria outro arquivo.
	if runtime.GOOS == "windows" {
		for _, n := range partes {
			if strings.HasSuffix(n, ".") || strings.HasSuffix(n, " ") {
				return nil, nil, ErrFora
			}
		}
	}
	antes, err := r.semLink(partes)
	if err != nil {
		return nil, nil, err
	}
	if !antes.Mode().IsRegular() {
		return nil, nil, ErrFora
	}
	if r.aoConferir != nil {
		r.aoConferir(chave)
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
			err = r.r.Mkdir(caminho, 0o700)
			if err == nil {
				err = r.herdarModo(caminho)
			} else if errors.Is(err, fs.ErrExist) {
				err = nil
			}
			if err != nil {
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

// herdarModo dá à pasta nova as permissões da pasta em que ela está, sem escrita para todos.
func (r *Raiz) herdarModo(caminho string) error {
	pai, err := r.r.Stat(filepath.Dir(caminho))
	if err != nil {
		return err
	}
	return r.r.Chmod(caminho, pai.Mode().Perm()&^0o002|0o700|pai.Mode()&fs.ModeSetgid)
}

// Permitida aceita também o formato antigo (só o texto do caminho), que fica sem identidade e
// por isso não vale: precisa ser declarada de novo.
func (p *Permitida) UnmarshalJSON(b []byte) error {
	if len(b) > 0 && b[0] == '"' {
		p.Identidade = ""
		return json.Unmarshal(b, &p.Caminho)
	}
	type cru Permitida
	return json.Unmarshal(b, (*cru)(p))
}

// Declarada diz se a entrada foi gravada por `Declarar`.
func (p Permitida) Declarada() bool { return p.Identidade != "" && filepath.IsAbs(p.Caminho) }

// AbrirPasta cria o que faltar e abre a pasta como raiz própria: daí em diante tudo é feito por
// esse descritor, e trocar um trecho do caminho por um link não desvia a gravação.
func (r *Raiz) AbrirPasta(partes []string) (*os.Root, error) {
	caminho, err := r.CriarPasta(partes)
	if err != nil {
		return nil, err
	}
	if r.aoConferir != nil {
		r.aoConferir(caminho)
	}
	pasta, err := r.r.OpenRoot(caminho)
	if err != nil {
		return nil, err
	}
	aberta, errA := pasta.Stat(".")
	agora, errB := r.semLink(partes)
	if errA != nil || errB != nil || !os.SameFile(aberta, agora) {
		pasta.Close()
		return nil, ErrFora
	}
	return pasta, nil
}
