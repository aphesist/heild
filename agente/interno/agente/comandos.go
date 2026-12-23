package agente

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
	"runtime"
	"strings"
	"time"

	"github.com/aphesist/heild/agente/interno/cliente"
	"github.com/aphesist/heild/agente/interno/indice"
	"github.com/aphesist/heild/agente/interno/protocolo"
	"github.com/aphesist/heild/agente/interno/raizes"
	"github.com/aphesist/heild/agente/interno/sistema"
)

const (
	// maximoTransferido: o teto de um arquivo buscado ou gravado.
	maximoTransferido = 100 << 20
	// folgaNoDisco que sobra depois de uma gravação.
	folgaNoDisco = 500 << 20
)

type atendido struct {
	quando    time.Time
	resultado *protocolo.Resultado
}

func (a *agente) responder(ctx context.Context, id string, r protocolo.Resultado) {
	ctx, fim := context.WithTimeout(ctx, time.Minute)
	defer fim()
	for espera := time.Second; ; espera *= 3 {
		err := a.cliente.Resultado(ctx, id, r)
		if err == nil {
			return
		}
		a.falhou(ctx, "responder o comando", err)
		var es *cliente.ErroServidor
		if errors.As(err, &es) || errors.Is(err, cliente.ErrRevogado) {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(espera):
		}
	}
}

func (a *agente) atender(ctx context.Context) {
	for {
		select {
		case <-ctx.Done():
			return
		case m := <-a.comandos:
			a.executar(ctx, m)
		}
	}
}

func (a *agente) executar(ctx context.Context, m protocolo.Mensagem) {
	prazo := 2 * time.Minute
	if fim, err := time.Parse(time.RFC3339, m.ExpiraEm); err == nil {
		prazo = fim.Sub(a.cliente.Agora())
	}
	if prazo <= 0 {
		return
	}
	ctxC, cancelar := context.WithTimeout(ctx, prazo)
	defer cancelar()
	inicio := time.Now()
	var r protocolo.Resultado
	switch m.Comando {
	case "buscar":
		r = a.buscar(ctxC, m.Dados)
	case "gravar":
		r = a.gravar(ctxC, m.Dados)
	case "varrer":
		sinalizar(a.pedirVarredura)
		r = protocolo.Resultado{OK: true}
	default:
		r = falha(protocolo.ErroGenerico, "esta versão do agente não conhece o comando")
	}
	a.log.Info("comando", "tipo", m.Comando, "ok", r.OK, "codigo", r.Codigo, "ms", time.Since(inicio).Milliseconds())
	a.mu.Lock()
	if v := a.vistos[m.ID]; v != nil {
		v.resultado = &r
	}
	a.mu.Unlock()
	a.responder(ctx, m.ID, r)
}

func falha(codigo, mensagem string) protocolo.Resultado {
	return protocolo.Resultado{Codigo: codigo, Mensagem: mensagem}
}

func falhaDeArquivo(err error) protocolo.Resultado {
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return falha(protocolo.NaoEncontrado, "o arquivo não está mais nessa pasta")
	case errors.Is(err, raizes.ErrFora):
		return falha(protocolo.ForaDasPastas, "o caminho sai da pasta autorizada ou passa por um link")
	case errors.Is(err, fs.ErrPermission):
		return falha(protocolo.AcessoNegado, "a conta do agente não tem permissão neste arquivo")
	default:
		// os.Root recusa o que escaparia da pasta com um erro próprio: não se repete o texto.
		return falha(protocolo.ErroGenerico, "não foi possível abrir o arquivo")
	}
}

// buscar lê o original e envia para o endereço temporário. Se o arquivo mudar no meio, manda de
// novo: o que chega é sempre uma versão inteira.
func (a *agente) buscar(ctx context.Context, d protocolo.DadosComando) protocolo.Resultado {
	raiz, _, ok := a.raiz(d.RaizID)
	if !ok {
		return falha(protocolo.ForaDasPastas, "essa pasta não está compartilhada neste computador")
	}
	maximo := int64(maximoTransferido)
	if d.TamanhoMaximo > 0 {
		maximo = min(maximo, d.TamanhoMaximo)
	}
	var ultimoErro error
	for tentativa := range 4 {
		if tentativa > 0 {
			select {
			case <-ctx.Done():
				return falha(protocolo.ArquivoMudou, "o arquivo não parou de mudar")
			case <-time.After(time.Duration(tentativa) * 400 * time.Millisecond):
			}
		}
		f, antes, err := raiz.AbrirArquivo(d.Chave)
		if err != nil {
			return falhaDeArquivo(err)
		}
		if antes.Size() > maximo {
			f.Close()
			return falha(protocolo.GrandeDemais, "o arquivo passa do tamanho máximo")
		}
		h := sha256.New()
		contado := &contador{r: io.TeeReader(io.LimitReader(f, antes.Size()), h)}
		err = a.cliente.Enviar(ctx, d.URL, d.Cabecalhos, a.envio.Ler(ctx, contado), antes.Size())
		depois, errS := f.Stat()
		f.Close()
		mudou := errS != nil || depois.Size() != antes.Size() || !depois.ModTime().Equal(antes.ModTime())
		if err == nil && !mudou && contado.n == antes.Size() {
			return protocolo.Resultado{OK: true, Dados: &protocolo.DadosResultado{
				Tamanho: antes.Size(), SHA256: hex.EncodeToString(h.Sum(nil)), ModificadoEm: indice.Instante(antes.ModTime().UnixMilli()),
			}}
		}
		if mudou {
			ultimoErro = nil
			continue
		}
		ultimoErro = err
		if ctx.Err() != nil || errors.Is(err, cliente.ErrDestino) {
			break
		}
	}
	if ultimoErro != nil {
		a.log.Warn("envio do arquivo falhou", "erro", semNome(ultimoErro))
		if errors.Is(ultimoErro, cliente.ErrDestino) {
			return falha(protocolo.FalhaEnvio, "este computador recusou o endereço de envio")
		}
		return falha(protocolo.FalhaEnvio, "não foi possível enviar o arquivo")
	}
	return falha(protocolo.ArquivoMudou, "o arquivo não parou de mudar")
}

type contador struct {
	r io.Reader
	n int64
}

func (c *contador) Read(p []byte) (int, error) {
	n, err := c.r.Read(p)
	c.n += int64(n)
	return n, err
}

// gravar cria um arquivo numa pasta de gravação. Nunca sobrescreve nem apaga o que é do escritório.
func (a *agente) gravar(ctx context.Context, d protocolo.DadosComando) protocolo.Resultado {
	raiz, cfg, ok := a.raiz(d.RaizID)
	if !ok {
		return falha(protocolo.ForaDasPastas, "essa pasta não está compartilhada neste computador")
	}
	pedidas, err := raizes.Partes(d.Chave)
	if err != nil || len(pedidas) < 2 {
		return falha(protocolo.ForaDasPastas, "nome de arquivo recusado")
	}
	partes, ok := nomesDeGravacao(pedidas)
	if !ok {
		return falha(protocolo.ForaDasPastas, "nome ou tipo de arquivo que a Heild não grava")
	}
	// O agente confere de novo: só dentro das pastas de gravação que a tela mandou E do teto
	// declarado nesta máquina.
	chavePedida := chaveDe(partes)
	if !sobAlguma(d.Chave, cfg.PastasDeGravacao) {
		return falha(protocolo.PastaNaoGravavel, "a Heild só grava nas pastas de gravação")
	}
	if !sobAlguma(chavePedida, a.cfg.TetoDeGravacao()) {
		return falha(protocolo.PastaNaoGravavel, "este computador não permite gravar nessa pasta")
	}
	if d.Tamanho < 0 || d.Tamanho > maximoTransferido {
		return falha(protocolo.GrandeDemais, "o arquivo passa do tamanho máximo")
	}
	if livre, err := sistema.EspacoLivre(raiz.Caminho); err == nil && livre < uint64(d.Tamanho)+folgaNoDisco {
		return falha(protocolo.ErroGenerico, "pouco espaço em disco no servidor")
	}
	root, err := raiz.AbrirPasta(partes[:len(partes)-1])
	if err != nil {
		a.log.Warn("criar pasta de gravação", "erro", semNome(err))
		return falha(protocolo.PastaNaoGravavel, "não foi possível criar a pasta de gravação")
	}
	defer root.Close()
	modo, err := modoDosArquivos(root)
	if err != nil {
		return falha(protocolo.PastaNaoGravavel, "não foi possível ler a pasta de gravação")
	}
	temporario := ".heild-tmp-" + novoID()
	f, err := root.OpenFile(temporario, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		a.log.Warn("gravar", "erro", semNome(err))
		return falha(protocolo.PastaNaoGravavel, "a conta do agente não pode gravar nessa pasta")
	}
	defer func() { _ = root.Remove(temporario) }()
	err = func() error {
		defer f.Close()
		if err := f.Chmod(modo); err != nil && runtime.GOOS != "windows" {
			return err
		}
		corpo, err := a.cliente.Receber(ctx, d.URL, d.Cabecalhos)
		if err != nil {
			return err
		}
		defer corpo.Close()
		h := sha256.New()
		n, err := io.Copy(io.MultiWriter(f, h), io.LimitReader(a.envio.Ler(ctx, corpo), d.Tamanho+1))
		if err != nil {
			return err
		}
		if n != d.Tamanho || hex.EncodeToString(h.Sum(nil)) != d.SHA256 {
			return errNaoConfere
		}
		return f.Sync()
	}()
	if err == nil {
		if errM := marcarDaInternet(root, temporario); errM != nil {
			if rodaMacro(partes[len(partes)-1]) {
				err = errSemMarca
			} else {
				a.log.Warn("marcar a origem", "erro", semNome(errM))
				a.anotarErro("o disco não guarda a marca de origem: os arquivos gravados abrem sem o modo protegido")
			}
		}
	}
	if errors.Is(err, errSemMarca) {
		return falha(protocolo.PastaNaoGravavel, errSemMarca.Error())
	}
	if errors.Is(err, errNaoConfere) {
		return falha(protocolo.HashNaoConfere, "o que chegou não bate com o que foi pedido: nada foi gravado")
	}
	if err != nil {
		a.log.Warn("baixar para gravar", "erro", semNome(err))
		if errors.Is(err, cliente.ErrDestino) {
			return falha(protocolo.FalhaDownload, "este computador recusou o endereço de download")
		}
		return falha(protocolo.FalhaDownload, "não foi possível baixar o arquivo")
	}
	// Passou do prazo, ninguém mais espera: não grava.
	if ctx.Err() != nil {
		return falha(protocolo.FalhaDownload, "o prazo do pedido acabou antes de gravar")
	}
	final, situacao, err := publicar(root, temporario, partes[len(partes)-1], d.SHA256, modo)
	if errors.Is(err, errSemMarca) {
		return falha(protocolo.PastaNaoGravavel, errSemMarca.Error())
	}
	if err != nil {
		a.log.Warn("publicar", "erro", semNome(err))
		return falha(protocolo.PastaNaoGravavel, "não foi possível gravar o arquivo")
	}
	info, err := root.Lstat(final)
	if err != nil {
		return falha(protocolo.ErroGenerico, "o arquivo gravado não foi encontrado")
	}
	partes[len(partes)-1] = final
	sinalizar(a.pista)
	return protocolo.Resultado{OK: true, Dados: &protocolo.DadosResultado{
		Tamanho: d.Tamanho, SHA256: d.SHA256, ModificadoEm: indice.Instante(info.ModTime().UnixMilli()), Chave: chaveDe(partes), Situacao: situacao,
	}}
}

// modoDosArquivos: o arquivo novo segue a leitura e a escrita de grupo da pasta em que nasce,
// nunca com escrita para todos.
func modoDosArquivos(pasta *os.Root) (fs.FileMode, error) {
	info, err := pasta.Stat(".")
	if err != nil {
		return 0, err
	}
	return info.Mode().Perm()&0o664 | 0o600, nil
}

var errNaoConfere = errors.New("conteúdo diferente do pedido")

// Os testes trocam, para ensaiar um disco que não guarda a marca.
var marcarDaInternet = sistema.MarcarDaInternet

var errSemMarca = errors.New("o disco dessa pasta não guarda a marca de origem: arquivo .doc, .xls ou .rtf não é gravado nela")

// rodaMacro: os formatos antigos do Office, que sem a marca abrem direto, com macro.
func rodaMacro(nome string) bool {
	switch strings.ToLower(filepath.Ext(nome)) {
	case ".doc", ".xls", ".rtf":
		return true
	}
	return false
}

func hashDe(root *os.Root, caminho string) (string, bool) {
	info, err := root.Lstat(caminho)
	if err != nil || !info.Mode().IsRegular() {
		return "", false
	}
	f, err := root.Open(caminho)
	if err != nil {
		return "", false
	}
	defer f.Close()
	h := sha256.New()
	if _, err := io.Copy(h, f); err != nil {
		return "", false
	}
	return hex.EncodeToString(h.Sum(nil)), true
}

// publicar dá o nome final sem sobrescrever: link (atômico, falha se existir) ou, onde o sistema
// de arquivos não tem link, criação exclusiva. `root` é a própria pasta de destino.
func publicar(root *os.Root, temporario, nome, soma string, modo fs.FileMode) (string, string, error) {
	ext := filepath.Ext(nome)
	base := strings.TrimSuffix(nome, ext)
	for i := 1; i <= 50; i++ {
		candidato, situacao := nome, "criado"
		if i > 1 {
			candidato, situacao = fmt.Sprintf("%s (%d)%s", base, i, ext), "com_sufixo"
		}
		if _, err := root.Lstat(candidato); err == nil {
			// Mesmo conteúdo: o pedido já tinha sido atendido (repetir é seguro).
			if h, ok := hashDe(root, candidato); ok && h == soma {
				return candidato, "ja_existia", nil
			}
			continue
		}
		err := root.Link(temporario, candidato)
		if err != nil && !errors.Is(err, fs.ErrExist) {
			err = copiarExclusivo(root, temporario, candidato, modo)
		}
		if errors.Is(err, fs.ErrExist) {
			continue
		}
		if err != nil {
			return "", "", err
		}
		return candidato, situacao, nil
	}
	return "", "", errors.New("há arquivos demais com este nome")
}

func copiarExclusivo(root *os.Root, de, para string, modo fs.FileMode) error {
	o, err := root.Open(de)
	if err != nil {
		return err
	}
	defer o.Close()
	d, err := root.OpenFile(para, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return err
	}
	if err = d.Chmod(modo); err != nil && runtime.GOOS == "windows" {
		err = nil
	}
	if err == nil {
		_, err = io.Copy(d, o)
	}
	if err == nil {
		err = d.Sync()
	}
	if errF := d.Close(); err == nil {
		err = errF
	}
	// A cópia é um arquivo novo: a marca do temporário não veio junto.
	if err == nil && marcarDaInternet(root, para) != nil && rodaMacro(para) {
		err = errSemMarca
	}
	if err != nil {
		_ = root.Remove(para)
		return err
	}
	return nil
}
