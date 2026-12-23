// Package indice é a memória do agente: o que ele já viu em cada pasta e a fila do que ainda
// falta mandar. As duas coisas são gravadas juntas: uma queda no meio não perde nem repete.
package indice

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"os"
	"path/filepath"
	"time"

	bolt "go.etcd.io/bbolt"

	"github.com/aphesist/heild/agente/interno/protocolo"
)

// Registro do último envio de um arquivo.
type Registro struct {
	Tamanho int64 `json:"t"`
	// Data de modificação em milissegundos.
	Modificado int64  `json:"m"`
	SHA256     string `json:"h,omitempty"`
	Volume     uint64 `json:"v,omitempty"`
	Arquivo    uint64 `json:"i,omitempty"`
	// Falhas e Tentar espaçam as leituras de um arquivo que não dá para ler inteiro (muda sem
	// parar ou demora demais): quantas vezes seguidas e a partir de quando tentar de novo.
	Falhas uint8 `json:"f,omitempty"`
	Tentar int64 `json:"q,omitempty"`
}

// Mudancas de uma leva da varredura.
type Mudancas struct {
	Gravar map[string]Registro
	Apagar []string
	Fila   []protocolo.Item
	// Varredura identifica a reconciliação completa em curso ("" = incremental).
	Varredura string
	// Final encerra a reconciliação completa.
	Final bool
}

type entrada struct {
	Raiz      string          `json:"r"`
	Item      *protocolo.Item `json:"i,omitempty"`
	Varredura string          `json:"s,omitempty"`
	Final     bool            `json:"f,omitempty"`
}

var (
	baldeFila  = []byte("fila")
	baldeMeta  = []byte("meta")
	prefixoArq = "arq:"
)

type Indice struct{ db *bolt.DB }

// Abrir o índice do vínculo atual (um arquivo por dispositivo; os de vínculos anteriores saem).
func Abrir(dados, dispositivo string) (*Indice, error) {
	nome := "indice-" + dispositivo + ".db"
	antigos, _ := filepath.Glob(filepath.Join(dados, "indice-*.db"))
	for _, a := range antigos {
		if filepath.Base(a) != nome {
			_ = os.Remove(a)
		}
	}
	db, err := bolt.Open(filepath.Join(dados, nome), 0o600, &bolt.Options{Timeout: 5 * time.Second})
	if err != nil {
		return nil, err
	}
	err = db.Update(func(tx *bolt.Tx) error {
		if _, err := tx.CreateBucketIfNotExists(baldeFila); err != nil {
			return err
		}
		_, err := tx.CreateBucketIfNotExists(baldeMeta)
		return err
	})
	if err != nil {
		db.Close()
		return nil, err
	}
	return &Indice{db}, nil
}

func (ix *Indice) Fechar() error { return ix.db.Close() }

func balde(raiz string) []byte { return []byte(prefixoArq + raiz) }

// Registros de uma raiz.
func (ix *Indice) Registros(raiz string) (map[string]Registro, error) {
	r := map[string]Registro{}
	err := ix.db.View(func(tx *bolt.Tx) error {
		b := tx.Bucket(balde(raiz))
		if b == nil {
			return nil
		}
		return b.ForEach(func(k, v []byte) error {
			var reg Registro
			if err := json.Unmarshal(v, &reg); err != nil {
				return err
			}
			r[string(k)] = reg
			return nil
		})
	})
	return r, err
}

// Aplicar grava os registros e enfileira os itens numa transação só.
func (ix *Indice) Aplicar(raiz string, m Mudancas) error {
	return ix.db.Update(func(tx *bolt.Tx) error {
		b, err := tx.CreateBucketIfNotExists(balde(raiz))
		if err != nil {
			return err
		}
		for _, k := range m.Apagar {
			if err := b.Delete([]byte(k)); err != nil {
				return err
			}
		}
		for k, reg := range m.Gravar {
			v, err := json.Marshal(reg)
			if err != nil {
				return err
			}
			if err := b.Put([]byte(k), v); err != nil {
				return err
			}
		}
		fila := tx.Bucket(baldeFila)
		por := func(e entrada) error {
			n, err := fila.NextSequence()
			if err != nil {
				return err
			}
			v, err := json.Marshal(e)
			if err != nil {
				return err
			}
			return fila.Put(binary.BigEndian.AppendUint64(nil, n), v)
		}
		for i := range m.Fila {
			if err := por(entrada{Raiz: raiz, Item: &m.Fila[i], Varredura: m.Varredura}); err != nil {
				return err
			}
		}
		if m.Final {
			if err := por(entrada{Raiz: raiz, Varredura: m.Varredura, Final: true}); err != nil {
				return err
			}
			if err := tx.Bucket(baldeMeta).Put([]byte("completa:"+raiz), []byte{1}); err != nil {
				return err
			}
			return tx.Bucket(baldeMeta).Delete([]byte("varredura:" + raiz))
		}
		return nil
	})
}

// Varredura diz se a raiz já teve a primeira varredura completa; se não, o id dela (o mesmo se
// a varredura for retomada depois de uma queda).
func (ix *Indice) Varredura(raiz string, novoID func() string) (completa bool, id string, err error) {
	err = ix.db.Update(func(tx *bolt.Tx) error {
		m := tx.Bucket(baldeMeta)
		if m.Get([]byte("completa:"+raiz)) != nil {
			completa = true
			return nil
		}
		if v := m.Get([]byte("varredura:" + raiz)); v != nil {
			id = string(v)
			return nil
		}
		id = novoID()
		return m.Put([]byte("varredura:"+raiz), []byte(id))
	})
	return
}

// Lote monta o próximo envio a partir do começo da fila. `fim` é a chave até onde confirmar.
func (ix *Indice) Lote() (lote protocolo.Lote, fim []byte, err error) {
	lote.Itens = []protocolo.Item{}
	err = ix.db.View(func(tx *bolt.Tx) error {
		c := tx.Bucket(baldeFila).Cursor()
		tamanho := 0
		varredura := ""
		// O servidor aplica um lote de uma vez, não em ordem: caminho repetido vai no próximo.
		noLote := map[string]bool{}
		for k, v := c.First(); k != nil; k, v = c.Next() {
			var e entrada
			if err := json.Unmarshal(v, &e); err != nil {
				return err
			}
			if fim == nil {
				lote.RaizID, varredura = e.Raiz, e.Varredura
				if e.Varredura != "" {
					lote.Varredura = &protocolo.Varredura{ID: e.Varredura}
				}
			} else if e.Raiz != lote.RaizID || e.Varredura != varredura ||
				(e.Item != nil && (len(lote.Itens) >= protocolo.ItensPorLote || tamanho+len(v) > protocolo.BytesPorLote)) {
				break
			}
			if e.Item != nil {
				if noLote[e.Item.Chave] || (e.Item.De != "" && noLote[e.Item.De]) {
					break
				}
				noLote[e.Item.Chave] = true
				if e.Item.De != "" {
					noLote[e.Item.De] = true
				}
			}
			fim = bytes.Clone(k)
			if e.Final {
				lote.Varredura.Final = true
				break
			}
			lote.Itens = append(lote.Itens, *e.Item)
			tamanho += len(v)
		}
		return nil
	})
	return
}

// Confirmar tira da fila o que o servidor recebeu.
func (ix *Indice) Confirmar(fim []byte) error {
	return ix.db.Update(func(tx *bolt.Tx) error {
		c := tx.Bucket(baldeFila).Cursor()
		for k, _ := c.First(); k != nil && bytes.Compare(k, fim) <= 0; k, _ = c.First() {
			if err := c.Delete(); err != nil {
				return err
			}
		}
		return nil
	})
}

// Totais para a saúde: arquivos e bytes indexados e quanto falta enviar.
func (ix *Indice) Totais() (arquivos, tamanho, fila int64, err error) {
	err = ix.db.View(func(tx *bolt.Tx) error {
		fila = int64(tx.Bucket(baldeFila).Stats().KeyN)
		return tx.ForEach(func(nome []byte, b *bolt.Bucket) error {
			if !bytes.HasPrefix(nome, []byte(prefixoArq)) {
				return nil
			}
			return b.ForEach(func(_, v []byte) error {
				var reg Registro
				if err := json.Unmarshal(v, &reg); err != nil {
					return err
				}
				arquivos++
				tamanho += reg.Tamanho
				return nil
			})
		})
	})
	return
}

// Vivo confere que o índice ainda responde, sem percorrê-lo.
func (ix *Indice) Vivo() error { return ix.db.View(func(*bolt.Tx) error { return nil }) }

// Esquecer apaga o que se sabia de raízes que deixaram de ser compartilhadas (o servidor já as
// tirou da busca).
func (ix *Indice) Esquecer(manter map[string]bool) error {
	return ix.db.Update(func(tx *bolt.Tx) error {
		var sair [][]byte
		_ = tx.ForEach(func(nome []byte, _ *bolt.Bucket) error {
			if bytes.HasPrefix(nome, []byte(prefixoArq)) && !manter[string(nome[len(prefixoArq):])] {
				sair = append(sair, bytes.Clone(nome))
			}
			return nil
		})
		for _, nome := range sair {
			raiz := string(nome[len(prefixoArq):])
			if err := tx.DeleteBucket(nome); err != nil {
				return err
			}
			for _, k := range []string{"completa:", "varredura:"} {
				if err := tx.Bucket(baldeMeta).Delete([]byte(k + raiz)); err != nil {
					return err
				}
			}
		}
		// Apagar enquanto se percorre pula itens: junta as chaves antes.
		fila := tx.Bucket(baldeFila)
		var velhas [][]byte
		_ = fila.ForEach(func(k, v []byte) error {
			var e entrada
			if json.Unmarshal(v, &e) == nil && !manter[e.Raiz] {
				velhas = append(velhas, bytes.Clone(k))
			}
			return nil
		})
		for _, k := range velhas {
			if err := fila.Delete(k); err != nil {
				return err
			}
		}
		return nil
	})
}
