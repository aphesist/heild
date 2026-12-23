// agente-heild é o programa instalado no servidor do escritório.
package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"runtime"
	"strings"
	"syscall"
	"time"

	"github.com/aphesist/heild/agente/interno/agente"
	"github.com/aphesist/heild/agente/interno/cliente"
	"github.com/aphesist/heild/agente/interno/config"
	"github.com/aphesist/heild/agente/interno/identidade"
	"github.com/aphesist/heild/agente/interno/protocolo"
	"github.com/aphesist/heild/agente/interno/raizes"
	"github.com/aphesist/heild/agente/interno/registro"
	"github.com/aphesist/heild/agente/interno/servico"
	"github.com/aphesist/heild/agente/interno/sistema"
	"github.com/aphesist/heild/agente/interno/supervisor"
	"github.com/aphesist/heild/agente/interno/versao"
)

const ajuda = `agente-heild, o agente local da Heild

  instalar                               instala e inicia o serviço (administrador)
  vincular --servidor URL --codigo COD --pasta-permitida PASTA
                                         vincula este servidor ao escritório; só as pastas
                                         permitidas (pode repetir) podem ser compartilhadas
  pastas [--pasta-permitida PASTA] [--pasta-de-gravacao P] [--host-arquivo H]
                                         mostra ou muda os limites deste computador (administrador)
  status                                 mostra o vínculo
  desinstalar [--apagar-dados]           remove o serviço
  versao

  rodar                                  roda no terminal (sem serviço)
  servico                                o que o serviço executa (supervisor do agente)

Opção comum: --dados PASTA (padrão: %s)
`

type lista []string

func (l *lista) String() string     { return strings.Join(*l, ", ") }
func (l *lista) Set(v string) error { *l = append(*l, v); return nil }

func main() {
	if err := executar(os.Args[1:], os.Stdout); err != nil {
		var codigo saida
		if errors.As(err, &codigo) {
			os.Exit(int(codigo))
		}
		fmt.Fprintln(os.Stderr, "Erro:", err)
		os.Exit(1)
	}
}

type saida int

func (s saida) Error() string { return fmt.Sprintf("saída %d", int(s)) }

func executar(args []string, w io.Writer) error {
	if len(args) == 0 {
		fmt.Fprintf(w, ajuda, config.PastaPadrao())
		return nil
	}
	comando := args[0]
	fs := flag.NewFlagSet(comando, flag.ContinueOnError)
	dados := fs.String("dados", config.PastaPadrao(), "pasta de dados")
	servidor := fs.String("servidor", "", "endereço da API da Heild (https)")
	codigo := fs.String("codigo", "", "código de uso único gerado na tela de Armazenamento")
	nome := fs.String("nome", "", "nome deste computador na tela")
	proxy := fs.String("proxy", "", "proxy HTTP(S), quando o do sistema não serve")
	substituir := fs.Bool("substituir", false, "vincular de novo um computador já vinculado")
	apagar := fs.Bool("apagar-dados", false, "apagar chave e índice ao desinstalar")
	sobSupervisor := fs.Bool("sob-supervisor", false, "uso interno")
	var permitidas, gravacao, hosts lista
	fs.Var(&permitidas, "pasta-permitida", "pasta deste computador que pode ser compartilhada (obrigatória; pode repetir)")
	fs.Var(&gravacao, "pasta-de-gravacao", "onde a Heild pode gravar, dentro de cada pasta (padrão: Heild; pode repetir)")
	fs.Var(&hosts, "host-arquivo", "host[:porta] para onde os arquivos podem ir, além do servidor (pode repetir)")
	canal := fs.String("canal", "", "canal de atualização: estavel ou piloto")
	if err := fs.Parse(args[1:]); err != nil {
		return err
	}

	switch comando {
	case "versao":
		fmt.Fprintf(w, "%s %s/%s\n", versao.Versao, runtime.GOOS, runtime.GOARCH)
		return nil
	case "instalar":
		return servico.Instalar(*dados, w)
	case "desinstalar":
		return servico.Desinstalar(*dados, *apagar)
	case "status":
		c, err := config.Ler(*dados)
		if err != nil {
			return err
		}
		fmt.Fprintf(w, "Versão %s\nServidor: %s\nDispositivo: %s (%s)\n", versao.Versao, c.Servidor, c.Nome, c.DispositivoID)
		return nil
	case "vincular":
		return vincular(w, *dados, *servidor, *codigo, *nome, *proxy, limitesLocais{permitidas, gravacao, hosts, *canal}, *substituir)
	case "pastas":
		return pastas(w, *dados, limitesLocais{permitidas, gravacao, hosts, *canal})
	case "rodar":
		return rodar(*dados, *sobSupervisor)
	case "servico":
		log := registro.Novo(*dados)
		eu, err := os.Executable()
		if err != nil {
			return err
		}
		s := &supervisor.Supervisor{Dados: *dados, Log: log, Proprio: eu}
		return servico.Executar(log, s.Rodar)
	default:
		fmt.Fprintf(w, ajuda, config.PastaPadrao())
		return fmt.Errorf("comando desconhecido: %s", comando)
	}
}

type limitesLocais struct {
	pastas, gravacao, hosts []string
	canal                   string
}

// declarar confere os limites pedidos na linha de comando e os aplica sobre o que já havia.
// O que já havia só vale se continuar sendo a mesma pasta: nada é reaprovado por tabela.
func declarar(dados string, c config.Config, l limitesLocais) (config.Config, error) {
	if len(l.pastas) > 0 {
		c.PastasPermitidas = nil
		for _, p := range l.pastas {
			d, err := raizes.Declarar(p, dados)
			if err != nil {
				return c, fmt.Errorf("%s: %w", p, err)
			}
			c.PastasPermitidas = append(c.PastasPermitidas, d)
		}
	} else {
		for _, p := range c.PastasPermitidas {
			if !p.Declarada() {
				return c, fmt.Errorf("a pasta %s foi declarada por uma versão antiga: informe --pasta-permitida de novo", p.Caminho)
			}
			if err := (raizes.Politica{PastaDeDados: dados}).Vale(p); err != nil {
				return c, fmt.Errorf("%w; informe --pasta-permitida de novo", err)
			}
		}
	}
	if len(c.PastasPermitidas) == 0 {
		return c, errors.New("informe --pasta-permitida com a pasta deste computador que pode ser compartilhada (pode repetir); sem ela o agente não sobe")
	}
	if len(l.gravacao) > 0 {
		c.PastasDeGravacao = nil
		for _, g := range l.gravacao {
			partes, err := raizes.Partes(strings.Trim(strings.ReplaceAll(g, `\`, "/"), "/"))
			if err != nil || len(partes) == 0 {
				return c, fmt.Errorf("pasta de gravação inválida (use um caminho dentro da pasta compartilhada, como Heild): %q", g)
			}
			c.PastasDeGravacao = append(c.PastasDeGravacao, strings.Join(partes, "/"))
		}
	}
	if len(l.hosts) > 0 {
		c.HostsDeArquivo = nil
		for _, h := range l.hosts {
			n, err := cliente.HostDeArquivo(h)
			if err != nil {
				return c, err
			}
			c.HostsDeArquivo = append(c.HostsDeArquivo, n)
		}
		c.HostsDoAdministrador = true
	}
	switch l.canal {
	case "":
	case "estavel", "piloto":
		c.CanalAtualizacao, c.CanalDoAdministrador = l.canal, true
	default:
		return c, fmt.Errorf("--canal é estavel ou piloto, não %q", l.canal)
	}
	return c, nil
}

// fixarDoServidor guarda os hosts e o canal no vínculo; o que o administrador informou fica.
func fixarDoServidor(c *config.Config, hosts []string, canal string) {
	if !c.HostsDoAdministrador {
		c.HostsDeArquivo = nil
		for _, h := range hosts {
			if n, err := cliente.HostDeArquivo(h); err == nil {
				c.HostsDeArquivo = append(c.HostsDeArquivo, n)
			}
		}
	}
	if !c.CanalDoAdministrador {
		c.CanalAtualizacao = "estavel"
		if canal == "piloto" {
			c.CanalAtualizacao = "piloto"
		}
	}
}

// Os testes trocam, para conferir que o serviço é religado.
var pausarServico = servico.Pausar

// gravarConfig grava e fecha o que o serviço não pode mudar.
func gravarConfig(dados string, c config.Config) error {
	if err := config.Gravar(dados, c); err != nil {
		return err
	}
	// Primeiro o config.json: até ser fechado, o serviço não o lê.
	if err := servico.ProtegerConfig(dados); err != nil {
		return err
	}
	return sistema.HerdarDono(dados)
}

func mostrarLimites(w io.Writer, c config.Config) {
	for _, p := range c.PastasPermitidas {
		situacao := "ok"
		if !p.Declarada() {
			situacao = "declarar de novo"
		}
		fmt.Fprintf(w, "Pode compartilhar: %s (%s)\n", p.Caminho, situacao)
	}
	fmt.Fprintf(w, "Pode gravar em: %s\n", strings.Join(c.TetoDeGravacao(), ", "))
	fmt.Fprintf(w, "Arquivos vão e vêm de: o próprio servidor")
	for _, h := range c.HostsDeArquivo {
		fmt.Fprintf(w, ", %s", h)
	}
	canal := c.CanalAtualizacao
	if canal == "" {
		canal = "estavel"
	}
	fmt.Fprintf(w, "\nCanal de atualização: %s\n", canal)
}

func pastas(w io.Writer, dados string, l limitesLocais) error {
	c, err := config.Ler(dados)
	if err != nil {
		return err
	}
	if len(l.pastas)+len(l.gravacao)+len(l.hosts) > 0 || l.canal != "" {
		if err := servico.ConferirPastaFechada(dados); err != nil {
			return err
		}
		if c, err = declarar(dados, c, l); err != nil {
			return err
		}
		if err := gravarConfig(dados, c); err != nil {
			return err
		}
	}
	mostrarLimites(w, c)
	return nil
}

func vincular(w io.Writer, dados, servidor, codigo, nome, proxy string, l limitesLocais, substituir bool) error {
	if servidor == "" || codigo == "" {
		return errors.New("informe --servidor e --codigo")
	}
	anterior, err := config.Ler(dados)
	// O que não é do administrador não serve de ponto de partida para os limites novos.
	if errors.Is(err, sistema.ErrConfigDeOutro) {
		return err
	}
	jaHavia := err == nil
	if jaHavia && !substituir {
		return fmt.Errorf("este computador já está vinculado (%s); use --substituir", anterior.Nome)
	}
	base, err := cliente.Endereco(servidor)
	if err != nil {
		return err
	}
	// Outro servidor: os hosts e o canal fixados no vínculo antigo não valem.
	if antigo, errA := cliente.Endereco(anterior.Servidor); errA != nil || antigo.Host != base.Host {
		anterior.HostsDeArquivo, anterior.CanalAtualizacao = nil, ""
		anterior.HostsDoAdministrador, anterior.CanalDoAdministrador = false, false
	}
	// Os limites são conferidos antes de gastar o código.
	c, err := declarar(dados, anterior, l)
	if err != nil {
		return err
	}
	// Ctrl+C passa a cancelar o pedido em vez de matar o processo, para o serviço ser religado.
	ctx, soltar := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer soltar()
	// Com o serviço parado ninguém da conta dele mexe na pasta enquanto ela é refeita.
	religar, err := pausarServico()
	if err != nil {
		return err
	}
	defer func() {
		if err := religar(); err != nil {
			fmt.Fprintf(w, "ATENÇÃO: o serviço do agente ficou parado (%v). Inicie-o.\n", err)
		}
	}()
	if err := servico.ProtegerDados(dados); err != nil {
		return err
	}
	// A chave nasce aqui; a privada não sai desta máquina.
	chave, err := identidade.Nova()
	if err != nil {
		return err
	}
	normal := strings.Map(func(r rune) rune {
		if (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') {
			return r
		}
		return -1
	}, strings.ToUpper(codigo))
	if nome == "" {
		if nome, err = os.Hostname(); err != nil {
			nome = "servidor"
		}
	}
	v, err := cliente.Vincular(ctx, servidor, proxy, cliente.PedidoVinculo{
		Codigo: codigo, ChavePublica: chave.Publica(), Prova: chave.Assinar("heild-vinculo:" + normal + ":" + chave.Publica()),
		NomeDispositivo: nome, Sistema: runtime.GOOS, Arquitetura: runtime.GOARCH, VersaoAgente: versao.Versao,
	})
	if err != nil {
		return err
	}
	c.Servidor, c.EscritorioID, c.DispositivoID, c.Nome, c.Proxy, c.Selo = servidor, v.EscritorioID, v.DispositivoID, v.Nome, proxy, v.Selo
	fixarDoServidor(&c, v.HostsDeArquivo, v.CanalAtualizacao)
	// Só agora, com o vínculo aceito, a chave e a configuração trocam. O serviço percebe sozinho.
	if err := chave.Salvar(dados); err != nil {
		return err
	}
	if err := gravarConfig(dados, c); err != nil {
		return err
	}
	fmt.Fprintf(w, "Vinculado como %q. Agora escolha as pastas na tela de Armazenamento.\n", v.Nome)
	if jaHavia {
		fmt.Fprintf(w, "O vínculo anterior (%q) continua valendo no servidor: revogue-o na tela de Armazenamento.\n", anterior.Nome)
	}
	mostrarLimites(w, c)
	return nil
}

func rodar(dados string, sobSupervisor bool) error {
	log := registro.Novo(dados)
	ctx, parar := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer parar()
	ctx, cancelar := context.WithCancel(ctx)
	defer cancelar()
	if sobSupervisor {
		go func() {
			_, _ = io.Copy(io.Discard, os.Stdin)
			cancelar()
		}()
	}
	atualizou := false
	err := agente.Rodar(ctx, agente.Opcoes{
		Dados: dados, Log: log,
		Conectado: func() {
			if f := os.Getenv(supervisor.ArquivoDeSaude); f != "" {
				_ = os.WriteFile(f, []byte(versao.Versao+" "+time.Now().UTC().Format(protocolo.FormatoInstante)), 0o640)
			}
		},
		Batida: func() {
			if f := os.Getenv(supervisor.ArquivoDeBatida); f != "" {
				_ = os.WriteFile(f, []byte(time.Now().UTC().Format(time.RFC3339Nano)), 0o640)
			}
		},
		Atualizado: func() {
			if sobSupervisor {
				atualizou = true
				cancelar()
			}
		},
	})
	if err == nil && atualizou {
		return saida(supervisor.SaidaAtualizar)
	}
	return err
}
