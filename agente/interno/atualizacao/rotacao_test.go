package atualizacao

import (
	"crypto/ed25519"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"testing"
)

type par struct {
	publica string
	privada ed25519.PrivateKey
}

func novoPar() par {
	publica, privada, _ := ed25519.GenerateKey(rand.Reader)
	return par{base64.RawURLEncoding.EncodeToString(publica), privada}
}

func (p par) assinar(b []byte) string {
	return base64.RawURLEncoding.EncodeToString(ed25519.Sign(p.privada, b))
}

func (p par) declarar(q par) Elo { return Elo{q.publica, p.assinar(TextoDoElo(q.publica))} }

// Só a chave em que se confia declara a seguinte; declarada a cadeia, quem ficou para trás chega.
func TestRotacaoDeChave(t *testing.T) {
	antiga, nova, terceira, intrusa := novoPar(), novoPar(), novoPar(), novoPar()
	cadeia := []Elo{antiga.declarar(nova), nova.declarar(terceira)}
	confere := func(assina par, confia par, elos ...Elo) bool {
		b, _ := json.Marshal(Manifesto{Cadeia: elos, Versao: "2.0.0", Canal: "estavel"})
		_, err := Verificar(b, assina.assinar(b), confia.publica)
		return err == nil
	}
	for nome, c := range map[string]struct {
		assina, confia par
		elos           []Elo
		vale           bool
	}{
		"direto":                         {antiga, antiga, nil, true},
		"uma troca":                      {nova, antiga, cadeia[:1], true},
		"duas trocas":                    {terceira, antiga, cadeia, true},
		"já compilado com a nova":        {terceira, nova, cadeia, true},
		"nova sem a cadeia":              {nova, antiga, nil, false},
		"elo assinado por quem não é":    {intrusa, antiga, []Elo{intrusa.declarar(intrusa)}, false},
		"elo que não leva a quem assina": {intrusa, antiga, cadeia, false},
		"antiga depois de trocada":       {antiga, nova, cadeia, false},
		"fora de ordem":                  {terceira, antiga, []Elo{cadeia[1], cadeia[0]}, false},
	} {
		if confere(c.assina, c.confia, c.elos...) != c.vale {
			t.Error(nome, "esperado", c.vale)
		}
	}
	// A assinatura de um manifesto não serve de declaração de chave.
	b, _ := json.Marshal(Manifesto{Versao: "1.0.0"})
	falso := Elo{intrusa.publica, antiga.assinar(b)}
	if confere(intrusa, antiga, falso) {
		t.Error("assinatura de manifesto valeu como elo")
	}
}
