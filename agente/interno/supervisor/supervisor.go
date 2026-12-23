// Package supervisor é o processo que o serviço roda: mantém o agente de pé, troca de versão e
// volta atrás se a nova não conecta. Ele mesmo não muda numa atualização.
package supervisor

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"time"

	"github.com/aphesist/heild/agente/interno/atualizacao"
	"github.com/aphesist/heild/agente/interno/versao"
)

// SaidaAtualizar é o código com que o agente sai quando há versão nova conferida.
const SaidaAtualizar = 75

// ArquivoDeSaude: a variável com o arquivo que o agente cria quando conecta.
const ArquivoDeSaude = "HEILD_AGENTE_SAUDE"

// ArquivoDeBatida: a variável com o arquivo que o agente regrava enquanto está andando.
const ArquivoDeBatida = "HEILD_AGENTE_BATIDA"

type Supervisor struct {
	Dados string
	Log   *slog.Logger
	// Proprio é o executável instalado.
	Proprio string
	// PrazoSaude: quanto a versão nova tem para conectar (5 min).
	PrazoSaude time.Duration
	// Espera é a primeira pausa antes de reiniciar (1 s; dobra até 1 min).
	Espera time.Duration
	// PrazoBatida: sem batimento por tanto tempo, o agente travou e é encerrado (3 min).
	PrazoBatida time.Duration
	// Relogio: os testes trocam, para espaçar as quedas.
	Relogio func() time.Time
}

// Uma versão atualizada que cai (ou trava) tantas vezes dentro da janela, mesmo depois de ter
// conectado, volta para a anterior.
const (
	quedasParaReverter = 4
	janelaDeQuedas     = time.Hour
)

// contarQueda soma a queda de agora às que ainda estão na janela.
func contarQueda(quedas []time.Time, agora time.Time) []time.Time {
	return append(slices.DeleteFunc(quedas, func(q time.Time) bool { return agora.Sub(q) > janelaDeQuedas }), agora)
}

type filho struct {
	cmd   *exec.Cmd
	parar io.Closer
	saiu  chan error
	// travou fecha quando o batimento para.
	travou chan struct{}
	fim    chan struct{}
}

func (s *Supervisor) iniciar(programa, saude string) (*filho, error) {
	cmd := exec.Command(programa, "rodar", "--dados", s.Dados, "--sob-supervisor")
	// Fechar a entrada é o pedido de parada, igual no Windows e no Linux.
	entrada, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	batida := filepath.Join(atualizacao.Pasta(s.Dados), "batida")
	_ = os.Remove(batida)
	cmd.Env = append(os.Environ(), ArquivoDeSaude+"="+saude, ArquivoDeBatida+"="+batida)
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	f := &filho{cmd, entrada, make(chan error, 1), make(chan struct{}), make(chan struct{})}
	go func() {
		err := cmd.Wait()
		close(f.fim)
		f.saiu <- err
	}()
	go f.vigiar(batida, s.PrazoBatida)
	return f, nil
}

// vigiar mede o silêncio pelo relógio daqui (e não pela data do arquivo): ajuste de hora ou
// máquina que dormiu não contam como travamento.
func (f *filho) vigiar(batida string, prazo time.Duration) {
	olhar := time.NewTicker(min(prazo/4, 10*time.Second))
	defer olhar.Stop()
	var vista time.Time
	calado := time.Now()
	for {
		select {
		case <-f.fim:
			return
		case <-olhar.C:
		}
		if i, err := os.Stat(batida); err == nil && !i.ModTime().Equal(vista) {
			vista, calado = i.ModTime(), time.Now()
		}
		if time.Since(calado) > prazo {
			close(f.travou)
			_ = f.cmd.Process.Kill()
			return
		}
	}
}

func (f *filho) encerrar() {
	_ = f.parar.Close()
	select {
	case <-f.saiu:
	case <-time.After(20 * time.Second):
		_ = f.cmd.Process.Kill()
		<-f.saiu
	}
}

// programa escolhe o que rodar: a versão atual conferida, ou o próprio instalado.
func (s *Supervisor) programa() string {
	atual := atualizacao.Ler(s.Dados, "atual")
	if atual == "" {
		return s.Proprio
	}
	// Reinstalação com versão mais nova que a atualizada: vale a instalada.
	if atualizacao.MaisNova(versao.Versao, atual) {
		_ = atualizacao.Marcar(s.Dados, "atual", "")
		return s.Proprio
	}
	p, err := atualizacao.Conferida(s.Dados, atual, versao.ChaveAtualizacao)
	if err != nil {
		s.Log.Error("a versão atualizada não confere; voltando à instalada", "versao", atual, "erro", err.Error())
		_ = atualizacao.Marcar(s.Dados, "atual", "")
		return s.Proprio
	}
	return p
}

// reverter desiste da versão `v`. Com `recusar`, ela não é mais baixada; sem, pode ser que o
// problema seja da rede e a próxima procura tenta de novo.
func (s *Supervisor) reverter(v, motivo string, recusar bool) {
	s.Log.Error("atualização revertida", "versao", v, "motivo", motivo)
	if recusar {
		_ = atualizacao.Recusar(s.Dados, v)
	}
	_ = atualizacao.Marcar(s.Dados, "pendente", "")
	atualizacao.GravarEstado(s.Dados, v, "revertida", motivo)
}

// tentar sobe a versão pendente e espera ela conectar. Devolve o filho se deu certo.
func (s *Supervisor) tentar(ctx context.Context, v string) *filho {
	programa, err := atualizacao.Conferida(s.Dados, v, versao.ChaveAtualizacao)
	if err != nil {
		s.reverter(v, "a assinatura ou o programa não conferem", true)
		return nil
	}
	saude := filepath.Join(atualizacao.Pasta(s.Dados), "saude-"+v)
	_ = os.Remove(saude)
	f, err := s.iniciar(programa, saude)
	if err != nil {
		s.reverter(v, "a versão nova não iniciou", true)
		return nil
	}
	defer os.Remove(saude)
	prazo := time.After(s.PrazoSaude)
	olhar := time.NewTicker(200 * time.Millisecond)
	defer olhar.Stop()
	for {
		select {
		case <-ctx.Done():
			f.encerrar()
			return nil
		case <-f.saiu:
			s.reverter(v, "a versão nova parou antes de conectar", true)
			return nil
		case <-prazo:
			f.encerrar()
			s.reverter(v, "a versão nova não conectou no prazo", false)
			_ = atualizacao.Adiar(s.Dados, v, time.Now())
			return nil
		case <-olhar.C:
			if _, err := os.Stat(saude); err == nil {
				_ = atualizacao.Marcar(s.Dados, "anterior", atualizacao.Ler(s.Dados, "atual"))
				_ = atualizacao.Marcar(s.Dados, "atual", v)
				_ = atualizacao.Marcar(s.Dados, "pendente", "")
				atualizacao.GravarEstado(s.Dados, v, "aplicada", "")
				atualizacao.Limpar(s.Dados)
				s.Log.Info("atualização aplicada", "versao", v)
				return f
			}
		}
	}
}

// Rodar até o contexto acabar.
func (s *Supervisor) Rodar(ctx context.Context) error {
	if s.PrazoSaude <= 0 {
		s.PrazoSaude = 5 * time.Minute
	}
	if s.PrazoBatida <= 0 {
		s.PrazoBatida = 3 * time.Minute
	}
	if err := os.MkdirAll(atualizacao.Pasta(s.Dados), 0o750); err != nil {
		return err
	}
	if s.Espera <= 0 {
		s.Espera = time.Second
	}
	espera := s.Espera
	agora := s.Relogio
	if agora == nil {
		agora = time.Now
	}
	var quedas []time.Time
	for ctx.Err() == nil {
		var f *filho
		v, atual := atualizacao.Ler(s.Dados, "pendente"), atualizacao.Ler(s.Dados, "atual")
		if v != "" && atual != "" && !atualizacao.MaisNova(v, atual) {
			s.Log.Warn("atualização pendente ignorada: não é posterior à aplicada", "versao", v, "atual", atual)
			_ = atualizacao.Marcar(s.Dados, "pendente", "")
			continue
		}
		if v != "" {
			if f = s.tentar(ctx, v); f == nil {
				continue
			}
		} else {
			var err error
			programa := s.programa()
			if f, err = s.iniciar(programa, ""); err != nil {
				if programa == s.Proprio {
					return err
				}
				_ = atualizacao.Marcar(s.Dados, "atual", "")
				continue
			}
		}
		inicio := agora()
		select {
		case <-ctx.Done():
			f.encerrar()
			return nil
		case err := <-f.saiu:
			var saida *exec.ExitError
			if errors.As(err, &saida) && saida.ExitCode() == SaidaAtualizar {
				continue
			}
			if agora().Sub(inicio) > 5*time.Minute {
				espera = s.Espera
			}
			motivo := errText(err)
			select {
			case <-f.travou:
				motivo = "o agente parou de responder"
			default:
			}
			quedas = contarQueda(quedas, agora())
			if v := atualizacao.Ler(s.Dados, "atual"); v != "" && len(quedas) >= quedasParaReverter {
				s.reverter(v, "a versão caiu várias vezes seguidas", true)
				_ = atualizacao.Marcar(s.Dados, "atual", atualizacao.Ler(s.Dados, "anterior"))
				_ = atualizacao.Marcar(s.Dados, "anterior", "")
				espera, quedas = s.Espera, nil
			}
			s.Log.Warn("o agente parou; reiniciando", "erro", motivo, "em", espera.String())
			select {
			case <-ctx.Done():
				return nil
			case <-time.After(espera):
			}
			espera = min(2*espera, time.Minute)
		}
	}
	return nil
}

func errText(err error) string {
	if err == nil {
		return "saída normal"
	}
	return err.Error()
}
