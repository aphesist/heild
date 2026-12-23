package cliente

import (
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// Os bytes dos arquivos vão para (e vêm de) um endereço que o servidor manda. Um servidor
// comprometido não pode usar isso para alcançar a rede do escritório: o host tem de estar na
// lista fixada no vínculo, o endereço tem de ser público e só seguem os cabeçalhos da
// assinatura do armazenamento.

// ErrDestino: o endereço temporário foi recusado; insistir não adianta.
var ErrDestino = errors.New("endereço temporário recusado")

type destinos struct {
	permitidos []string // host:porta
	// local: o próprio servidor é desta máquina (desenvolvimento e testes).
	local    bool
	proxy    func(*http.Request) (*url.URL, error)
	direto   *http.Client
	porProxy *http.Client
	resolver func(context.Context, string) ([]netip.Addr, error)
}

// HostDeArquivo normaliza uma entrada da lista (`host` ou `host:porta`, sem curinga).
func HostDeArquivo(s string) (string, error) {
	s = strings.ToLower(strings.TrimSpace(s))
	host, porta, err := net.SplitHostPort(s)
	if err != nil {
		host, porta = strings.Trim(s, "[]"), "443"
	}
	if n, errN := strconv.Atoi(porta); errN != nil || n < 1 || n > 65535 || host == "" || strings.ContainsAny(host, "/*?#@ \\") {
		return "", fmt.Errorf("host de arquivo inválido: %q", s)
	}
	return net.JoinHostPort(strings.TrimSuffix(host, "."), porta), nil
}

func hostDe(u *url.URL) string {
	porta := u.Port()
	if porta == "" {
		porta = "443"
		if u.Scheme == "http" {
			porta = "80"
		}
	}
	return net.JoinHostPort(strings.TrimSuffix(strings.ToLower(u.Hostname()), "."), porta)
}

func novosDestinos(base *url.URL, hosts []string, proxy string) destinos {
	d := destinos{permitidos: []string{hostDe(base)}, local: local(base.Hostname())}
	for _, h := range hosts {
		if n, err := HostDeArquivo(h); err == nil {
			d.permitidos = append(d.permitidos, n)
		}
	}
	comProxy := transporte(proxy)
	d.proxy = comProxy.Proxy
	direto := transporte("")
	direto.Proxy = nil
	discador := &net.Dialer{Timeout: 30 * time.Second, KeepAlive: 30 * time.Second, Control: func(_, endereco string, _ syscall.RawConn) error {
		// Aqui o nome já foi resolvido: é o endereço em que se vai mesmo conectar.
		ap, err := netip.ParseAddrPort(endereco)
		if err != nil || !d.aceita(ap.Addr()) {
			return fmt.Errorf("%w: o nome leva a um endereço interno", ErrDestino)
		}
		return nil
	}}
	direto.DialContext = discador.DialContext
	semRedirecionar := func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	d.direto = &http.Client{Transport: direto, CheckRedirect: semRedirecionar}
	d.porProxy = &http.Client{Transport: comProxy, CheckRedirect: semRedirecionar}
	d.resolver = func(ctx context.Context, host string) ([]netip.Addr, error) {
		return net.DefaultResolver.LookupNetIP(ctx, "ip", host)
	}
	return d
}

var (
	cgnat    = netip.MustParsePrefix("100.64.0.0/10")
	estaRede = netip.MustParsePrefix("0.0.0.0/8")
	nat64    = netip.MustParsePrefix("64:ff9b::/96")
)

// publico: nada de rede interna, da própria máquina ou de enlace.
func publico(ip netip.Addr) bool {
	ip = ip.Unmap().WithZone("")
	if nat64.Contains(ip) {
		b := ip.As16()
		ip = netip.AddrFrom4([4]byte(b[12:]))
	}
	return ip.IsGlobalUnicast() && !ip.IsPrivate() && !cgnat.Contains(ip) && !estaRede.Contains(ip)
}

func (d *destinos) aceita(ip netip.Addr) bool {
	return publico(ip) || (d.local && ip.Unmap().IsLoopback())
}

var cabecalhosDoArmazenamento = []string{"content-type", "if-none-match"}

func (d *destinos) pedir(req *http.Request, cabecalhos map[string]string) (*http.Response, error) {
	u := req.URL
	switch {
	case u.User != nil || u.Host == "":
		return nil, fmt.Errorf("%w: endereço malformado", ErrDestino)
	case u.Scheme != "https" && !(u.Scheme == "http" && d.local && local(u.Hostname())):
		return nil, fmt.Errorf("%w: só https", ErrDestino)
	case !slices.Contains(d.permitidos, hostDe(u)):
		return nil, fmt.Errorf("%w: %s não está na lista fixada no vínculo (vincule de novo ou acrescente com `agente-heild pastas --host-arquivo`)", ErrDestino, hostDe(u))
	}
	for k, v := range cabecalhos {
		n := strings.ToLower(k)
		if !strings.HasPrefix(n, "x-amz-") && !slices.Contains(cabecalhosDoArmazenamento, n) {
			return nil, fmt.Errorf("%w: cabeçalho %q não é do armazenamento", ErrDestino, k)
		}
		req.Header.Set(k, v)
	}
	proxy, err := d.proxy(req)
	if err != nil {
		return nil, err
	}
	if proxy == nil {
		return d.direto.Do(req)
	}
	// Com proxy quem conecta é ele: confere o que o nome resolve aqui, quando resolve.
	ips := []netip.Addr{}
	if ip, err := netip.ParseAddr(u.Hostname()); err == nil {
		ips = append(ips, ip)
	} else if r, err := d.resolver(req.Context(), u.Hostname()); err == nil {
		ips = r
	}
	if slices.ContainsFunc(ips, func(ip netip.Addr) bool { return !d.aceita(ip) }) {
		return nil, fmt.Errorf("%w: o nome leva a um endereço interno", ErrDestino)
	}
	return d.porProxy.Do(req)
}
