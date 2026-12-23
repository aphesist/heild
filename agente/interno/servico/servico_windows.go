// Package servico instala o agente como serviço do sistema e o executa como tal.
package servico

import (
	"context"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"time"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/mgr"
)

const (
	Nome = "HeildAgente"
	// Usuario é a conta virtual do próprio serviço: sem senha e sem mais acesso que o dado nas pastas.
	Usuario = `NT SERVICE\HeildAgente`
)

type tratador struct {
	log      *slog.Logger
	trabalho func(context.Context) error
}

func (t tratador) Execute(_ []string, pedidos <-chan svc.ChangeRequest, estado chan<- svc.Status) (bool, uint32) {
	ctx, parar := context.WithCancel(context.Background())
	defer parar()
	fim := make(chan error, 1)
	go func() { fim <- t.trabalho(ctx) }()
	estado <- svc.Status{State: svc.Running, Accepts: svc.AcceptStop | svc.AcceptShutdown}
	for {
		select {
		case err := <-fim:
			if err != nil {
				t.log.Error("serviço parou", "erro", err.Error())
				return true, 1
			}
			return false, 0
		case p := <-pedidos:
			switch p.Cmd {
			case svc.Interrogate:
				estado <- p.CurrentStatus
			case svc.Stop, svc.Shutdown:
				estado <- svc.Status{State: svc.StopPending, WaitHint: 25000}
				parar()
				<-fim
				return false, 0
			}
		}
	}
}

// Executar como serviço do Windows ou, no terminal, até Ctrl+C.
func Executar(log *slog.Logger, trabalho func(context.Context) error) error {
	noServico, err := svc.IsWindowsService()
	if err != nil {
		return err
	}
	if noServico {
		return svc.Run(Nome, tratador{log, trabalho})
	}
	ctx, parar := signal.NotifyContext(context.Background(), os.Interrupt)
	defer parar()
	return trabalho(ctx)
}

func copiar(de, para string) error {
	if de == para {
		return nil
	}
	b, err := os.ReadFile(de)
	if err != nil {
		return err
	}
	return os.WriteFile(para, b, 0o755)
}

func icacls(args ...string) error {
	saida, err := exec.Command(filepath.Join(os.Getenv("SystemRoot"), "System32", "icacls.exe"), args...).CombinedOutput()
	if err != nil {
		return fmt.Errorf("icacls: %w: %s", err, saida)
	}
	return nil
}

func pastaDoPrograma() string {
	base, err := windows.KnownFolderPath(windows.FOLDERID_ProgramFiles, 0)
	if err != nil {
		base = `C:\Program Files`
	}
	return filepath.Join(base, "Heild", "Agente")
}

// definirAcessos troca a lista de acesso inteira e corta a herança. Pela API, e não pelo
// icacls: ele recusa o SID de um serviço que ainda não existe (erro 1332), e a pasta é fechada
// antes de o serviço ser criado.
func definirAcessos(caminho, sddl string) error {
	sd, err := windows.SecurityDescriptorFromString(sddl)
	if err != nil {
		return err
	}
	dacl, _, err := sd.DACL()
	if err != nil {
		return err
	}
	if err := windows.SetNamedSecurityInfo(caminho, windows.SE_FILE_OBJECT, windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, nil, nil, dacl, nil); err != nil {
		return fmt.Errorf("fechar %s: %w", caminho, err)
	}
	return nil
}

// ProtegerDados fecha a pasta de dados antes de a chave ir para lá: dono Administradores e
// acesso só deles, do Sistema e do serviço. As permissões que já houvesse saem, inclusive as de
// quem tenha criado a pasta antes da instalação.
func ProtegerDados(dados string) error {
	if err := conferirPastaDeDados(dados); err != nil {
		return err
	}
	const admins = "*S-1-5-32-544"
	// Controle total para Administradores (BA) e Sistema (SY), herdado por tudo dentro.
	const restrita = "D:PAI(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)"
	pastas := []string{dados}
	// A pasta mãe `Heild` também: quem a controla pode trocar a de dados por outra.
	if pai := filepath.Dir(dados); strings.EqualFold(filepath.Base(pai), "Heild") {
		pastas = []string{pai, dados}
	}
	for _, p := range pastas {
		if err := os.MkdirAll(p, 0o750); err != nil {
			return err
		}
		if info, err := os.Lstat(p); err != nil || !info.IsDir() || info.Mode()&(os.ModeSymlink|os.ModeIrregular) != 0 {
			return fmt.Errorf("%s é um atalho ou junção: apague e rode de novo", p)
		}
		sddl := restrita
		if p == dados {
			// 0x1301bf = modificar (ler, gravar e apagar, sem mudar permissão nem dono).
			sddl += "(A;OICI;0x1301bf;;;" + sidDoServico(Nome) + ")"
		}
		if err := icacls(p, "/setowner", admins, "/L"); err != nil {
			return err
		}
		if err := definirAcessos(p, sddl); err != nil {
			return err
		}
	}
	entradas, err := os.ReadDir(dados)
	if err != nil || len(entradas) == 0 {
		return err
	}
	// O conteúdo passa a só herdar da pasta.
	conteudo := filepath.Join(dados, "*")
	if err := icacls(conteudo, "/setowner", admins, "/T", "/L"); err != nil {
		return err
	}
	return icacls(conteudo, "/reset", "/T", "/L")
}

// Instalar copia o programa, cria o serviço (início automático e reinício em falha), fecha a
// pasta de dados e inicia.
func Instalar(dados string, saida io.Writer) error {
	eu, err := os.Executable()
	if err != nil {
		return err
	}
	m, err := mgr.Connect()
	if err != nil {
		return fmt.Errorf("abra o terminal como Administrador: %w", err)
	}
	defer m.Disconnect()
	programa := filepath.Join(pastaDoPrograma(), "agente-heild.exe")
	if s, err := m.OpenService(Nome); err == nil {
		_, _ = s.Control(svc.Stop)
		time.Sleep(3 * time.Second)
		_ = s.Delete()
		s.Close()
		time.Sleep(2 * time.Second)
	}
	if err := ProtegerDados(dados); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Dir(programa), 0o750); err != nil {
		return err
	}
	if err := copiar(eu, programa); err != nil {
		return err
	}
	s, err := m.CreateService(Nome, programa, mgr.Config{
		DisplayName:      "Agente Heild",
		Description:      "Mantém o índice dos arquivos do escritório na Heild. Só conexões de saída.",
		StartType:        mgr.StartAutomatic,
		DelayedAutoStart: true,
		ServiceStartName: Usuario,
	}, "servico", "--dados", dados)
	if err != nil {
		return err
	}
	defer s.Close()
	reiniciar := []mgr.RecoveryAction{{Type: mgr.ServiceRestart, Delay: 5 * time.Second}, {Type: mgr.ServiceRestart, Delay: 30 * time.Second}, {Type: mgr.ServiceRestart, Delay: time.Minute}}
	if err := s.SetRecoveryActions(reiniciar, 86400); err != nil {
		return err
	}
	if err := s.SetRecoveryActionsOnNonCrashFailures(true); err != nil {
		return err
	}
	if err := s.Start(); err != nil {
		return err
	}
	fmt.Fprintf(saida, "Serviço %s instalado e iniciado.\nDê leitura nas pastas à conta %s (e gravação só na pasta de recebidos), por exemplo:\n  icacls D:\\Contabilidade /grant \"%s:(OI)(CI)RX\"\n", Nome, Usuario, Usuario)
	return nil
}

// Desinstalar para e remove o serviço; os dados só com `apagarDados`.
func Desinstalar(dados string, apagarDados bool) error {
	m, err := mgr.Connect()
	if err != nil {
		return fmt.Errorf("abra o terminal como Administrador: %w", err)
	}
	defer m.Disconnect()
	s, err := m.OpenService(Nome)
	if err != nil {
		return errors.New("o serviço não está instalado")
	}
	defer s.Close()
	_, _ = s.Control(svc.Stop)
	time.Sleep(3 * time.Second)
	if err := s.Delete(); err != nil {
		return err
	}
	_ = os.RemoveAll(pastaDoPrograma())
	if apagarDados {
		return os.RemoveAll(dados)
	}
	return nil
}
