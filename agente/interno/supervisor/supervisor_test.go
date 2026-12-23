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
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/aphesist/heild/agente/interno/atualizacao"
	"github.com/aphesist/heild/agente/interno/versao"
)

// Os "agentes" do teste são o próprio binário de teste com o papel escrito no fim do arquivo:
// o que importa é o que o supervisor faz com eles, e assim vale também no Windows.
const marcaDePapel = "\x00papel-de-teste:"

// Como o agente, quem fica de pé sai quando a entrada fecha.
func TestMain(m *testing.M) {
	if papel, resto := papelDe(); papel != "" {
		fingir(papel, resto)
		return
	}
	os.Exit(m.Run())
}

func papelDe() (string, string) {
	eu, err := os.Executable()
	if err != nil {
		return "", ""
	}
	f, err := os.Open(eu)
	if err != nil {
		return "", ""
	}
	defer f.Close()
	fim := make([]byte, 600)
	info, err := f.Stat()
	if err != nil || info.Size() < int64(len(fim)) {
		return "", ""
	}
	if _, err := f.ReadAt(fim, info.Size()-int64(len(fim))); err != nil {
		return "", ""
	}
	_, papel, ok := strings.Cut(string(fim), marcaDePapel)
	if !ok {
		return "", ""
	}
	papel, resto, _ := strings.Cut(papel, "\n")
	return papel, resto
}

func fingir(papel, resto string) {
	saude, batida := os.Getenv(ArquivoDeSaude), os.Getenv(ArquivoDeBatida)
	diz := func(arquivo string) {
		if arquivo != "" {
			_ = os.WriteFile(arquivo, []byte("ok"), 0o600)
		}
	}
	ficar := func() { _, _ = io.Copy(io.Discard, os.Stdin) }
	switch papel {
	case "de-pe": // nunca diz que conectou
		diz(batida)
		ficar()
	case "conecta":
		diz(saude)
		diz(batida)
		ficar()
	case "para-antes":
		os.Exit(3)
	case "conecta-e-cai":
		if saude != "" {
			diz(saude)
			time.Sleep(time.Second)
		}
		os.Exit(3)
	case "travado":
		diz(saude)
		time.Sleep(30 * time.Second)
	case "conta": // anota cada vez que roda; `resto` é o arquivo
		if f, err := os.OpenFile(resto, os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600); err == nil {
			_, _ = f.WriteString("x" + saude + "\n")
			_ = f.Close()
		}
		diz(batida)
		ficar()
	}
}

var binarioDeTeste = sync.OnceValues(func() ([]byte, error) {
	eu, err := os.Executable()
	if err != nil {
		return nil, err
	}
	return os.ReadFile(eu)
})

func programaCom(t *testing.T, papel, resto string) []byte {
	t.Helper()
	b, err := binarioDeTeste()
	if err != nil {
		t.Fatal(err)
	}
	fim := marcaDePapel + papel + "\n" + resto
	// Enche até o tamanho lido por papelDe, para o papel estar sempre dentro dele.
	return append(append(slices.Clone(b), make([]byte, 600)...), fim...)
}

func publicar(t *testing.T, dados, v string, programa []byte, privada ed25519.PrivateKey, cadeia ...atualizacao.Elo) {
	t.Helper()
	dir := filepath.Join(atualizacao.Pasta(dados), v)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	soma := sha256.Sum256(programa)
	m, _ := json.Marshal(atualizacao.Manifesto{Cadeia: cadeia, Versao: v, Canal: "estavel", Binarios: map[string]atualizacao.Binario{atualizacao.Plataforma(): {Arquivo: "agente-heild", Tamanho: int64(len(programa)), SHA256: hex.EncodeToString(soma[:])}}})
	for nome, b := range map[string][]byte{atualizacao.Programa(): programa, "manifesto.json": m, "manifesto.sig": []byte(base64.RawURLEncoding.EncodeToString(ed25519.Sign(privada, m)))} {
		if err := os.WriteFile(filepath.Join(dir, nome), b, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := atualizacao.Marcar(dados, "pendente", v); err != nil {
		t.Fatal(err)
	}
}

// instalado grava o programa "do instalador", que só fica de pé.
func instalado(t *testing.T, dados string) string {
	t.Helper()
	proprio := filepath.Join(dados, "instalado-"+atualizacao.Programa())
	if err := os.WriteFile(proprio, programaCom(t, "de-pe", ""), 0o755); err != nil {
		t.Fatal(err)
	}
	return proprio
}

func comChave(t *testing.T) ed25519.PrivateKey {
	t.Helper()
	publica, privada, _ := ed25519.GenerateKey(rand.Reader)
	antes := versao.ChaveAtualizacao
	versao.ChaveAtualizacao = base64.RawURLEncoding.EncodeToString(publica)
	t.Cleanup(func() { versao.ChaveAtualizacao = antes })
	return privada
}

// ate roda o supervisor até `pronto` (e mais um instante, para o que viria depois aparecer).
func ate(t *testing.T, s *Supervisor, pronto func() bool) {
	t.Helper()
	s.Log = slog.New(slog.NewTextHandler(io.Discard, nil))
	ctx, parar := context.WithTimeout(context.Background(), time.Minute)
	defer parar()
	go func() {
		for ctx.Err() == nil && !pronto() {
			time.Sleep(50 * time.Millisecond)
		}
		time.Sleep(500 * time.Millisecond)
		parar()
	}()
	if err := s.Rodar(ctx); err != nil {
		t.Fatal(err)
	}
	if !pronto() {
		t.Fatal("o supervisor não chegou onde devia")
	}
}

func rodarCom(t *testing.T, papel string, prazoSaude, batida time.Duration, estadoFinal string) (dados, estado string, recusada bool) {
	t.Helper()
	privada := comChave(t)
	dados = t.TempDir()
	publicar(t, dados, "9.0.0", programaCom(t, papel, ""), privada)
	s := &Supervisor{Dados: dados, Proprio: instalado(t, dados), PrazoSaude: prazoSaude, Espera: 10 * time.Millisecond, PrazoBatida: batida}
	ate(t, s, func() bool {
		e := atualizacao.Estado(dados)
		return e != nil && e.Estado == estadoFinal && atualizacao.Ler(dados, "pendente") == ""
	})
	b, _ := os.ReadFile(filepath.Join(atualizacao.Pasta(dados), "recusadas"))
	return dados, atualizacao.Estado(dados).Estado, len(b) > 0
}

func TestVersaoNova(t *testing.T) {
	for nome, c := range map[string]struct {
		papel, estado string
		prazo         time.Duration
		recusada      bool
		atual         string
	}{
		"conecta":                 {"conecta", "aplicada", 30 * time.Second, false, "9.0.0"},
		"para antes de conectar":  {"para-antes", "revertida", 30 * time.Second, true, ""},
		"não conecta no prazo":    {"de-pe", "revertida", time.Second, false, ""},
		"conecta e depois só cai": {"conecta-e-cai", "revertida", 30 * time.Second, true, ""},
	} {
		t.Run(nome, func(t *testing.T) {
			dados, estado, recusada := rodarCom(t, c.papel, c.prazo, time.Minute, c.estado)
			if estado != c.estado || recusada != c.recusada || atualizacao.Ler(dados, "atual") != c.atual {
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
	d, _, _ := rodarCom(t, "de-pe", time.Second, time.Minute, "revertida")
	if atualizacao.Aceitavel(d, "9.0.0", time.Now()) {
		t.Fatal("o prazo vencido não adiou a versão")
	}
}

func TestAgenteTravadoEEncerradoERevertido(t *testing.T) {
	// Sobe, diz que conectou e não bate mais: travado sem cair.
	dados, estado, recusada := rodarCom(t, "travado", 30*time.Second, 2*time.Second, "revertida")
	if estado != "revertida" || !recusada || atualizacao.Ler(dados, "atual") != "" {
		t.Fatalf("estado=%q recusada=%v atual=%q", estado, recusada, atualizacao.Ler(dados, "atual"))
	}
}

// Cair de tempos em tempos não zera a conta: cada leitura do relógio anda seis minutos, e a
// versão fica de pé mais de cinco entre uma queda e outra.
func TestQuedaEspacadaTambemReverte(t *testing.T) {
	privada := comChave(t)
	dados := t.TempDir()
	publicar(t, dados, "9.0.0", programaCom(t, "para-antes", ""), privada)
	if err := atualizacao.Marcar(dados, "pendente", ""); err != nil {
		t.Fatal(err)
	}
	if err := atualizacao.Marcar(dados, "atual", "9.0.0"); err != nil {
		t.Fatal(err)
	}
	relogio := time.Now()
	s := &Supervisor{Dados: dados, Proprio: instalado(t, dados), Espera: time.Millisecond,
		Relogio: func() time.Time { relogio = relogio.Add(6 * time.Minute); return relogio }}
	ate(t, s, func() bool {
		return atualizacao.Ler(dados, "atual") == "" && !atualizacao.Aceitavel(dados, "9.0.0", time.Now())
	})
}

// Uma pendente igual à aplicada não é aplicada outra vez.
func TestPendenteIgualAAplicadaEIgnorada(t *testing.T) {
	privada := comChave(t)
	dados := t.TempDir()
	vezes := filepath.Join(dados, "vezes")
	publicar(t, dados, "9.0.0", programaCom(t, "conta", vezes), privada)
	if err := atualizacao.Marcar(dados, "atual", "9.0.0"); err != nil {
		t.Fatal(err)
	}
	s := &Supervisor{Dados: dados, Proprio: instalado(t, dados), PrazoSaude: 30 * time.Second, Espera: 10 * time.Millisecond}
	ate(t, s, func() bool { b, _ := os.ReadFile(vezes); return len(b) > 0 })
	b, _ := os.ReadFile(vezes)
	// Rodou uma vez, como versão aplicada (sem o marcador de saúde de quem está sendo tentado).
	if string(b) != "x\n" || atualizacao.Ler(dados, "pendente") != "" || atualizacao.Estado(dados) != nil {
		t.Fatalf("%q pendente=%q", b, atualizacao.Ler(dados, "pendente"))
	}
}

// Instalado com a chave antiga: aplica a versão assinada por ela e depois a assinada pela nova,
// declarada na cadeia.
func TestAtualizaPelaChaveAntigaEPelaDeclarada(t *testing.T) {
	antiga := comChave(t)
	publica, nova, _ := ed25519.GenerateKey(rand.Reader)
	declarada := base64.RawURLEncoding.EncodeToString(publica)
	elo := atualizacao.Elo{Chave: declarada, Assinatura: base64.RawURLEncoding.EncodeToString(ed25519.Sign(antiga, atualizacao.TextoDoElo(declarada)))}
	dados := t.TempDir()
	proprio := instalado(t, dados)
	for _, c := range []struct {
		versao  string
		privada ed25519.PrivateKey
		cadeia  []atualizacao.Elo
	}{{"9.0.0", antiga, nil}, {"9.1.0", nova, []atualizacao.Elo{elo}}} {
		publicar(t, dados, c.versao, programaCom(t, "conecta", ""), c.privada, c.cadeia...)
		s := &Supervisor{Dados: dados, Proprio: proprio, PrazoSaude: 30 * time.Second, Espera: 10 * time.Millisecond}
		ate(t, s, func() bool {
			e := atualizacao.Estado(dados)
			return e != nil && e.Versao == c.versao && e.Estado == "aplicada"
		})
		if v := atualizacao.Ler(dados, "atual"); v != c.versao {
			t.Fatal("atual:", v)
		}
	}
}
