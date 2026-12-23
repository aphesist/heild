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
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/mgr"

	"github.com/aphesist/heild/agente/interno/config"
	"github.com/aphesist/heild/agente/interno/sistema"
)

const (
	Nome = "HeildAgente"
	// Usuario é a conta virtual do próprio serviço, sem senha. Atenção: ela também entra em
	// `Users` e `Authenticated Users`; o que prende o agente às pastas é o próprio agente.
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
		// Com o que o processo de fato ficou, e não só com o que foi pedido na instalação.
		if p, err := privilegios(); err != nil {
			log.Warn("ler os privilégios do serviço", "erro", err.Error())
		} else {
			log.Info("serviço iniciado", "privilegios", p)
		}
		return svc.Run(Nome, tratador{log, trabalho})
	}
	ctx, parar := signal.NotifyContext(context.Background(), os.Interrupt)
	defer parar()
	return trabalho(ctx)
}

var procNomeDoPrivilegio = windows.NewLazySystemDLL("advapi32.dll").NewProc("LookupPrivilegeNameW")

// privilegios são os nomes dos privilégios no token deste processo.
func privilegios() (string, error) {
	token := windows.GetCurrentProcessToken()
	var n uint32
	_ = windows.GetTokenInformation(token, windows.TokenPrivileges, nil, 0, &n)
	if n == 0 {
		return "", errors.New("o token não informou os privilégios")
	}
	b := make([]byte, n)
	if err := windows.GetTokenInformation(token, windows.TokenPrivileges, &b[0], n, &n); err != nil {
		return "", err
	}
	var nomes []string
	for _, p := range (*windows.Tokenprivileges)(unsafe.Pointer(&b[0])).AllPrivileges() {
		var nome [128]uint16
		tamanho := uint32(len(nome))
		luid := p.Luid
		if r, _, err := procNomeDoPrivilegio.Call(0, uintptr(unsafe.Pointer(&luid)), uintptr(unsafe.Pointer(&nome[0])), uintptr(unsafe.Pointer(&tamanho))); r == 0 {
			return "", err
		}
		nomes = append(nomes, windows.UTF16ToString(nome[:tamanho]))
	}
	return strings.Join(nomes, ","), nil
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

func init() { sistema.SIDDoServico = sidDoServico(Nome) }

// donoAceito: só um administrador, o Sistema, o próprio serviço ou quem está instalando
// (administrador elevado, onde o dono é a conta e não o grupo) pode ter criado o que já existe.
func donoAceito(dono *windows.SID) bool {
	if dono.IsWellKnown(windows.WinBuiltinAdministratorsSid) || dono.IsWellKnown(windows.WinLocalSystemSid) || dono.String() == sidDoServico(Nome) {
		return true
	}
	eu := windows.GetCurrentProcessToken()
	u, err := eu.GetTokenUser()
	return err == nil && eu.IsElevated() && u.User.Sid.Equals(dono)
}

// donoConfiavel confere o que já está na pasta de dados: o dono e, num arquivo, se ele não tem
// outro nome (mudar a permissão por um link físico mudaria a do outro).
func donoConfiavel(caminho string) error {
	if err := umNomeSo(caminho); err != nil {
		return err
	}
	sd, err := windows.GetNamedSecurityInfo(caminho, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION)
	if err != nil {
		return fmt.Errorf("ler o dono de %s: %w", caminho, err)
	}
	dono, _, err := sd.Owner()
	if err != nil {
		return err
	}
	if !donoAceito(dono) {
		return fmt.Errorf("%s foi criado por outro usuário: apague a pasta de dados e rode de novo", caminho)
	}
	return nil
}

func umNomeSo(caminho string) error {
	nome, err := windows.UTF16PtrFromString(caminho)
	if err != nil {
		return err
	}
	h, err := windows.CreateFile(nome, windows.FILE_READ_ATTRIBUTES, windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE, nil,
		windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return fmt.Errorf("abrir %s: %w", caminho, err)
	}
	defer windows.CloseHandle(h)
	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(h, &info); err != nil {
		return err
	}
	if info.FileAttributes&windows.FILE_ATTRIBUTE_DIRECTORY == 0 && info.NumberOfLinks > 1 {
		return fmt.Errorf("%s tem mais de um nome (link físico): apague a pasta de dados e rode de novo", caminho)
	}
	return nil
}

// garantirPasta deixa a pasta com dono Administradores e só a lista `dacl`. Se ela não existe,
// já nasce fechada. Se existe, o dono e a lista são conferidos antes de qualquer mudança: quem
// pôde escrever nela pode ter guardado um identificador aberto. Tudo é feito pelo mesmo
// identificador, sem compartilhar a exclusão, para o caminho não ser trocado no meio.
func garantirPasta(caminho, dacl string) error {
	sd, err := windows.SecurityDescriptorFromString("O:BA" + dacl)
	if err != nil {
		return err
	}
	dono, _, err := sd.Owner()
	if err != nil {
		return err
	}
	lista, _, err := sd.DACL()
	if err != nil {
		return err
	}
	nome, err := windows.UTF16PtrFromString(caminho)
	if err != nil {
		return err
	}
	atributos := windows.SecurityAttributes{Length: uint32(unsafe.Sizeof(windows.SecurityAttributes{})), SecurityDescriptor: sd}
	criada := true
	if err := windows.CreateDirectory(nome, &atributos); errors.Is(err, windows.ERROR_ALREADY_EXISTS) {
		criada = false
	} else if err != nil {
		return fmt.Errorf("criar %s: %w", caminho, err)
	}
	// Com FILE_LIST_DIRECTORY o compartilhamento passa a valer: ninguém a renomeia ou apaga.
	h, err := windows.CreateFile(nome, windows.READ_CONTROL|windows.WRITE_DAC|windows.WRITE_OWNER|windows.FILE_READ_ATTRIBUTES|windows.FILE_LIST_DIRECTORY,
		windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, nil, windows.OPEN_EXISTING,
		windows.FILE_FLAG_BACKUP_SEMANTICS|windows.FILE_FLAG_OPEN_REPARSE_POINT, 0)
	if err != nil {
		return fmt.Errorf("abrir %s (se foi criada por outro usuário, apague-a e rode de novo): %w", caminho, err)
	}
	defer windows.CloseHandle(h)
	var info windows.ByHandleFileInformation
	if err := windows.GetFileInformationByHandle(h, &info); err != nil {
		return err
	}
	if info.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 || info.FileAttributes&windows.FILE_ATTRIBUTE_DIRECTORY == 0 {
		return fmt.Errorf("%s é um atalho, uma junção ou não é pasta: apague e rode de novo", caminho)
	}
	atual, err := windows.GetSecurityInfo(h, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		return fmt.Errorf("ler o dono de %s: %w", caminho, err)
	}
	quem, _, err := atual.Owner()
	if err != nil {
		return err
	}
	if !donoAceito(quem) {
		return fmt.Errorf("%s foi criada por outro usuário: apague-a e rode de novo", caminho)
	}
	if !criada {
		fechada, err := sistema.SoConfiaveisEscrevem(atual, sistema.DireitosDeEscrita, donoAceito)
		if err != nil {
			return err
		}
		if !fechada {
			return fmt.Errorf("outros usuários podem escrever em %s: apague-a e rode de novo", caminho)
		}
	}
	if err := windows.SetSecurityInfo(h, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, dono, nil, lista, nil); err != nil {
		return fmt.Errorf("fechar %s: %w", caminho, err)
	}
	return nil
}

// ProtegerDados fecha a pasta de dados antes de a chave ir para lá: dono Administradores e
// acesso só deles, do Sistema e do serviço. Pasta criada antes por outro usuário é recusada.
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
	if err := os.MkdirAll(filepath.Dir(pastas[0]), 0o750); err != nil {
		return err
	}
	for _, p := range pastas {
		lista := restrita
		if p == dados {
			// 0x1301bf = modificar (ler, gravar e apagar, sem mudar permissão nem dono).
			lista += "(A;OICI;0x1301bf;;;" + sidDoServico(Nome) + ")"
		}
		if err := garantirPasta(p, lista); err != nil {
			return err
		}
	}
	// Com a pasta já fechada, o que havia dentro é conferido antes de mudar de dono.
	if err := conferirConteudo(dados, donoConfiavel); err != nil {
		return err
	}
	// O config.json que o serviço possa ter escrito não recebe o aval de ser protegido.
	if _, err := sistema.LerDoAdministrador(config.Arquivo(dados)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if err := ProtegerConfig(dados); err != nil {
		return err
	}
	entradas, err := os.ReadDir(dados)
	if err != nil {
		return err
	}
	// O resto passa a só herdar da pasta. O config.json fica como está.
	for _, nome := range paraReabrir(entradas) {
		item := filepath.Join(dados, nome)
		if err := icacls(item, "/setowner", admins, "/T", "/L"); err != nil {
			return err
		}
		if err := icacls(item, "/reset", "/T", "/L"); err != nil {
			return err
		}
	}
	return nil
}

// Pausar para o serviço, se estiver rodando, e devolve como religá-lo.
func Pausar() (func() error, error) {
	nada := func() error { return nil }
	m, err := mgr.Connect()
	if err != nil {
		// Sem elevação não há serviço a parar; gravar o vínculo dirá o que falta.
		return nada, nil
	}
	s, err := m.OpenService(Nome)
	if err != nil {
		_ = m.Disconnect()
		return nada, nil
	}
	fechar := func() {
		_ = s.Close()
		_ = m.Disconnect()
	}
	estado, err := s.Query()
	if err != nil || estado.State == svc.Stopped {
		fechar()
		return nada, err
	}
	if err := parar(s, time.Minute); err != nil {
		err = errors.Join(err, religar(s))
		fechar()
		return nada, err
	}
	return func() error {
		defer fechar()
		return religar(s)
	}, nil
}

// reduzirPrivilegios: a conta virtual viria com os privilégios padrão de um serviço, entre eles
// o de se passar por quem se conecta a ele. O agente só lê arquivo e faz conexão de saída.
func reduzirPrivilegios(s *mgr.Service) error {
	lista := utf16.Encode([]rune("SeChangeNotifyPrivilege\x00\x00"))
	info := struct{ privilegios *uint16 }{&lista[0]}
	if err := windows.ChangeServiceConfig2(s.Handle, windows.SERVICE_CONFIG_REQUIRED_PRIVILEGES_INFO, (*byte)(unsafe.Pointer(&info))); err != nil {
		return fmt.Errorf("reduzir os privilégios do serviço: %w", err)
	}
	return nil
}

// religar devolve o serviço que havia, mesmo que ele ainda esteja parando.
func religar(s *mgr.Service) error {
	for fim := time.Now().Add(5 * time.Minute); time.Now().Before(fim); time.Sleep(time.Second) {
		estado, err := s.Query()
		if err != nil {
			return fmt.Errorf("consultar o serviço: %w", err)
		}
		switch estado.State {
		case svc.Running, svc.StartPending:
			return nil
		case svc.Stopped:
			if err := s.Start(); err != nil {
				return fmt.Errorf("iniciar o serviço: %w", err)
			}
			return nil
		}
	}
	return errors.New("o serviço não terminou de parar")
}

// ConferirPastaFechada só faz falta no Linux: aqui o temporário do config.json já nasce fechado.
func ConferirPastaFechada(string) error { return nil }

// parar pede a parada e espera o serviço chegar a parado.
func parar(s *mgr.Service, prazo time.Duration) error {
	estado, err := s.Query()
	if err != nil {
		return err
	}
	if estado.State == svc.Stopped {
		return nil
	}
	if estado.State != svc.StopPending {
		if _, err := s.Control(svc.Stop); err != nil && !errors.Is(err, windows.ERROR_SERVICE_NOT_ACTIVE) {
			return fmt.Errorf("parar o serviço: %w", err)
		}
	}
	for fim := time.Now().Add(prazo); time.Now().Before(fim); time.Sleep(500 * time.Millisecond) {
		if estado, err = s.Query(); err != nil {
			return err
		}
		if estado.State == svc.Stopped {
			return nil
		}
	}
	return errors.New("o serviço não parou no prazo")
}

// trocar põe o programa novo no lugar. O Windows pode segurar o antigo por um instante.
func trocar(novo, programa string) error {
	var err error
	for range 20 {
		if err = os.Rename(novo, programa); err == nil {
			return nil
		}
		time.Sleep(500 * time.Millisecond)
	}
	return fmt.Errorf("trocar o programa: %w", err)
}

// Instalar copia o programa, cria o serviço (início automático e reinício em falha), fecha a
// pasta de dados e inicia. Numa reinstalação o serviço não é apagado: se algo falhar no meio,
// o escritório continua com o que já tinha.
func Instalar(dados string, saida io.Writer) (err error) {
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
	if err := os.MkdirAll(filepath.Dir(programa), 0o750); err != nil {
		return err
	}
	// A cópia é feita antes de parar qualquer coisa, num arquivo à parte.
	novo := programa + ".novo"
	mudou := eu != programa
	if mudou {
		if err := copiar(eu, novo); err != nil {
			return err
		}
		defer os.Remove(novo)
	}
	s, errAbrir := m.OpenService(Nome)
	existe := errAbrir == nil
	if existe {
		defer s.Close()
		// Qualquer falha daqui para a frente religa o serviço que havia, inclusive a de ele
		// demorar a parar.
		defer func() {
			if err != nil {
				if errR := religar(s); errR != nil {
					err = errors.Join(err, fmt.Errorf("e o serviço ficou parado: %w", errR))
				}
			}
		}()
		if err := parar(s, time.Minute); err != nil {
			return err
		}
	}
	if err := ProtegerDados(dados); err != nil {
		return err
	}
	if err := ProtegerConfig(dados); err != nil {
		return err
	}
	if mudou {
		if err := trocar(novo, programa); err != nil {
			return err
		}
	}
	cfg := mgr.Config{
		DisplayName:      "Agente Heild",
		Description:      "Mantém o índice dos arquivos do escritório na Heild. Só conexões de saída.",
		StartType:        mgr.StartAutomatic,
		DelayedAutoStart: true,
		ServiceStartName: Usuario,
	}
	if !existe {
		if s, err = m.CreateService(Nome, programa, cfg, "servico", "--dados", dados); err != nil {
			return err
		}
		defer s.Close()
	} else {
		atual, err := s.Config()
		if err != nil {
			return err
		}
		atual.DisplayName, atual.Description, atual.StartType, atual.DelayedAutoStart = cfg.DisplayName, cfg.Description, cfg.StartType, cfg.DelayedAutoStart
		atual.ServiceStartName, atual.Password = Usuario, ""
		atual.BinaryPathName = windows.ComposeCommandLine([]string{programa, "servico", "--dados", dados})
		if err := s.UpdateConfig(atual); err != nil {
			return fmt.Errorf("atualizar o serviço: %w", err)
		}
	}
	if err := reduzirPrivilegios(s); err != nil {
		return err
	}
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
	if err := parar(s, time.Minute); err != nil {
		return err
	}
	if err := s.Delete(); err != nil {
		return err
	}
	_ = os.RemoveAll(pastaDoPrograma())
	if apagarDados {
		return os.RemoveAll(dados)
	}
	return nil
}
