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
	var permitidas lista
	fs.Var(&permitidas, "pasta-permitida", "pasta deste computador que pode ser compartilhada (obrigatória; pode repetir)")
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
		return vincular(w, *dados, *servidor, *codigo, *nome, *proxy, permitidas, *substituir)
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

func vincular(w io.Writer, dados, servidor, codigo, nome, proxy string, permitidas []string, substituir bool) error {
	if servidor == "" || codigo == "" {
		return errors.New("informe --servidor e --codigo")
	}
	anterior, err := config.Ler(dados)
	if err == nil && !substituir {
		return fmt.Errorf("este computador já está vinculado (%s); use --substituir", anterior.Nome)
	}
	if _, err := cliente.Endereco(servidor); err != nil {
		return err
	}
	// A lista é conferida antes de gastar o código. Sem --pasta-permitida, vale a que já havia.
	declaradas := anterior.PastasPermitidas
	if len(permitidas) > 0 {
		declaradas = nil
		for _, p := range permitidas {
			real, err := raizes.Declarar(p, dados)
			if err != nil {
				return fmt.Errorf("%s: %w", p, err)
			}
			declaradas = append(declaradas, real)
		}
	}
	if len(declaradas) == 0 {
		return errors.New("informe --pasta-permitida com a pasta deste computador que pode ser compartilhada (pode repetir); sem ela o agente não sobe")
	}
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
	v, err := cliente.Vincular(context.Background(), servidor, proxy, cliente.PedidoVinculo{
		Codigo: codigo, ChavePublica: chave.Publica(), Prova: chave.Assinar("heild-vinculo:" + normal + ":" + chave.Publica()),
		NomeDispositivo: nome, Sistema: runtime.GOOS, Arquitetura: runtime.GOARCH, VersaoAgente: versao.Versao,
	})
	if err != nil {
		return err
	}
	c := anterior
	c.Servidor, c.EscritorioID, c.DispositivoID, c.Nome, c.Proxy = servidor, v.EscritorioID, v.DispositivoID, v.Nome, proxy
	c.PastasPermitidas = declaradas
	// Só agora, com o vínculo aceito, a chave e a configuração trocam. O serviço percebe sozinho.
	if err := chave.Salvar(dados); err != nil {
		return err
	}
	if err := config.Gravar(dados, c); err != nil {
		return err
	}
	if err := sistema.HerdarDono(dados); err != nil {
		return err
	}
	fmt.Fprintf(w, "Vinculado como %q. Agora escolha as pastas na tela de Armazenamento.\n", v.Nome)
	fmt.Fprintf(w, "Este computador só permite compartilhar: %s\n", strings.Join(declaradas, ", "))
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
