//go:build !windows

package supervisor

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/aphesist/heild/agente/interno/atualizacao"
	"github.com/aphesist/heild/agente/interno/versao"
)

// Os "agentes" do teste são roteiros: o que importa é o que o supervisor faz com eles.
// Como o agente, saem quando a entrada fecha.
const deP = "#!/bin/sh\nexec cat >/dev/null\n"

func publicar(t *testing.T, dados, v, programa string, privada ed25519.PrivateKey) {
	t.Helper()
	dir := filepath.Join(atualizacao.Pasta(dados), v)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	soma := sha256.Sum256([]byte(programa))
	m, _ := json.Marshal(atualizacao.Manifesto{Versao: v, Canal: "estavel", Binarios: map[string]atualizacao.Binario{atualizacao.Plataforma(): {Arquivo: "agente-heild", Tamanho: int64(len(programa)), SHA256: hex.EncodeToString(soma[:])}}})
	for nome, b := range map[string][]byte{atualizacao.Programa(): []byte(programa), "manifesto.json": m, "manifesto.sig": []byte(base64.RawURLEncoding.EncodeToString(ed25519.Sign(privada, m)))} {
		if err := os.WriteFile(filepath.Join(dir, nome), b, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := atualizacao.Marcar(dados, "pendente", v); err != nil {
		t.Fatal(err)
	}
}

func rodar(t *testing.T, programa string) (dados string, estado string, recusada bool) {
	t.Helper()
	publica, privada, _ := ed25519.GenerateKey(rand.Reader)
	antes := versao.ChaveAtualizacao
	versao.ChaveAtualizacao = base64.RawURLEncoding.EncodeToString(publica)
	defer func() { versao.ChaveAtualizacao = antes }()
	dados = t.TempDir()
	proprio := filepath.Join(dados, "instalado")
	if err := os.WriteFile(proprio, []byte(deP), 0o755); err != nil {
		t.Fatal(err)
	}
	publicar(t, dados, "9.0.0", programa, privada)
	s := &Supervisor{Dados: dados, Log: slog.New(slog.NewTextHandler(io.Discard, nil)), Proprio: proprio, PrazoSaude: time.Second, Espera: 10 * time.Millisecond}
	ctx, parar := context.WithTimeout(context.Background(), 3*time.Second)
	defer parar()
	if err := s.Rodar(ctx); err != nil {
		t.Fatal(err)
	}
	if e := atualizacao.Estado(dados); e != nil {
		estado = e.Estado
	}
	b, _ := os.ReadFile(filepath.Join(atualizacao.Pasta(dados), "recusadas"))
	return dados, estado, len(b) > 0
}

func TestVersaoNova(t *testing.T) {
	sobe := "#!/bin/sh\necho ok > \"$HEILD_AGENTE_SAUDE\"\n"
	for nome, c := range map[string]struct {
		programa, estado string
		recusada         bool
		atual            string
	}{
		"conecta":                 {sobe + "exec cat >/dev/null\n", "aplicada", false, "9.0.0"},
		"para antes de conectar":  {"#!/bin/sh\nexit 3\n", "revertida", true, ""},
		"não conecta no prazo":    {deP, "revertida", false, ""},
		"conecta e depois só cai": {"#!/bin/sh\n[ -n \"$HEILD_AGENTE_SAUDE\" ] && { echo ok > \"$HEILD_AGENTE_SAUDE\"; sleep 1; }\nexit 3\n", "revertida", true, ""},
	} {
		t.Run(nome, func(t *testing.T) {
			dados, estado, recusada := rodar(t, c.programa)
			if estado != c.estado || recusada != c.recusada || atualizacao.Ler(dados, "atual") != c.atual || atualizacao.Ler(dados, "pendente") != "" {
				t.Fatalf("estado=%q recusada=%v atual=%q", estado, recusada, atualizacao.Ler(dados, "atual"))
			}
		})
	}
}
