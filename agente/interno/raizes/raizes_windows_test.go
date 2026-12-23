package raizes

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
)

// Junção não precisa de privilégio para ser criada: é o atalho que um usuário comum consegue
// pôr dentro do compartilhamento.
func juncao(t *testing.T, nome, alvo string) {
	t.Helper()
	if saida, err := exec.Command("cmd", "/c", "mklink", "/J", nome, alvo).CombinedOutput(); err != nil {
		t.Fatalf("mklink: %v: %s", err, saida)
	}
}

func TestJuncaoNaoSaiDaPasta(t *testing.T) {
	base := t.TempDir()
	pasta, fora := filepath.Join(base, "contab"), filepath.Join(base, "fora")
	for _, d := range []string{pasta, fora} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(fora, "segredo.txt"), []byte("fora"), 0o644); err != nil {
		t.Fatal(err)
	}
	juncao(t, filepath.Join(pasta, "atalho"), fora)
	declarada, err := Declarar(pasta, "")
	if err != nil {
		t.Fatal(err)
	}
	r, err := Abrir("r1", pasta, Politica{Permitidas: []string{declarada}})
	if err != nil {
		t.Fatal(err)
	}
	defer r.Fechar()
	if f, _, err := r.AbrirArquivo("atalho/segredo.txt"); err == nil {
		f.Close()
		t.Fatal("abriu através da junção")
	}
	if _, err := r.CriarPasta([]string{"atalho", "x"}); err == nil {
		t.Fatal("criou pasta através da junção")
	}

	// A própria raiz como junção: vale a política sobre o destino.
	permitida := filepath.Join(base, "permitida")
	if err := os.MkdirAll(permitida, 0o755); err != nil {
		t.Fatal(err)
	}
	juncao(t, filepath.Join(permitida, "escapa"), fora)
	juncao(t, filepath.Join(permitida, "sistema"), os.Getenv("ProgramData"))
	real, err := Declarar(permitida, "")
	if err != nil {
		t.Fatal(err)
	}
	pol := Politica{Permitidas: []string{real}}
	for _, p := range []string{filepath.Join(permitida, "escapa"), filepath.Join(permitida, "sistema")} {
		if _, err := pol.Conferir(p); !errors.Is(err, ErrRecusada) {
			t.Errorf("%s devia ser recusada: %v", p, err)
		}
	}
	if _, err := Declarar(filepath.Join(permitida, "sistema"), ""); !errors.Is(err, ErrRecusada) {
		t.Errorf("junção para pasta do sistema: %v", err)
	}
}
