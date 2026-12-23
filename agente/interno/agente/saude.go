package agente

import (
	"context"
	"time"

	"github.com/aphesist/heild/agente/interno/atualizacao"
	"github.com/aphesist/heild/agente/interno/config"
	"github.com/aphesist/heild/agente/interno/indice"
	"github.com/aphesist/heild/agente/interno/protocolo"
	"github.com/aphesist/heild/agente/interno/versao"
)

func (a *agente) montarSaude() protocolo.Saude {
	arquivos, tamanho, fila, err := a.indice.Totais()
	if err != nil {
		a.anotarErro("índice local: " + err.Error())
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	s := protocolo.Saude{
		VersaoAgente: versao.Versao, Arquivos: arquivos, Bytes: tamanho, FilaEnvio: fila,
		Pastas: []protocolo.PastaSaude{}, Erros: append([]string{}, a.erros...),
		PermitidasLocamente: caminhosDe(a.cfg), Atualizacao: atualizacao.Estado(a.op.Dados),
	}
	if !a.ultima.IsZero() {
		u := indice.Instante(a.ultima.UnixMilli())
		s.UltimaVarreduraEm = &u
	}
	for _, r := range a.servidor.Raizes {
		motivo := a.problemas[r.ID]
		if len(motivo) > 300 {
			motivo = motivo[:300]
		}
		s.Pastas = append(s.Pastas, protocolo.PastaSaude{RaizID: r.ID, OK: motivo == "", Motivo: motivo})
	}
	return s
}

func (a *agente) saude(ctx context.Context) {
	relogio := time.NewTicker(time.Minute)
	defer relogio.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-relogio.C:
		case <-a.pedirSaude:
		}
		if err := a.cliente.Saude(ctx, a.montarSaude()); err != nil {
			a.falhou(ctx, "enviar a saúde", err)
		} else {
			a.respondeu()
		}
		// No máximo um envio a cada 5 s.
		select {
		case <-ctx.Done():
			return
		case <-time.After(5 * time.Second):
		}
	}
}

// atualizar procura versão nova: um pouco depois de subir e a cada 6 horas.
func (a *agente) atualizar(ctx context.Context) {
	espera, depois := time.Minute, 6*time.Hour
	if m := a.cfg.AtualizacaoMinutos; m > 0 {
		espera = time.Duration(m * float64(time.Minute))
		depois = espera
	}
	for esperar(ctx, espera) {
		espera = depois
		// O canal é o fixado nesta máquina, não o que o servidor mandar.
		nova, err := atualizacao.Procurar(ctx, a.cliente, a.op.Dados, a.cfg.CanalAtualizacao)
		if err != nil {
			a.falhou(ctx, "atualização", err)
			sinalizar(a.pedirSaude)
			continue
		}
		if nova != "" && a.op.Atualizado != nil {
			a.log.Info("versão nova conferida; trocando", "versao", nova)
			a.op.Atualizado()
			return
		}
	}
}

func caminhosDe(c config.Config) []string {
	var p []string
	for _, x := range c.Declaradas() {
		p = append(p, x.Caminho)
	}
	return p
}
