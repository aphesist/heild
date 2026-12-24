import { autorizar, camposEditaveis, canonizar, ENTIDADES_F1, recusaDaLinha, REGRAS_DE_ESCRITA, ErroPermissao, ErroRegra, idDoAtor, motivoDaPessoa, nomeDoAtor, registrarEvento, type ComandoValidado, type Contexto, type NomeTabela, type Registro } from '@heild/dominio'
import { PrecisaCarregar, type BancoServidor } from './banco-servidor.ts'
import { conferirObrigatorias } from './colunas.ts'
import { ErroApi } from './erro.ts'
import { repositorioDaTabela } from './operacoes.ts'
import { portaFechada, recusar } from './porta-generica.ts'

type ComandoLinhas = Extract<ComandoValidado, { tipo: 'linhas' }>

/**
 * Nas tabelas da F1, a linha que a tela regrava direto só pode mudar campos editáveis (os
 * da ferramenta `x.atualizar`): estado, setor, responsável e cliente mudam pela transição.
 * Fica de fora o cartão de aprovação, cuja lista de quem aprova a regra de alçada do BPO
 * (S08c, fase F6) ainda reescreve pela tela.
 */
const LIVRES = new Set(['id', 'escritorio_id', 'criado_em', 'atualizado_em', 'versao_linha', 'ordem'])
const editaveisDaLinha = new Map(ENTIDADES_F1.filter((e) => e.tabela !== 'cartao_aprovacao').map((e) => [e.tabela as string, e]))

/**
 * Escrita que a tela fez direto numa transação, fora de um repositório (o motor da
 * demonstração, a loja, algumas telas do BPO e do Financeiro). O servidor não grava
 * linha nenhuma sem regra: cada uma passa pelo repositório da tabela dela.
 *
 * - Linha nova: autorizada com a ferramenta `criar` da tabela; linha que existe: com a
 *   `atualizar`, depois da regra `antesDeAtualizar` (mensagem interna guarda versões,
 *   evento é imutável) e da `validar`.
 * - Remoção: só onde a regra deixa (`exclusao: 'definitiva'`), com a ferramenta `excluir`.
 * - Evento que a tela escreveu (atividade registrada, aviso do BPO): autorizado pela
 *   ferramenta dele e regravado com o ator da sessão (quem age vem do token, nunca da linha).
 * - Sem evento da tela, o servidor grava um (R2: todo efeito gera evento), fora da linha do tempo.
 */
export function aplicarLinhas(bs: BancoServidor, ctx: Contexto, c: ComandoLinhas): { gravadas: number; removidas: number } {
  const fechada = portaFechada()
  if (fechada) {
    // O evento é da ferramenta que fez a mudança; e só se apaga por aqui o que a declaração deixa.
    for (const g of c.gravar) if (g.tabela === 'evento') recusar('evento', '')
    for (const x of c.remover) if (!REGRAS_DE_ESCRITA[x.tabela as NomeTabela]?.outras?.includes('excluir')) recusar(x.tabela, '')
  }
  const eventosDaTela = c.gravar.filter((g) => g.tabela === 'evento')
  const outras = c.gravar.filter((g) => g.tabela !== 'evento')
  const autorizarCom = (ferramenta: string, linha: Partial<Registro>, alvo: { setor_id?: string | null; cliente_id?: string | null }) => {
    const d = autorizar(ctx, ferramenta, alvo)
    if (!d.permitido) throw new ErroPermissao(ferramenta, d.motivo)
    void linha
  }
  bs.transacao((tx) => {
    c.gravar.forEach((g, i) => {
      if (typeof g.linha.id !== 'string' || !g.linha.id) throw new ErroApi('ENTRADA_INVALIDA', { campo: `comando.gravar.${i}.linha.id`, mensagem: 'Toda linha precisa do id.' })
    })
    for (const g of outras) {
      const repo = repositorioDaTabela(g.tabela)
      if (!repo) throw new ErroApi('TABELA_SEM_REGRA', { campo: g.tabela, mensagem: `A tabela ${g.tabela} não tem repositório: não se grava nela pela API.` })
      const r = repo.regras
      const id = g.linha.id as string
      const antes = tx.obter(g.tabela as NomeTabela, id) as Registro | undefined
      const recusa = fechada ? recusaDaLinha(REGRAS_DE_ESCRITA[g.tabela as NomeTabela], g.linha as Record<string, unknown>, antes as Record<string, unknown> | undefined, (a, b) => canonizar(a) === canonizar(b)) : null
      if (recusa !== null) recusar(g.tabela, recusa)
      let linha = { ...(antes ?? {}), ...g.linha, id } as Registro
      const entidade = antes ? editaveisDaLinha.get(g.tabela) : undefined
      if (entidade) {
        const editaveis = camposEditaveis(entidade)
        const fora = Object.keys(g.linha).filter((k) => !LIVRES.has(k) && !editaveis.has(k) && canonizar((g.linha as Record<string, unknown>)[k] ?? null) !== canonizar((antes as unknown as Record<string, unknown>)[k] ?? null))
        if (fora.length) throw new ErroApi('USE_FERRAMENTA_TIPADA', { campo: `${g.tabela}.${fora[0]}`, mensagem: `${g.tabela}.${fora.join(', ')} não muda por linha: use a ferramenta da transição.` })
      }
      const ferramenta = antes ? r.ferramentas.atualizar : r.ferramentas.criar
      // A mensagem do CRM só entra por linha na demonstração, pelo motor simulado, que atende todo setor na sessão de quem estiver na tela.
      autorizarCom(ferramenta, linha, g.tabela === 'mensagem' ? {} : (r.alvo?.(linha as never) ?? {}))
      if (antes && r.antesDeAtualizar) linha = r.antesDeAtualizar(antes as never, linha as never, ctx) as Registro
      const dePessoa = antes ? motivoDaPessoa(r, ctx, antes as never, linha as never) : null
      if (dePessoa) throw new ErroApi('USE_FERRAMENTA_TIPADA', { campo: g.tabela, mensagem: `${dePessoa.motivo} Use ${ferramenta}, que abre o cartão.` })
      let erro: string | null | undefined
      try {
        erro = r.validar?.(linha as never)
      } catch (e) {
        // A regra contava com um campo que não veio: diz qual. O resto o banco recusa, depois das permissões.
        if (e instanceof TypeError) conferirObrigatorias(g.tabela, linha as unknown as Record<string, unknown>)
        throw e
      }
      if (erro) throw new ErroRegra(erro)
      tx.gravar(g.tabela as NomeTabela, linha as never)
      if (!eventosDaTela.length && !r.semEvento) {
        registrarEvento(tx, ctx, {
          nome: `${g.tabela}.${antes ? 'atualizar' : 'criar'}`,
          ferramenta,
          resultado_ref: id,
          texto: `${nomeDoAtor(ctx.ator)} ${antes ? 'atualizou' : 'criou'} ${r.artigo} ${safeRotulo(r.rotulo, linha)}`,
          visivel_na_linha_do_tempo: false,
          ...(r.alvo?.(linha as never) ?? {}),
        })
      }
    }
    for (const x of c.remover) {
      const repo = repositorioDaTabela(x.tabela)
      if (!repo) throw new ErroApi('TABELA_SEM_REGRA', { campo: x.tabela })
      const r = repo.regras
      if (x.tabela === 'evento' || r.exclusao === 'proibida') throw new ErroRegra(r.motivoExclusaoProibida ?? 'Isso não se apaga (Fundações R7). Arquive ou cancele com motivo.', 'EXCLUSAO_PROIBIDA')
      const antes = tx.obter(x.tabela as NomeTabela, x.id) as Registro | undefined
      if (!antes) continue
      // O aviso é o registro do que a pessoa soube: ninguém apaga o de outra, nem o de sistema (segurança).
      const aviso = antes as unknown as { destinatario_ids?: string[]; categoria?: string }
      if (x.tabela === 'notificacao' && (aviso.categoria === 'sistema' || aviso.destinatario_ids?.length !== 1 || aviso.destinatario_ids[0] !== idDoAtor(ctx.ator))) throw new ErroPermissao('notificacao.ler', 'O aviso é de outra pessoa, de várias ou do sistema: não se apaga.')
      const ferramenta = r.ferramentas.excluir ?? r.ferramentas.atualizar
      autorizarCom(ferramenta, antes, r.alvo?.(antes as never) ?? {})
      tx.remover(x.tabela as NomeTabela, x.id)
      if (!r.semEvento) registrarEvento(tx, ctx, { nome: `${x.tabela}.excluir`, ferramenta, resultado_ref: x.id, texto: `${nomeDoAtor(ctx.ator)} excluiu ${r.artigo} ${safeRotulo(r.rotulo, antes)}`, argumentos_resumo: { excluido: safeRotulo(r.rotulo, antes) }, ...(r.alvo?.(antes as never) ?? {}) })
    }
    for (const g of eventosDaTela) {
      const e = g.linha as Record<string, unknown>
      if (tx.obter('evento', e.id as string)) throw new ErroRegra('O registro de eventos é imutável: correção é um evento novo (5.2).', 'IMUTAVEL')
      const ferramenta = typeof e.ferramenta === 'string' ? e.ferramenta : 'evento.listar'
      const alvo = { setor_id: (e.setor_id as string | null) ?? null, cliente_id: (e.cliente_id as string | null) ?? null }
      autorizarCom(ferramenta, e as never, alvo)
      // Só o que descreve o fato vem da tela; quem, quando, nível e resultado são do servidor.
      registrarEvento(tx, ctx, {
        id: e.id as string,
        nome: String(e.nome ?? 'atividade.registrar').slice(0, 120),
        ferramenta,
        texto: String(e.texto ?? '').slice(0, 2000),
        resultado_ref: (e.resultado_ref as string | null) ?? null,
        argumentos_resumo: (e.argumentos_resumo as Record<string, unknown> | undefined) ?? undefined,
        visivel_na_linha_do_tempo: e.visivel_na_linha_do_tempo !== false,
        ...alvo,
      })
    }
  })
  return { gravadas: c.gravar.length, removidas: c.remover.length }
}

function safeRotulo(rotulo: (r: never) => string, linha: unknown): string {
  try {
    return rotulo(linha as never)
  } catch (e) {
    if (e instanceof PrecisaCarregar) throw e
    return String((linha as { id?: unknown }).id ?? '')
  }
}
