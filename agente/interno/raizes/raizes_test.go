//go:build !windows

package raizes

import (
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/aphesist/heild/agente/interno/sistema"
)

func escrever(t *testing.T, caminho, texto string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(caminho), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(caminho, []byte(texto), 0o644); err != nil {
		t.Fatal(err)
	}
}

// so é a política de uma máquina que declarou estas pastas.
func so(t *testing.T, pastas ...string) Politica {
	t.Helper()
	var p Politica
	for _, d := range pastas {
		real, err := Declarar(d, "")
		if err != nil {
			t.Fatal(err)
		}
		p.Permitidas = append(p.Permitidas, real)
	}
	return p
}

func TestNaoSaiDaPasta(t *testing.T) {
	base := t.TempDir()
	pasta, fora := filepath.Join(base, "contab"), filepath.Join(base, "fora")
	escrever(t, filepath.Join(pasta, "sub", "ok.pdf"), "dentro")
	escrever(t, filepath.Join(fora, "segredo.txt"), "fora")
	// Link de arquivo para fora, link de pasta para fora e link para dentro: nenhum é seguido.
	for alvo, nome := range map[string]string{
		filepath.Join(fora, "segredo.txt"): "atalho.txt", fora: "atalho-pasta", "../fora": "relativo", filepath.Join(pasta, "sub"): "de-dentro",
	} {
		if err := os.Symlink(alvo, filepath.Join(pasta, nome)); err != nil {
			t.Fatal(err)
		}
	}
	r, err := Abrir("r1", pasta, so(t, pasta))
	if err != nil {
		t.Fatal(err)
	}
	defer r.Fechar()

	for _, chave := range []string{
		"../fora/segredo.txt", "sub/../../fora/segredo.txt", "/etc/passwd", "atalho.txt", "atalho-pasta/segredo.txt",
		"relativo/segredo.txt", "de-dentro/ok.pdf", "sub", "", ".", "sub/./ok.pdf", "sub//ok.pdf", "a\x00b",
		Segmento("..") + "/x", "~b64~Li4/segredo.txt", "~b64~Li4vZm9yYQ/segredo.txt",
	} {
		f, _, err := r.AbrirArquivo(chave)
		if err == nil {
			b, _ := io.ReadAll(f)
			f.Close()
			t.Errorf("%q abriu (%q); devia recusar", chave, b)
		}
	}
	f, _, err := r.AbrirArquivo("sub/ok.pdf")
	if err != nil {
		t.Fatal(err)
	}
	f.Close()
	if _, err := r.CriarPasta([]string{"atalho-pasta", "x"}); !errors.Is(err, ErrFora) {
		t.Errorf("criar pasta através de link: %v", err)
	}
}

func TestPoliticaRecusaPastas(t *testing.T) {
	base := t.TempDir()
	dados := filepath.Join(base, "dados")
	permitida := filepath.Join(base, "permitida")
	for _, d := range []string{dados, filepath.Join(permitida, "clientes"), filepath.Join(base, "outra")} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	atalho := filepath.Join(base, "atalho-etc")
	if err := os.Symlink("/etc", atalho); err != nil {
		t.Fatal(err)
	}
	pol := Politica{PastaDeDados: dados}
	// Sem pasta declarada na máquina, nada é aceito.
	if _, err := pol.Conferir(permitida); !errors.Is(err, ErrRecusada) {
		t.Errorf("sem lista: %v", err)
	}
	for _, p := range []string{"/", "/etc", "/etc/ssl", "/var", "/var/lib/x", "relativa", dados, base, atalho, filepath.Join(base, "nao-existe")} {
		if _, err := Declarar(p, dados); !errors.Is(err, ErrRecusada) {
			t.Errorf("declarar %s devia ser recusado: %v", p, err)
		}
	}
	real, err := Declarar(permitida, dados)
	if err != nil {
		t.Fatal(err)
	}
	// Mesmo declaradas, as pastas do sistema e a do agente continuam fora.
	idDe := func(p string) Permitida {
		id, _ := sistema.IdentidadeDaPasta(p)
		return Permitida{p, id}
	}
	pol.Permitidas = []Permitida{real, idDe("/etc"), idDe(dados)}
	for _, p := range []string{"/etc", dados, filepath.Join(base, "outra"), base} {
		if _, err := pol.Conferir(p); !errors.Is(err, ErrRecusada) {
			t.Errorf("%s devia ser recusada: %v", p, err)
		}
	}
	if _, err := pol.Conferir(filepath.Join(permitida, "clientes")); err != nil {
		t.Error(err)
	}
	// Trocar a pasta declarada por um link não leva a permissão junto.
	if err := os.Rename(permitida, permitida+"-antes"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(base, "outra"), permitida); err != nil {
		t.Fatal(err)
	}
	if _, err := pol.Conferir(permitida); !errors.Is(err, ErrRecusada) {
		t.Errorf("link no lugar da permitida: %v", err)
	}
}

func TestNomesQueNaoSaoUTF8(t *testing.T) {
	nome := "relat\xf3rio.pdf" // Latin-1, comum em compartilhamento antigo
	seg := Segmento(nome)
	if !strings.HasPrefix(seg, "~b64~") {
		t.Fatal(seg)
	}
	partes, err := Partes("pasta/" + seg)
	if err != nil || partes[1] != nome {
		t.Fatalf("%q %v", partes, err)
	}
	if got := Exibir("pasta/" + seg); got != "pasta/relat\uFFFDrio.pdf" {
		t.Fatal(got)
	}
	// Um nome que imita a marca também volta igual.
	if p, err := Partes(Segmento("~b64~abc")); err != nil || p[0] != "~b64~abc" {
		t.Fatal(p, err)
	}
}

func TestPermissaoEDaPastaENaoDoTexto(t *testing.T) {
	base := t.TempDir()
	pasta := filepath.Join(base, "contab")
	if err := os.Mkdir(pasta, 0o755); err != nil {
		t.Fatal(err)
	}
	declarada, err := Declarar(pasta, "")
	if err != nil {
		t.Fatal(err)
	}
	pol := Politica{Permitidas: []Permitida{declarada}}
	if _, err := pol.Conferir(pasta); err != nil {
		t.Fatal(err)
	}
	// Outro disco ou outra pasta no mesmo lugar não herda a permissão.
	if err := os.Rename(pasta, pasta+"-antes"); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(pasta, 0o755); err != nil {
		t.Fatal(err)
	}
	if _, err := pol.Conferir(pasta); !errors.Is(err, ErrRecusada) || !strings.Contains(err.Error(), "trocada") {
		t.Fatalf("pasta trocada: %v", err)
	}
	// A lista antiga (só texto) é lida, mas não vale.
	var antiga []Permitida
	texto, _ := json.Marshal([]string{pasta})
	if err := json.Unmarshal(texto, &antiga); err != nil || antiga[0].Caminho != pasta || antiga[0].Declarada() {
		t.Fatal(antiga, err)
	}
	if _, err := (Politica{Permitidas: antiga}).Conferir(pasta); !errors.Is(err, ErrRecusada) {
		t.Fatal(err)
	}
}

// Troca por link entre a conferência e a abertura: nem lê nem grava fora.
func TestCorridaComLink(t *testing.T) {
	base := t.TempDir()
	pasta, fora := filepath.Join(base, "contab"), filepath.Join(base, "fora")
	for _, d := range []string{filepath.Join(pasta, "Heild", "a"), fora} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	for c, texto := range map[string]string{filepath.Join(pasta, "doc.txt"): "dentro", filepath.Join(pasta, "outro.txt"): "outro", filepath.Join(fora, "segredo"): "fora"} {
		if err := os.WriteFile(c, []byte(texto), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	declarada, err := Declarar(pasta, "")
	if err != nil {
		t.Fatal(err)
	}
	r, err := Abrir("r1", pasta, Politica{Permitidas: []Permitida{declarada}})
	if err != nil {
		t.Fatal(err)
	}
	defer r.Fechar()
	trocarPorLink := func(nome, alvo string) {
		if err := os.RemoveAll(nome); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(alvo, nome); err != nil {
			t.Skip("sem permissão para criar link")
		}
	}
	for _, alvo := range []string{filepath.Join(fora, "segredo"), "outro.txt"} {
		doc := filepath.Join(pasta, "doc.txt")
		_ = os.Remove(doc)
		if err := os.WriteFile(doc, []byte("dentro"), 0o644); err != nil {
			t.Fatal(err)
		}
		r.aoConferir = func(string) { trocarPorLink(doc, alvo) }
		if f, _, err := r.AbrirArquivo("doc.txt"); err == nil {
			f.Close()
			t.Fatal("abriu o que o link posto no meio aponta:", alvo)
		}
	}
	for _, alvo := range []string{fora, "."} {
		sub := filepath.Join(pasta, "Heild", "a")
		_ = os.Remove(sub)
		r.aoConferir = func(string) { trocarPorLink(sub, alvo) }
		if p, err := r.AbrirPasta([]string{"Heild", "a"}); err == nil {
			p.Close()
			t.Fatal("abriu para gravar através do link posto no meio:", alvo)
		}
	}
	r.aoConferir = nil
	if _, err := os.Stat(filepath.Join(fora, "a")); err == nil {
		t.Fatal("criou fora")
	}
}

func TestNomesQueSeGravam(t *testing.T) {
	for _, n := range []string{"nota.pdf", "NF 123 - Padaria S.A. 03.2026.xml", "extrato.ofx", "guia.PDF", "relatório.docx"} {
		if !NomeGravavel(n, true) {
			t.Error("devia aceitar", n)
		}
	}
	for _, n := range []string{"a.url", "a.scf", "a.lnk", "a.library-ms", "a.exe", "a.hta", "a.pdf.exe", "a.exe.pdf", "a.lnk .pdf", "sem-extensao", ".pdf.", "a.pdf ", "a.url.", "desktop.ini",
		"a\u202Efdp.pdf", "a\n.pdf", "a\x00.pdf", "a:b.pdf", "a*.pdf", "pdf"} {
		if NomeGravavel(n, true) {
			t.Errorf("devia recusar %q", n)
		}
	}
	if !NomeGravavel("Padaria S.A", false) || NomeGravavel("x\u2066", false) || NomeGravavel("x.", false) {
		t.Error("nomes de pasta")
	}
	// Nome com caractere de direção já existente no disco não chega à tela como está.
	seg := Segmento("a\u202Efdp.exe")
	if !strings.HasPrefix(seg, "~b64~") || Exibir(seg) != "a\uFFFDfdp.exe" {
		t.Error(seg, Exibir(seg))
	}
}

func TestCaminhoDeRedeParaAPropriaMaquina(t *testing.T) {
	meus := []string{"SERVIDOR.escritorio.local", "SERVIDOR", "192.168.0.10"}
	for c, volta := range map[string]bool{
		`\\localhost\c$\Windows`: true, `\\127.0.0.1\dados`: true, `\\servidor\dados`: true, `//Servidor./dados`: true,
		`\\192.168.0.10\dados`: true, `\\nas\c$`: true, `\\?\C:\Windows`: true, `\\servidor.outra.rede\dados`: true,
		`\\nas\contabilidade`: false, `D:\Contabilidade`: false, `\\192.168.0.20\dados`: false,
	} {
		if uncParaSi(c, meus) != volta {
			t.Error(c, "esperado", volta)
		}
	}
}
