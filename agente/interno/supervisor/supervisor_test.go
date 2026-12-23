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
const deP = "#!/bin/sh\necho ok > \"$HEILD_AGENTE_BATIDA\"\nexec cat >/dev/null\n"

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
	return rodarCom(t, programa, time.Minute, 3*time.Second)
}

func rodarCom(t *testing.T, programa string, batida, duracao time.Duration) (dados string, estado string, recusada bool) {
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
	s := &Supervisor{Dados: dados, Log: slog.New(slog.NewTextHandler(io.Discard, nil)), Proprio: proprio, PrazoSaude: time.Second, Espera: 10 * time.Millisecond, PrazoBatida: batida}
	ctx, parar := context.WithTimeout(context.Background(), duracao)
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

func TestNaoConectarNoPrazoNaoRepeteParaSempre(t *testing.T) {
	dados := t.TempDir()
	agora := time.Now()
	for vez := 1; vez <= atualizacao.PrazosParaRecusar; vez++ {
		if !atualizacao.Aceitavel(dados, "9.0.0", agora) {
			t.Fatal("deveria aceitar na vez", vez)
		}
		if err := os.MkdirAll(atualizacao.Pasta(dados), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := atualizacao.Adiar(dados, "9.0.0", agora); err != nil {
			t.Fatal(err)
		}
		if atualizacao.Aceitavel(dados, "9.0.0", agora.Add(time.Hour)) {
			t.Fatal("tentou de novo cedo demais na vez", vez)
		}
		agora = agora.Add(30 * 24 * time.Hour)
	}
	if atualizacao.Aceitavel(dados, "9.0.0", agora) {
		t.Fatal("a versão que nunca conecta continua sendo baixada")
	}
	// E o supervisor registra o adiamento quando o prazo vence.
	d, _, _ := rodar(t, deP)
	if atualizacao.Aceitavel(d, "9.0.0", time.Now()) {
		t.Fatal("o prazo vencido não adiou a versão")
	}
}

func TestAgenteTravadoEEncerradoERevertido(t *testing.T) {
	// Sobe, diz que conectou e não bate mais: travado sem cair.
	travado := "#!/bin/sh\n[ -n \"$HEILD_AGENTE_SAUDE\" ] && echo ok > \"$HEILD_AGENTE_SAUDE\"\nexec sleep 30\n"
	dados, estado, recusada := rodarCom(t, travado, 300*time.Millisecond, 4*time.Second)
	if estado != "revertida" || !recusada || atualizacao.Ler(dados, "atual") != "" {
		t.Fatalf("estado=%q recusada=%v atual=%q", estado, recusada, atualizacao.Ler(dados, "atual"))
	}
}

// Cair de tempos em tempos não zera a conta: cada leitura do relógio anda seis minutos, e a
// versão fica de pé mais de cinco entre uma queda e outra.
func TestQuedaEspacadaTambemReverte(t *testing.T) {
	publica, privada, _ := ed25519.GenerateKey(rand.Reader)
	antes := versao.ChaveAtualizacao
	versao.ChaveAtualizacao = base64.RawURLEncoding.EncodeToString(publica)
	defer func() { versao.ChaveAtualizacao = antes }()
	dados := t.TempDir()
	proprio := filepath.Join(dados, "instalado")
	if err := os.WriteFile(proprio, []byte(deP), 0o755); err != nil {
		t.Fatal(err)
	}
	publicar(t, dados, "9.0.0", "#!/bin/sh\nexit 3\n", privada)
	if err := atualizacao.Marcar(dados, "pendente", ""); err != nil {
		t.Fatal(err)
	}
	if err := atualizacao.Marcar(dados, "atual", "9.0.0"); err != nil {
		t.Fatal(err)
	}
	relogio := time.Now()
	s := &Supervisor{Dados: dados, Log: slog.New(slog.NewTextHandler(io.Discard, nil)), Proprio: proprio, Espera: time.Millisecond,
		Relogio: func() time.Time { relogio = relogio.Add(6 * time.Minute); return relogio }}
	ctx, parar := context.WithTimeout(context.Background(), 2*time.Second)
	defer parar()
	if err := s.Rodar(ctx); err != nil {
		t.Fatal(err)
	}
	if atualizacao.Ler(dados, "atual") != "" || atualizacao.Aceitavel(dados, "9.0.0", time.Now()) {
		t.Fatal("a versão que cai de tempos em tempos continuou", atualizacao.Ler(dados, "atual"))
	}
}

// Uma pendente igual à aplicada não é aplicada outra vez.
func TestPendenteIgualAAplicadaEIgnorada(t *testing.T) {
	publica, privada, _ := ed25519.GenerateKey(rand.Reader)
	antes := versao.ChaveAtualizacao
	versao.ChaveAtualizacao = base64.RawURLEncoding.EncodeToString(publica)
	defer func() { versao.ChaveAtualizacao = antes }()
	dados := t.TempDir()
	vezes := filepath.Join(dados, "vezes")
	publicar(t, dados, "9.0.0", "#!/bin/sh\necho \"x$HEILD_AGENTE_SAUDE\" >> "+vezes+"\necho ok > \"$HEILD_AGENTE_BATIDA\"\nexec cat >/dev/null\n", privada)
	if err := atualizacao.Marcar(dados, "atual", "9.0.0"); err != nil {
		t.Fatal(err)
	}
	s := &Supervisor{Dados: dados, Log: slog.New(slog.NewTextHandler(io.Discard, nil)), Proprio: "/bin/false", PrazoSaude: time.Second, Espera: 10 * time.Millisecond}
	ctx, parar := context.WithTimeout(context.Background(), time.Second)
	defer parar()
	if err := s.Rodar(ctx); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(vezes)
	// Rodou uma vez, como versão aplicada (sem o marcador de saúde de quem está sendo tentado).
	if string(b) != "x\n" || atualizacao.Ler(dados, "pendente") != "" || atualizacao.Estado(dados) != nil {
		t.Fatalf("%q pendente=%q", b, atualizacao.Ler(dados, "pendente"))
	}
}
