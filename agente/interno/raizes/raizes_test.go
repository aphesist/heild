//go:build !windows

package raizes

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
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
	pol.Permitidas = []string{real, "/etc", dados}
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
