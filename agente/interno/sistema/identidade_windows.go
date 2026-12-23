package sistema

import (
	"fmt"
	"os"
)

// IdentidadeDaPasta diz QUE pasta está num caminho: número de série do volume e índice do
// diretório. Outra unidade com a mesma letra dá outra resposta.
func IdentidadeDaPasta(caminho string) (string, error) {
	f, err := os.Open(caminho)
	if err != nil {
		return "", err
	}
	defer f.Close()
	if info, err := f.Stat(); err != nil || !info.IsDir() {
		return "", fmt.Errorf("%s não é uma pasta", caminho)
	}
	id := IDDoAberto(f)
	if id == (IDArquivo{}) {
		return "", fmt.Errorf("não foi possível identificar a pasta %s", caminho)
	}
	return fmt.Sprintf("%x:%d", id.Volume, id.Indice), nil
}
