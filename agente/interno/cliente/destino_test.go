package cliente

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/aphesist/heild/agente/interno/config"
	"github.com/aphesist/heild/agente/interno/identidade"
)

func TestSoEnderecoPublico(t *testing.T) {
	for ip, quer := range map[string]bool{
		"52.95.110.1": true, "2600:1f18::1": true,
		"127.0.0.1": false, "::1": false, "10.0.0.5": false, "192.168.1.1": false, "172.16.0.1": false,
		"169.254.169.254": false, "fe80::1": false, "fd00::1": false, "100.64.0.1": false, "0.0.0.0": false,
		"0.1.2.3": false, "224.0.0.1": false, "255.255.255.255": false, "::ffff:10.0.0.1": false,
		"64:ff9b::a00:1": false, "fe80::1%eth0": false,
	} {
		if publico(netip.MustParseAddr(ip)) != quer {
			t.Error(ip, "esperado", quer)
		}
	}
}

func novoCliente(t *testing.T, servidor string, hosts []string) *Cliente {
	t.Helper()
	chave, err := identidade.Nova()
	if err != nil {
		t.Fatal(err)
	}
	c, err := Novo(config.Config{Servidor: servidor, EscritorioID: "e", DispositivoID: "d", HostsDeArquivo: hosts}, chave)
	if err != nil {
		t.Fatal(err)
	}
	// Os testes não saem da máquina: sem o proxy do ambiente.
	c.arquivos.proxy = func(*http.Request) (*url.URL, error) { return nil, nil }
	return c
}

func TestOsArquivosSoVaoParaOsHostsFixados(t *testing.T) {
	var recebidos atomic.Int32
	outro := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		recebidos.Add(1)
		_, _ = io.WriteString(w, "ok")
	}))
	defer outro.Close()
	// O servidor é local (desenvolvimento): um host de arquivo local vale se estiver na lista.
	fixado := strings.TrimPrefix(outro.URL, "http://")
	c := novoCliente(t, "http://127.0.0.1:9", []string{fixado})
	ctx := context.Background()
	recusa := func(cli *Cliente, endereco string, cabecalhos map[string]string) {
		t.Helper()
		_, errR := cli.Receber(ctx, endereco, cabecalhos)
		errE := cli.Enviar(ctx, endereco, cabecalhos, strings.NewReader("x"), 1)
		if !errors.Is(errR, ErrDestino) || !errors.Is(errE, ErrDestino) {
			t.Errorf("%s %v: %v / %v", endereco, cabecalhos, errR, errE)
		}
	}
	corpo, err := c.Receber(ctx, outro.URL+"/a", map[string]string{"x-amz-acl": "private", "Content-Type": "text/plain"})
	if err != nil {
		t.Fatal(err)
	}
	corpo.Close()
	antes := recebidos.Load()
	recusa(c, "http://127.0.0.1:1/x", nil)                 // porta fora da lista
	recusa(c, "https://exemplo.invalid/x", nil)            // host fora da lista
	recusa(c, "https://"+fixado+"@exemplo.invalid/x", nil) // usuário no endereço
	recusa(c, "ftp://"+fixado+"/x", nil)                   // outro esquema
	for _, h := range []string{"Authorization", "Cookie", "Host", "X-Forwarded-For", "Metadata-Flavor", "Content-Length"} {
		recusa(c, outro.URL+"/a", map[string]string{h: "1"})
	}
	// Sem estar na lista, nem o mesmo servidor de arquivos serve.
	recusa(novoCliente(t, "http://127.0.0.1:9", nil), outro.URL+"/a", nil)
	// Servidor de verdade (não local): host na lista que leva a endereço interno é recusado.
	for _, host := range []string{"127.0.0.1", "10.1.2.3", "169.254.169.254", "localhost"} {
		p := novoCliente(t, "https://api.heild.invalid", []string{host})
		recusa(p, "https://"+host+"/x", nil)
		// Inclusive com proxy: o que o nome resolve é conferido antes de entregar a ele.
		p.arquivos.proxy = func(*http.Request) (*url.URL, error) { return url.Parse("http://127.0.0.1:1") }
		recusa(p, "https://"+host+"/x", nil)
	}
	// Nome público na lista que o DNS manda para dentro.
	p := novoCliente(t, "https://api.heild.invalid", []string{"balde.exemplo.invalid"})
	p.arquivos.proxy = func(*http.Request) (*url.URL, error) { return url.Parse("http://127.0.0.1:1") }
	p.arquivos.resolver = func(context.Context, string) ([]netip.Addr, error) {
		return []netip.Addr{netip.MustParseAddr("52.95.110.1"), netip.MustParseAddr("192.168.0.1")}, nil
	}
	recusa(p, "https://balde.exemplo.invalid/x", nil)
	if n := recebidos.Load(); n != antes {
		t.Fatal("um pedido recusado chegou a sair", n-antes)
	}
}

// O redirecionamento aponta para um destino que responde: se fosse seguido, a chamada chegaria.
func TestRedirecionamentoNaoESeguido(t *testing.T) {
	var chegaram atomic.Int32
	destino := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		chegaram.Add(1)
		_, _ = io.WriteString(w, "segredo da rede")
	}))
	defer destino.Close()
	balde := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		codigo, err := strconv.Atoi(strings.TrimPrefix(r.URL.Path, "/"))
		if err != nil {
			t.Error(err)
		}
		http.Redirect(w, r, destino.URL+"/x", codigo)
	}))
	defer balde.Close()
	c := novoCliente(t, "http://127.0.0.1:9", []string{strings.TrimPrefix(balde.URL, "http://")})
	for _, codigo := range []string{"301", "302", "303", "307", "308"} {
		if _, err := c.Receber(context.Background(), balde.URL+"/"+codigo, nil); err == nil {
			t.Error("recebeu seguindo", codigo)
		}
		if err := c.Enviar(context.Background(), balde.URL+"/"+codigo, nil, strings.NewReader("x"), 1); err == nil {
			t.Error("enviou seguindo", codigo)
		}
	}
	if n := chegaram.Load(); n != 0 {
		t.Fatal("o redirecionamento foi seguido", n)
	}
}

func TestHostDeArquivo(t *testing.T) {
	for entrada, quer := range map[string]string{"Balde.s3.sa-east-1.amazonaws.com": "balde.s3.sa-east-1.amazonaws.com:443", "x.com:8443": "x.com:8443", "[2600::1]:9": "[2600::1]:9"} {
		if h, err := HostDeArquivo(entrada); err != nil || h != quer {
			t.Error(entrada, h, err)
		}
	}
	for _, ruim := range []string{"", "*.amazonaws.com", "https://x.com", "x.com/a", "a@b"} {
		if _, err := HostDeArquivo(ruim); err == nil {
			t.Error("aceitou", ruim)
		}
	}
}
