package servico

import (
	"crypto/sha1"
	"encoding/binary"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"unicode/utf16"

	"github.com/aphesist/heild/agente/interno/config"
	"github.com/aphesist/heild/agente/interno/sistema"
)

var nomeDoAgente = regexp.MustCompile(`^(chave|config\.json|logs|versoes|indice-.*\.db|servidor-.*\.json|\.tmp-.*)$`)

// conferirPastaDeDados: a instalação troca dono e permissão de tudo o que há na pasta de dados.
// Só se faz isso numa pasta que não existe, está vazia ou só tem o que é do agente, para um
// `--dados` errado não tomar conta de arquivos de outra pessoa.
func conferirPastaDeDados(dados string) error {
	if !filepath.IsAbs(dados) || filepath.Clean(dados) == filepath.VolumeName(dados)+string(filepath.Separator) {
		return fmt.Errorf("a pasta de dados precisa ser um caminho completo e não um disco inteiro: %s", dados)
	}
	info, err := os.Lstat(dados)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode()&(fs.ModeSymlink|fs.ModeIrregular) != 0 {
		return fmt.Errorf("a pasta de dados %s é um atalho ou não é pasta: apague e rode de novo", dados)
	}
	entradas, err := os.ReadDir(dados)
	if err != nil {
		return err
	}
	for _, e := range entradas {
		if !nomeDoAgente.MatchString(e.Name()) {
			return fmt.Errorf("a pasta de dados %s tem %q, que não é do agente: use uma pasta vazia", dados, e.Name())
		}
	}
	return nil
}

// conferirConteudo recusa, em qualquer nível, o que não podia estar na pasta de dados: atalho
// ou junção (levaria o agente e o instalador para fora) e, no Windows, o que outro usuário
// criou antes da instalação (`dono` confere).
func conferirConteudo(dados string, dono func(string) error) error {
	return filepath.WalkDir(dados, func(caminho string, e fs.DirEntry, err error) error {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		if caminho == dados {
			return nil
		}
		if e.Type()&(fs.ModeSymlink|fs.ModeIrregular) != 0 {
			return fmt.Errorf("%s é um atalho ou junção: apague e rode de novo", caminho)
		}
		return dono(caminho)
	})
}

// paraReabrir são os itens da pasta de dados cuja permissão volta a ser a herdada. Ficam de
// fora o config.json, que passaria a aceitar gravação do serviço, e os temporários dele.
func paraReabrir(entradas []fs.DirEntry) []string {
	var nomes []string
	for _, e := range entradas {
		if strings.EqualFold(e.Name(), "config.json") || strings.HasPrefix(e.Name(), ".tmp-") {
			continue
		}
		nomes = append(nomes, e.Name())
	}
	return nomes
}

// ProtegerConfig fecha o config.json: só o administrador muda o que pode ser compartilhado.
func ProtegerConfig(dados string) error {
	return sistema.ProtegerConfig(config.Arquivo(dados))
}

// sidDoServico calcula o SID da conta virtual de um serviço do Windows (vale antes de o serviço
// existir).
func sidDoServico(nome string) string {
	u := utf16.Encode([]rune(strings.ToUpper(nome)))
	b := make([]byte, 2*len(u))
	for i, c := range u {
		binary.LittleEndian.PutUint16(b[2*i:], c)
	}
	h := sha1.Sum(b)
	s := "S-1-5-80"
	for i := range 5 {
		s += "-" + strconv.FormatUint(uint64(binary.LittleEndian.Uint32(h[4*i:])), 10)
	}
	return s
}
