package sistema

import (
	"errors"
	"io"
	"os"
)

// ErrConfigDeOutro: o config.json que está lá pode ter sido escrito por quem não é o
// administrador. Não é lido nem protegido (proteger seria dar o aval a ele).
var ErrConfigDeOutro = errors.New("o config.json não é do administrador (a conta do serviço pode tê-lo escrito): pare o serviço, apague-o e vincule de novo")

const maximoDoConfig = 1 << 20

func lerTudo(f *os.File) ([]byte, error) { return io.ReadAll(io.LimitReader(f, maximoDoConfig)) }
