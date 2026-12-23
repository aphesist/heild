package atualizacao

import (
	"context"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/aphesist/heild/agente/interno/cliente"
	"github.com/aphesist/heild/agente/interno/config"
	"github.com/aphesist/heild/agente/interno/identidade"
	"github.com/aphesist/heild/agente/interno/versao"
)

// O que o servidor oferece, mesmo assinado, não faz voltar a uma versão antiga, não põe piloto
// em agente estável e não repete o que já foi recusado.
func TestProcurarRecusaOQueNaoDeve(t *testing.T) {
	publica, privada, _ := ed25519.GenerateKey(rand.Reader)
	antesChave, antesVersao := versao.ChaveAtualizacao, versao.Versao
	versao.ChaveAtualizacao, versao.Versao = base64.RawURLEncoding.EncodeToString(publica), "2.0.0"
	defer func() { versao.ChaveAtualizacao, versao.Versao = antesChave, antesVersao }()

	programa := "programa novo"
	soma := sha256.Sum256([]byte(programa))
	var oferta Manifesto
	baixados := 0
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/v1/agentes/atualizacao/") {
			baixados++
			_, _ = io.WriteString(w, programa)
			return
		}
		m, _ := json.Marshal(oferta)
		_ = json.NewEncoder(w).Encode(map[string]any{"resultado": "ok", "dados": map[string]string{
			"canal": oferta.Canal, "manifesto": base64.StdEncoding.EncodeToString(m), "assinatura": base64.RawURLEncoding.EncodeToString(ed25519.Sign(privada, m)),
		}})
	}))
	defer api.Close()
	chave, err := identidade.Nova()
	if err != nil {
		t.Fatal(err)
	}
	cli, err := cliente.Novo(config.Config{Servidor: api.URL, DispositivoID: "d"}, chave)
	if err != nil {
		t.Fatal(err)
	}
	dados := t.TempDir()
	procurar := func(v, canalDoManifesto, canalDaMaquina string) string {
		t.Helper()
		oferta = Manifesto{Versao: v, Canal: canalDoManifesto, Binarios: map[string]Binario{Plataforma(): {"agente-heild", int64(len(programa)), hex.EncodeToString(soma[:])}}}
		nova, err := Procurar(context.Background(), cli, dados, canalDaMaquina)
		if err != nil {
			t.Fatal(v, err)
		}
		return nova
	}
	for _, v := range []string{"1.9.9", "2.0.0", "2.0.0-rc1"} {
		if procurar(v, "estavel", "estavel") != "" {
			t.Error("aceitou versão antiga assinada", v)
		}
	}
	for _, canal := range []string{"estavel", ""} {
		if procurar("2.1.0", "piloto", canal) != "" {
			t.Error("piloto entrou em agente do canal", canal)
		}
	}
	if baixados != 0 {
		t.Fatal("baixou o que ia recusar")
	}
	if procurar("2.2.0", "estavel", "estavel") != "2.2.0" || baixados != 1 {
		t.Fatal("a versão nova de verdade não entrou")
	}
	// Aplicada, não volta a ser baixada, mesmo que o programa continue se dizendo o antigo.
	_ = Marcar(dados, "pendente", "")
	_ = Marcar(dados, "atual", "2.2.0")
	if procurar("2.2.0", "estavel", "estavel") != "" || baixados != 1 {
		t.Fatal("baixou de novo a versão já aplicada", baixados)
	}
	_ = Marcar(dados, "atual", "")
	// Recusada, ou adiada por não ter conectado, não é baixada de novo.
	_ = Marcar(dados, "pendente", "")
	if err := Adiar(dados, "2.2.0", time.Now()); err != nil {
		t.Fatal(err)
	}
	if procurar("2.2.0", "estavel", "estavel") != "" || baixados != 1 {
		t.Fatal("baixou de novo a versão adiada")
	}
}
