package indice

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/aphesist/heild/agente/interno/limites"
	"github.com/aphesist/heild/agente/interno/protocolo"
	"github.com/aphesist/heild/agente/interno/raizes"
	"github.com/aphesist/heild/agente/interno/sistema"
)

// ErrLeitura: o arquivo abriu, mas a leitura falhou no meio (setor ruim, trecho travado).
var ErrLeitura = errors.New("a leitura do arquivo falhou")

// ErrMudando: o arquivo não parou de mudar enquanto era lido.
var ErrMudando = errors.New("o arquivo mudou enquanto era lido")

const (
	levaItens     = 200
	levaIntervalo = 2 * time.Second
	tentativas    = 3
	// Acima disto uma leitura que falhou não se repete na mesma varredura.
	repetirAte = 32 << 20
)

// Limites de leitura em uso no serviço: um arquivo enorme ou que não para de mudar não pode
// ocupar o disco do escritório nem segurar os outros.
const (
	MaximoHashPadrao   = 4 << 30
	PrazoArquivoPadrao = 10 * time.Minute
	PrazoHashPadrao    = 20 * time.Minute
	recuoBase          = 15 * time.Minute
	recuoMaximo        = 24 * time.Hour
)

// Varredor compara o disco com o índice. É a verdade (o aviso do sistema de arquivos é só pista).
type Varredor struct {
	Indice *Indice
	Disco  *limites.Banda
	NovoID func() string
	// AoEnfileirar avisa quem envia.
	AoEnfileirar func()
	// Assentar: arquivo alterado há menos que isso entra sem hash e é lido depois (discos com
	// data grosseira dariam o hash de uma mistura). Zero lê na hora.
	Assentar time.Duration
	// MaximoHash, PrazoArquivo e PrazoHash limitam o tamanho lido, o tempo por arquivo e o
	// tempo de leitura por varredura de cada pasta. Zero não limita.
	MaximoHash   int64
	PrazoArquivo time.Duration
	PrazoHash    time.Duration
	// aoLer: só para os testes mexerem no arquivo no meio da leitura.
	aoLer func(chave string)
	// trocarLeitor: só para os testes fazerem a leitura falhar.
	trocarLeitor func(chave string, r io.Reader) io.Reader
}

// Resumo de uma varredura.
type Resumo struct {
	Vistos, Enviados, Removidos, Movidos, Adiados int
	// PastasSemAcesso: o que não deu para ler (nada dentro delas é dado como removido).
	PastasSemAcesso []string
}

// Excluido: o que não entra no índice (temporários, lixeira, pastas do sistema).
func Excluido(nome string) bool {
	n := strings.ToLower(nome)
	return strings.HasPrefix(n, "~$") || strings.HasPrefix(n, ".~lock.") || strings.HasPrefix(n, ".heild-tmp-") ||
		strings.HasSuffix(n, ".tmp") || n == "thumbs.db" || n == "desktop.ini" || n == ".ds_store" ||
		n == "$recycle.bin" || n == "system volume information" || n == "lost+found"
}

func milis(t time.Time) int64 {
	ms := t.UnixMilli()
	// Datas impossíveis (relógio errado na origem) não derrubam o envio.
	return max(0, min(ms, 253402300799000))
}

// Instante no formato do protocolo.
func Instante(ms int64) string { return time.UnixMilli(ms).UTC().Format(protocolo.FormatoInstante) }

func itemDe(tipo, chave string, r Registro) protocolo.Item {
	tamanho := r.Tamanho
	it := protocolo.Item{Tipo: tipo, Chave: chave, Tamanho: &tamanho, ModificadoEm: Instante(r.Modificado)}
	if exibido := raizes.Exibir(chave); exibido != chave {
		it.Caminho = exibido
	}
	if r.SHA256 != "" {
		h := r.SHA256
		it.SHA256 = &h
	}
	return it
}

// Hash lê o arquivo inteiro e só aceita se ele não mudou durante a leitura.
func (v *Varredor) Hash(ctx context.Context, raiz *raizes.Raiz, chave string) (string, Registro, error) {
	vezes := tentativas
	for t := 0; t < vezes; t++ {
		f, antes, err := raiz.AbrirArquivo(chave)
		if err != nil {
			return "", Registro{}, err
		}
		id := sistema.IDDoAberto(f)
		if antes.Size() > repetirAte {
			vezes = 1
		}
		h := sha256.New()
		var r io.Reader = v.Disco.Ler(ctx, f)
		if v.aoLer != nil {
			v.aoLer(chave)
		}
		if v.trocarLeitor != nil {
			r = v.trocarLeitor(chave, r)
		}
		n, err := io.Copy(h, r)
		depois, errS := f.Stat()
		f.Close()
		if ctx.Err() != nil {
			return "", Registro{}, ctx.Err()
		}
		if err != nil {
			return "", Registro{}, fmt.Errorf("%w: %w", ErrLeitura, err)
		}
		if errS == nil && n == antes.Size() && depois.Size() == antes.Size() && depois.ModTime().Equal(antes.ModTime()) {
			soma := hex.EncodeToString(h.Sum(nil))
			return soma, Registro{Tamanho: n, Modificado: milis(antes.ModTime()), SHA256: soma, Volume: id.Volume, Arquivo: id.Indice}, nil
		}
		select {
		case <-ctx.Done():
			return "", Registro{}, ctx.Err()
		case <-time.After(time.Duration(t+1) * 200 * time.Millisecond):
		}
	}
	return "", Registro{}, ErrMudando
}

type novo struct {
	chave string
	reg   Registro
}

// ErrVazia: a pasta inteira sumiu de repente. Costuma ser disco ou compartilhamento desmontado:
// não se dá tudo como removido por isso.
var ErrVazia = errors.New("a pasta está vazia, mas tinha arquivos: disco ou compartilhamento desmontado?")

const vaziaSuspeitaAcimaDe = 20

var (
	// ErrIndisponivel: a pasta deixou de responder ou foi trocada no meio da varredura.
	ErrIndisponivel = errors.New("a pasta deixou de responder durante a varredura")
	// ErrOutroVolume: a maior parte sumiu junto com o disco em que estava. É o ponto de
	// montagem vazio (com um `lost+found`, por exemplo), não uma exclusão.
	ErrOutroVolume = errors.New("os arquivos estavam num disco que não está mais aqui: disco ou compartilhamento desmontado?")
)

// discoSumiu: mais da metade do conhecido desapareceu e estava num volume que não é o da raiz
// nem o de nada que se viu agora.
func discoSumiu(raiz *raizes.Raiz, conhecidos, sumidos map[string]Registro) bool {
	if len(sumidos)*2 <= len(conhecidos) {
		return false
	}
	presentes := map[uint64]bool{}
	f, err := raiz.Root().Open(".")
	if err != nil {
		return true
	}
	defer f.Close()
	presentes[sistema.IDDoAberto(f).Volume] = true
	for chave, reg := range conhecidos {
		if _, sumiu := sumidos[chave]; !sumiu {
			presentes[reg.Volume] = true
		}
	}
	noOutro := 0
	for _, reg := range sumidos {
		if reg.Arquivo != 0 && !presentes[reg.Volume] {
			noOutro++
		}
	}
	return noOutro*2 > len(conhecidos)
}

// Varrer percorre uma raiz e enfileira o que mudou desde a última vez.
func (v *Varredor) Varrer(ctx context.Context, raiz *raizes.Raiz) (Resumo, error) {
	var res Resumo
	conhecidos, err := v.Indice.Registros(raiz.ID)
	if err != nil {
		return res, err
	}
	completa, varredura, err := v.Indice.Varredura(raiz.ID, v.NovoID)
	if err != nil {
		return res, err
	}
	if len(conhecidos) > vaziaSuspeitaAcimaDe {
		if topo, err := listar(raiz.Root(), "."); err == nil && len(topo) == 0 {
			return res, ErrVazia
		}
	}
	vistos := make(map[string]bool, len(conhecidos))
	var novos []novo
	var semAcesso []string // prefixos de chave que não deram para ler
	leva := Mudancas{Gravar: map[string]Registro{}, Varredura: varredura}
	ultima := time.Now()

	descarregar := func() error {
		if len(leva.Gravar) == 0 && len(leva.Fila) == 0 && len(leva.Apagar) == 0 && !leva.Final {
			return nil
		}
		if err := v.Indice.Aplicar(raiz.ID, leva); err != nil {
			return err
		}
		res.Enviados += len(leva.Fila)
		avisar := len(leva.Fila) > 0 || leva.Final
		leva = Mudancas{Gravar: map[string]Registro{}, Varredura: varredura}
		ultima = time.Now()
		if avisar && v.AoEnfileirar != nil {
			v.AoEnfileirar()
		}
		return nil
	}
	quandoCheia := func() error {
		if len(leva.Fila)+len(leva.Apagar) >= levaItens || time.Since(ultima) > levaIntervalo {
			return descarregar()
		}
		return nil
	}

	var lendo time.Duration // tempo já gasto lendo nesta varredura
	agora := time.Now()

	arquivo := func(chave string, info fs.FileInfo) error {
		vistos[chave] = true
		res.Vistos++
		antes, existia := conhecidos[chave]
		if existia && antes.SHA256 != "" && antes.Tamanho == info.Size() && antes.Modificado == milis(info.ModTime()) {
			return nil
		}
		igual := existia && antes.SHA256 == "" && antes.Tamanho == info.Size() && antes.Modificado == milis(info.ModTime())
		// Entra (ou muda) sem hash; se já foi contado assim, não repete o aviso.
		semHash := Registro{Tamanho: info.Size(), Modificado: milis(info.ModTime())}
		if existia {
			semHash.Falhas, semHash.Tentar = antes.Falhas, antes.Tentar
		}
		idade := agora.Sub(info.ModTime())
		// Data muito no futuro é relógio errado, não arquivo recente.
		recente := v.Assentar > 0 && idade < v.Assentar && idade > -v.Assentar
		adiar := recente || (existia && antes.SHA256 == "" && antes.Tentar > agora.UnixMilli()) || (v.PrazoHash > 0 && lendo >= v.PrazoHash)
		var reg Registro
		var err error
		switch {
		case v.MaximoHash > 0 && info.Size() > v.MaximoHash:
			reg = semHash
		case adiar:
			res.Adiados++
			reg = semHash
		default:
			limite, fim := ctx, context.CancelFunc(func() {})
			if v.PrazoArquivo > 0 {
				limite, fim = context.WithTimeout(ctx, v.PrazoArquivo)
			}
			inicio := time.Now()
			_, reg, err = v.Hash(limite, raiz, chave)
			fim()
			lendo += max(time.Since(inicio), time.Microsecond) // o relógio do Windows é grosso
		}
		switch {
		case ctx.Err() != nil:
			return ctx.Err()
		case errors.Is(err, ErrMudando), errors.Is(err, ErrLeitura), errors.Is(err, context.DeadlineExceeded):
			res.Adiados++
			reg = semHash
			reg.Falhas = uint8(min(int(semHash.Falhas)+1, 12))
			// A primeira falha tenta de novo já na próxima; da segunda em diante, espaça.
			reg.Tentar = 0
			if reg.Falhas > 1 {
				reg.Tentar = agora.Add(min(recuoBase<<(reg.Falhas-2), recuoMaximo)).UnixMilli()
			}
			// Quem existia com o mesmo tamanho e data continua como estava, só esperando.
			if existia && antes.SHA256 == "" {
				igual = igual || (antes.Tamanho == reg.Tamanho && antes.Modificado == reg.Modificado)
			}
		case errors.Is(err, fs.ErrNotExist), errors.Is(err, raizes.ErrFora):
			vistos[chave] = false
			return nil
		case err != nil:
			// Sem permissão de leitura: entra no índice sem hash (e tenta de novo depois).
			reg = semHash
		}
		if igual && reg.SHA256 == "" {
			if reg != antes {
				leva.Gravar[chave] = reg // só o recuo mudou: nada a avisar
			}
			return nil
		}
		if !existia && completa {
			// Pode ser um arquivo movido: decide no fim, quando se sabe o que sumiu.
			novos = append(novos, novo{chave, reg})
			return nil
		}
		leva.Gravar[chave] = reg
		leva.Fila = append(leva.Fila, itemDe("arquivo", chave, reg))
		return quandoCheia()
	}

	var andar func(dir, prefixo string, nivel int) error
	andar = func(dir, prefixo string, nivel int) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		entradas, err := listar(raiz.Root(), dir)
		if err != nil {
			if errors.Is(err, fs.ErrNotExist) && nivel > 0 {
				return nil
			}
			if nivel == 0 {
				return err
			}
			semAcesso = append(semAcesso, prefixo)
			res.PastasSemAcesso = append(res.PastasSemAcesso, raizes.Exibir(strings.TrimSuffix(prefixo, "/")))
			return nil
		}
		for _, e := range entradas {
			if Excluido(e.Name()) {
				continue
			}
			chave := prefixo + raizes.Segmento(e.Name())
			tipo := e.Type()
			// Link, junção, dispositivo, soquete: não se segue nem se indexa.
			if tipo&(fs.ModeSymlink|fs.ModeIrregular) != 0 || len(chave) > 8000 {
				continue
			}
			if e.IsDir() {
				if nivel >= 100 {
					continue
				}
				if err := andar(filepath.Join(dir, e.Name()), chave+"/", nivel+1); err != nil {
					return err
				}
				continue
			}
			if !tipo.IsRegular() {
				continue
			}
			if _, err := raizes.Partes(chave); err != nil {
				continue
			}
			info, err := e.Info()
			if err != nil {
				if !errors.Is(err, fs.ErrNotExist) {
					vistos[chave] = true
				}
				continue
			}
			if err := arquivo(chave, info); err != nil {
				return err
			}
		}
		return nil
	}
	if err := andar(".", "", 0); err != nil {
		return res, err
	}

	// Antes de dar qualquer coisa como removida: a pasta ainda é a mesma e ainda responde?
	// (compartilhamento que cai no meio faz as subpastas parecerem inexistentes).
	if _, err := listar(raiz.Root(), "."); err != nil || !raiz.Atual() {
		return res, ErrIndisponivel
	}
	// O que se conhecia e não apareceu saiu, a menos que esteja numa pasta que não deu para ler.
	sumidos := map[string]Registro{}
	for chave, reg := range conhecidos {
		if vistos[chave] || temPrefixo(chave, semAcesso) {
			continue
		}
		sumidos[chave] = reg
	}
	if discoSumiu(raiz, conhecidos, sumidos) {
		return res, ErrOutroVolume
	}
	porArquivo := map[sistema.IDArquivo][]string{}
	for chave, reg := range sumidos {
		if reg.Arquivo != 0 {
			id := sistema.IDArquivo{Volume: reg.Volume, Indice: reg.Arquivo}
			porArquivo[id] = append(porArquivo[id], chave)
		}
	}
	for _, n := range novos {
		id := sistema.IDArquivo{Volume: n.reg.Volume, Indice: n.reg.Arquivo}
		de := ""
		for i, c := range porArquivo[id] {
			// Mesmo arquivo no disco e mesmo conteúdo (só o número não basta: um arquivo novo
			// pode reaproveitar o de um apagado): foi movido ou renomeado.
			if a, ainda := sumidos[c]; ainda && a.Tamanho == n.reg.Tamanho && (a.SHA256 == "" || n.reg.SHA256 == "" || a.SHA256 == n.reg.SHA256) {
				de = c
				porArquivo[id] = append(porArquivo[id][:i], porArquivo[id][i+1:]...)
				break
			}
		}
		it := itemDe("arquivo", n.chave, n.reg)
		if de != "" {
			it.Tipo, it.De = "movido", de
			delete(sumidos, de)
			leva.Apagar = append(leva.Apagar, de)
			res.Movidos++
		}
		leva.Gravar[n.chave] = n.reg
		leva.Fila = append(leva.Fila, it)
		if err := quandoCheia(); err != nil {
			return res, err
		}
	}
	for chave := range sumidos {
		leva.Apagar = append(leva.Apagar, chave)
		leva.Fila = append(leva.Fila, protocolo.Item{Tipo: "removido", Chave: chave})
		res.Removidos++
		if err := quandoCheia(); err != nil {
			return res, err
		}
	}
	leva.Final = !completa
	return res, descarregar()
}

// listar devolve as entradas por nome: a ordem do sistema de arquivos muda de máquina para
// máquina, e com ela mudaria a ordem da varredura.
func listar(r *os.Root, dir string) ([]fs.DirEntry, error) {
	f, err := r.Open(dir)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	entradas, err := f.ReadDir(-1)
	slices.SortFunc(entradas, func(a, b fs.DirEntry) int { return strings.Compare(a.Name(), b.Name()) })
	return entradas, err
}

func temPrefixo(chave string, prefixos []string) bool {
	for _, p := range prefixos {
		if strings.HasPrefix(chave, p) {
			return true
		}
	}
	return false
}
