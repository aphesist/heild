package indice

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"testing/iotest"
	"time"

	"github.com/aphesist/heild/agente/interno/limites"
	"github.com/aphesist/heild/agente/interno/protocolo"
	"github.com/aphesist/heild/agente/interno/raizes"
)

type banco struct {
	t     *testing.T
	pasta string
	dados string
	ix    *Indice
	v     *Varredor
	raiz  *raizes.Raiz
}

func novoBanco(t *testing.T) *banco {
	t.Helper()
	b := &banco{t: t, pasta: t.TempDir(), dados: t.TempDir()}
	b.abrir()
	declarada, err := raizes.Declarar(b.pasta, b.dados)
	if err != nil {
		t.Fatal(err)
	}
	r, err := raizes.Abrir("r1", b.pasta, raizes.Politica{PastaDeDados: b.dados, Permitidas: []raizes.Permitida{declarada}})
	if err != nil {
		t.Fatal(err)
	}
	b.raiz = r
	t.Cleanup(func() { r.Fechar(); b.ix.Fechar() })
	return b
}

func (b *banco) abrir() {
	ix, err := Abrir(b.dados, "d1")
	if err != nil {
		b.t.Fatal(err)
	}
	n := 0
	b.ix = ix
	b.v = &Varredor{Indice: ix, Disco: limites.NovaBanda(0), NovoID: func() string { n++; return fmt.Sprintf("v%d", n) }}
}

func (b *banco) escrever(caminho, texto string) {
	b.t.Helper()
	p := filepath.Join(b.pasta, caminho)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		b.t.Fatal(err)
	}
	if err := os.WriteFile(p, []byte(texto), 0o644); err != nil {
		b.t.Fatal(err)
	}
}

func (b *banco) varrer() Resumo {
	b.t.Helper()
	r, err := b.v.Varrer(context.Background(), b.raiz)
	if err != nil {
		b.t.Fatal(err)
	}
	return r
}

// esvaziar devolve tudo o que está na fila, na ordem, e confirma.
func (b *banco) esvaziar() (itens []protocolo.Item, finais int) {
	b.t.Helper()
	for {
		lote, fim, err := b.ix.Lote()
		if err != nil {
			b.t.Fatal(err)
		}
		if fim == nil {
			return
		}
		if len(lote.Itens) > protocolo.ItensPorLote {
			b.t.Fatalf("lote com %d itens", len(lote.Itens))
		}
		itens = append(itens, lote.Itens...)
		if lote.Varredura != nil && lote.Varredura.Final {
			finais++
		}
		if err := b.ix.Confirmar(fim); err != nil {
			b.t.Fatal(err)
		}
	}
}

func resumo(itens []protocolo.Item) string {
	var s []string
	for _, i := range itens {
		x := i.Tipo + ":" + i.Chave
		if i.De != "" {
			x += "<" + i.De
		}
		s = append(s, x)
	}
	return strings.Join(s, " ")
}

func TestPrimeiraVarreduraEMudancas(t *testing.T) {
	b := novoBanco(t)
	b.escrever("Cliente Ação/2026/nota fiscal nº 1.xml", "<nfe/>")
	b.escrever("balancete.pdf", "v1")
	b.escrever("~$aberto.docx", "temporario")
	b.escrever("lixo.tmp", "x")
	b.escrever("Thumbs.db", "x")
	longo := strings.Repeat("pasta com nome comprido/", 30) + strings.Repeat("a", 200) + ".pdf"
	b.escrever(longo, "longe")
	if err := os.Symlink("/etc/hostname", filepath.Join(b.pasta, "link")); err != nil && runtime.GOOS != "windows" {
		t.Fatal(err)
	}

	b.varrer()
	itens, finais := b.esvaziar()
	if len(itens) != 3 || finais != 1 {
		t.Fatalf("esperava 3 arquivos e 1 fim de varredura: %d, %d: %s", len(itens), finais, resumo(itens))
	}
	for _, i := range itens {
		if i.Chave == "balancete.pdf" {
			soma := sha256.Sum256([]byte("v1"))
			if *i.SHA256 != hex.EncodeToString(soma[:]) || *i.Tamanho != 2 {
				t.Fatalf("%+v", i)
			}
		}
	}

	// Sem mudança, nada vai.
	b.varrer()
	if itens, finais := b.esvaziar(); len(itens) != 0 || finais != 0 {
		t.Fatal(resumo(itens), finais)
	}

	// Alterado, movido e removido.
	time.Sleep(20 * time.Millisecond)
	b.escrever("balancete.pdf", "versao dois")
	de := "Cliente Ação/2026/nota fiscal nº 1.xml"
	if err := os.MkdirAll(filepath.Join(b.pasta, "arquivo"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(filepath.Join(b.pasta, de), filepath.Join(b.pasta, "arquivo", "nota.xml")); err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(filepath.Join(b.pasta, longo)); err != nil {
		t.Fatal(err)
	}
	r := b.varrer()
	itens, _ = b.esvaziar()
	want := []string{"arquivo:balancete.pdf", "movido:arquivo/nota.xml<" + de, "removido:" + longo}
	if got := resumo(itens); got != strings.Join(want, " ") {
		t.Fatalf("got %s", got)
	}
	if r.Movidos != 1 || r.Removidos != 1 {
		t.Fatalf("%+v", r)
	}
}

func TestPastaSemAcessoNaoViraRemocao(t *testing.T) {
	if runtime.GOOS == "windows" || os.Geteuid() == 0 {
		t.Skip("root lê qualquer pasta")
	}
	b := novoBanco(t)
	b.escrever("fechada/a.pdf", "a")
	b.varrer()
	b.esvaziar()
	fechada := filepath.Join(b.pasta, "fechada")
	if err := os.Chmod(fechada, 0); err != nil {
		t.Fatal(err)
	}
	defer os.Chmod(fechada, 0o755)
	r := b.varrer()
	if itens, _ := b.esvaziar(); len(itens) != 0 || len(r.PastasSemAcesso) != 1 {
		t.Fatal(resumo(itens), r)
	}
}

func TestPastaDesmontadaNaoViraRemocaoEmMassa(t *testing.T) {
	b := novoBanco(t)
	for i := range 30 {
		b.escrever(fmt.Sprintf("d/%d.pdf", i), "x")
	}
	b.varrer()
	b.esvaziar()
	if err := os.RemoveAll(filepath.Join(b.pasta, "d")); err != nil {
		t.Fatal(err)
	}
	if _, err := b.v.Varrer(context.Background(), b.raiz); !errors.Is(err, ErrVazia) {
		t.Fatal(err)
	}
	if itens, _ := b.esvaziar(); len(itens) != 0 {
		t.Fatal(resumo(itens))
	}
}

func TestArquivoQueMudaDuranteALeitura(t *testing.T) {
	b := novoBanco(t)
	b.escrever("vivo.log", "começo")
	b.escrever("parado.pdf", "ok")
	mudancas := 0
	b.v.aoLer = func(chave string) {
		if chave == "vivo.log" {
			mudancas++
			b.escrever("vivo.log", strings.Repeat("x", mudancas*10))
		}
	}
	r := b.varrer()
	itens, _ := b.esvaziar()
	// O que não para de mudar entra sem hash, para ser lido depois.
	if resumo(itens) != "arquivo:parado.pdf arquivo:vivo.log" || r.Adiados != 1 || mudancas != tentativas {
		t.Fatal(resumo(itens), r, mudancas)
	}
	for _, it := range itens {
		if (it.SHA256 == nil) != (it.Chave == "vivo.log") {
			t.Fatal("hash de arquivo instável", it.Chave)
		}
	}
	// Quando para de mudar, entra inteiro.
	b.v.aoLer = nil
	b.varrer()
	itens, _ = b.esvaziar()
	if resumo(itens) != "arquivo:vivo.log" || *itens[0].Tamanho != int64(tentativas*10) {
		t.Fatal(resumo(itens))
	}
}

func TestRetomaDepoisDeQueda(t *testing.T) {
	b := novoBanco(t)
	for i := range 1200 {
		b.escrever(fmt.Sprintf("c%02d/doc-%04d.pdf", i%20, i), fmt.Sprint(i))
	}
	// A varredura é interrompida no meio (serviço parado, energia).
	ctx, cancelar := context.WithCancel(context.Background())
	lidos := 0
	b.v.aoLer = func(string) {
		lidos++
		if lidos == 700 {
			cancelar()
		}
	}
	if _, err := b.v.Varrer(ctx, b.raiz); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
	lote, _, _ := b.ix.Lote()
	if lote.Varredura == nil || lote.Varredura.Final {
		t.Fatalf("%+v", lote.Varredura)
	}
	id := lote.Varredura.ID
	b.ix.Fechar()
	b.abrir()
	b.v.NovoID = func() string { return "outro" }
	b.varrer()
	lote, _, _ = b.ix.Lote()
	if lote.Varredura.ID != id {
		t.Fatalf("a varredura retomada usa o mesmo id: %s != %s", lote.Varredura.ID, id)
	}
	itens, finais := b.esvaziar()
	chaves := map[string]int{}
	for _, i := range itens {
		chaves[i.Chave]++
	}
	if len(chaves) != 1200 || len(itens) != 1200 || finais != 1 {
		t.Fatalf("%d chaves, %d itens, %d fins", len(chaves), len(itens), finais)
	}
}

func TestEsquecerRaiz(t *testing.T) {
	b := novoBanco(t)
	b.escrever("a.pdf", "a")
	b.varrer()
	if err := b.ix.Esquecer(map[string]bool{}); err != nil {
		t.Fatal(err)
	}
	a, _, f, err := b.ix.Totais()
	if err != nil || a != 0 || f != 0 {
		t.Fatal(a, f, err)
	}
}

func TestDiscoQueSumiuNaoViraRemocao(t *testing.T) {
	b := novoBanco(t)
	for i := range 10 {
		b.escrever(fmt.Sprintf("d/%d.pdf", i), "x")
	}
	b.varrer()
	b.esvaziar()
	// Como num disco desmontado: o que se conhecia estava noutro volume, e no lugar ficou a
	// pasta do ponto de montagem com outra coisa dentro.
	regs, _ := b.ix.Registros("r1")
	m := Mudancas{Gravar: map[string]Registro{}}
	for k, r := range regs {
		r.Volume += 1000
		m.Gravar[k] = r
	}
	if err := b.ix.Aplicar("r1", m); err != nil {
		t.Fatal(err)
	}
	if err := os.RemoveAll(filepath.Join(b.pasta, "d")); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(b.pasta, "lost+found"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := b.v.Varrer(context.Background(), b.raiz); !errors.Is(err, ErrOutroVolume) {
		t.Fatal(err)
	}
	if itens, _ := b.esvaziar(); len(itens) != 0 {
		t.Fatal(resumo(itens))
	}
}

func TestPastaQueCaiNoMeioNaoViraRemocao(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("o Windows não deixa renomear uma pasta com arquivo aberto")
	}
	b := novoBanco(t)
	b.escrever("a/1.pdf", "x")
	b.escrever("b/2.pdf", "y")
	b.varrer()
	b.esvaziar()
	b.escrever("a/novo.pdf", "z")
	b.v.aoLer = func(string) {
		if err := os.Rename(b.pasta, b.pasta+"-caiu"); err != nil {
			t.Fatal(err)
		}
		b.v.aoLer = nil
	}
	t.Cleanup(func() { os.RemoveAll(b.pasta + "-caiu") })
	if _, err := b.v.Varrer(context.Background(), b.raiz); !errors.Is(err, ErrIndisponivel) {
		t.Fatal(err)
	}
	itens, _ := b.esvaziar()
	for _, i := range itens {
		if i.Tipo == "removido" {
			t.Fatal(resumo(itens))
		}
	}
}

func TestLoteNaoRepeteCaminho(t *testing.T) {
	b := novoBanco(t)
	b.escrever("scan001.pdf", "nota")
	b.varrer()
	// Sem rede: renomeado antes de o primeiro lote sair.
	if err := os.Rename(filepath.Join(b.pasta, "scan001.pdf"), filepath.Join(b.pasta, "NF 1.pdf")); err != nil {
		t.Fatal(err)
	}
	b.varrer()
	lote, fim, err := b.ix.Lote()
	if err != nil || resumo(lote.Itens) != "arquivo:scan001.pdf" {
		t.Fatal(resumo(lote.Itens), err)
	}
	if err := b.ix.Confirmar(fim); err != nil {
		t.Fatal(err)
	}
	itens, _ := b.esvaziar()
	if resumo(itens) != "movido:NF 1.pdf<scan001.pdf" {
		t.Fatal(resumo(itens))
	}
}

func TestAdiaArquivoFrescoEEspacaOInstavel(t *testing.T) {
	b := novoBanco(t)
	b.v.Assentar = time.Hour
	b.escrever("fresco.pdf", "acabou de chegar")
	lidos := 0
	b.v.aoLer = func(string) { lidos++ }
	r := b.varrer()
	itens, _ := b.esvaziar()
	if lidos != 0 || r.Adiados != 1 || len(itens) != 1 || itens[0].SHA256 != nil {
		t.Fatal("arquivo recente não é lido", lidos, r, resumo(itens))
	}
	// Sem mudança, nada a reenviar.
	b.varrer()
	if itens, _ := b.esvaziar(); len(itens) != 0 {
		t.Fatal(resumo(itens))
	}
	// Assentado, ganha o hash.
	antigo := time.Now().Add(-2 * time.Hour)
	if err := os.Chtimes(filepath.Join(b.pasta, "fresco.pdf"), antigo, antigo); err != nil {
		t.Fatal(err)
	}
	b.varrer()
	if itens, _ := b.esvaziar(); len(itens) != 1 || itens[0].SHA256 == nil || lidos != 1 {
		t.Fatal(resumo(itens), lidos)
	}

	// Um que muda a cada leitura deixa de ser lido por um tempo depois da segunda falha.
	b.v.Assentar = 0
	b.escrever("vivo.log", "x")
	lidos = 0
	n := 1
	b.v.aoLer = func(chave string) {
		if chave == "vivo.log" {
			lidos++
			n++
			b.escrever("vivo.log", strings.Repeat("x", n))
		}
	}
	for range 5 {
		b.varrer()
		n++
		b.escrever("vivo.log", strings.Repeat("x", n))
	}
	if lidos != 2*tentativas {
		t.Fatal("leituras de um arquivo instável em cinco varreduras:", lidos)
	}
}

func TestPrazosDeLeitura(t *testing.T) {
	b := novoBanco(t)
	b.v.MaximoHash = 8
	b.escrever("grande.pdf", "mais de oito bytes")
	b.escrever("a.pdf", "a")
	b.escrever("b.pdf", "b")
	b.v.PrazoHash = time.Nanosecond
	r := b.varrer()
	itens, _ := b.esvaziar()
	com := 0
	for _, it := range itens {
		if it.SHA256 != nil {
			com++
		}
	}
	// Só o primeiro é lido: o tempo da varredura acabou. O grande nunca é.
	if len(itens) != 3 || com != 1 || r.Adiados != 1 {
		t.Fatal(resumo(itens), com, r)
	}
	// O temporizador do Windows é grosso: a leitura é segurada por bem mais que o prazo.
	b.v.PrazoHash, b.v.PrazoArquivo = 0, 20*time.Millisecond
	b.v.aoLer = func(string) { time.Sleep(200 * time.Millisecond) }
	b.escrever("c.pdf", "c")
	b.varrer()
	for _, it := range func() []protocolo.Item { i, _ := b.esvaziar(); return i }() {
		if it.SHA256 != nil {
			t.Fatal("o prazo por arquivo venceu e ainda assim há hash", it.Chave)
		}
	}
}

// Um arquivo com um trecho que não se lê não é relido inteiro a cada varredura.
func TestErroDeLeituraEspacaAsTentativas(t *testing.T) {
	b := novoBanco(t)
	b.escrever("travado.mdf", "um banco de dados")
	leituras := 0
	b.v.trocarLeitor = func(_ string, r io.Reader) io.Reader {
		leituras++
		return io.MultiReader(io.LimitReader(r, 5), iotest.ErrReader(errors.New("erro de E/S")))
	}
	r := b.varrer()
	itens, _ := b.esvaziar()
	if r.Adiados != 1 || len(itens) != 1 || itens[0].SHA256 != nil {
		t.Fatal(resumo(itens), r)
	}
	for range 5 {
		b.varrer()
	}
	if leituras != 2 {
		t.Fatal("leituras em seis varreduras:", leituras)
	}
}
