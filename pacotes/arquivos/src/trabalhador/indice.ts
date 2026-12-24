import { novoIdPadrao, nomeNaTrilha, regraDoDocumento, setorDoDocumento } from '@heild/dominio'
import type { Tx } from '@heild/processos'
import { semIdentificacao, suspeitaDePessoal } from '../acesso.ts'
import type { Base } from '../ambiente.ts'
import { ErroConector, ItemOrigemEsquema, LIMITES_CONECTOR, type ItemOrigem, type MudancaOrigem } from '../armazenamento/contrato.ts'
import { FILAS_ARQUIVOS as F, type JobRaiz } from '../filas.ts'
import { idDaPastaCliente } from '../ferramentas/armazenamento.ts'
import { chaveDoDocumento, competenciaDaTela, lerCaminho, naPastaDoEscritorio, pessoalNoNome, TAMANHO_MAXIMO, tipoPelaExtensao, tipoPeloNome, type Marca } from '../regras.ts'
import { avisarSemCopia, carregarMarcas, comPrazo, conectorDaRaiz, em, jsonOuNulo, pedir, posicao, sistema, type L } from './comum.ts'
import { avisarPessoal, sendoAtualizado, trocarAnterior } from './documentos.ts'
import { legivel } from './leitor.ts'

/**
 * O índice sem cópia (ARMAZENAMENTO.md, seções 1 e 3): lê a origem página por página e mantém
 * `documento` e `documento_arquivo` iguais a ela. Nunca escreve nem apaga nada na origem.
 *
 *   - arquivo novo → documento; o cliente vem da pasta do primeiro nível (CNPJ no nome, decisão do
 *     raio-X ou nome igual); sem dono claro, fica em conferência e o cliente não vê. Achado pelo CNPJ
 *     ou pelo nome é palpite: o cliente só vê depois de uma pessoa confirmar a pasta no raio-X;
 *   - mesmo `id_externo` com outro conteúdo → versão nova, e a anterior sai da lista quando a nova é lida;
 *   - mudou de lugar → acompanha; se a pasta agora é de outro cliente, vai para conferência;
 *   - sumiu → fica no índice, marcado "sem os bytes" desde quando.
 */
export interface Resumo { novos: number; versoes: number; movidos: number; ausentes: number; em_conferencia: number }

interface Donos { porDocumento: Map<string, string | null>; porNome: Map<string, string | null>; decididas: Map<string, string | null> }
const chaveNome = (s: string) => s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

async function carregarDonos(tx: Tx, raiz_id: string): Promise<Donos> {
  const clientes = await tx`select id, nome, documento from cliente where arquivado_em is null`
  const d: Donos = { porDocumento: new Map(), porNome: new Map(), decididas: new Map() }
  // Dois clientes com a mesma chave: ninguém é dono claro.
  const por = (m: Map<string, string | null>, k: string, id: string) => k && m.set(k, m.has(k) ? null : id)
  for (const c of clientes) {
    por(d.porDocumento, chaveDoDocumento(c.documento as string | null) ?? '', c.id)
    por(d.porNome, chaveNome(String(c.nome)), c.id)
  }
  for (const p of await tx`select id, cliente_id from pasta_cliente where raiz_id = ${raiz_id}`) d.decididas.set(p.id, p.cliente_id)
  return d
}

type Dono = { ignorar: true } | { cliente_id: string | null; claro: boolean; confirmado: boolean }
function donoDe(d: Donos, raiz: L, caminho: string) {
  // As pastas em que a Heild grava têm a mesma árvore, um nível abaixo.
  const gravavel = [raiz.pasta_recebidos, raiz.pasta_entregas].find((g) => caminho.startsWith(`${g}/`))
  const lido = lerCaminho(gravavel ? caminho.slice(gravavel.length + 1) : caminho)
  let dono: Dono
  const decidida = lido.pasta_cliente === null ? undefined : d.decididas.get(idDaPastaCliente(raiz.id, lido.pasta_cliente))
  if (decidida === null) dono = { ignorar: true }
  else if (decidida) dono = { cliente_id: decidida, claro: true, confirmado: true }
  else if (lido.pasta_cliente === '_escritorio') dono = { cliente_id: null, claro: true, confirmado: true }
  else {
    const id = (lido.documento && d.porDocumento.get(lido.documento)) || d.porNome.get(chaveNome(lido.pasta_cliente ?? '')) || null
    dono = { cliente_id: id, claro: Boolean(id), confirmado: false }
  }
  return { lido, dono }
}

/**
 * Dá o cliente a um documento já conhecido. O banco pode recusar o de um e-mail sem remetente confirmado
 * (gatilho `remetente_provado`, BE-E6): só ele fica como está, e a página segue.
 */
async function darCliente(tx: Tx, doc: L, cliente_id: string | null): Promise<boolean> {
  try {
    await tx.savepoint((sp) => sp`update documento set cliente_id = ${cliente_id}, metadados = metadados - 'do_escritorio' where id = ${doc.id}`)
  } catch (e) {
    if ((e as { code?: string }).code !== '23001') throw e
    return false
  }
  doc.cliente_id = cliente_id
  await tx`update documento_arquivo set cliente_id = ${cliente_id} where id = ${doc.id}`
  return true
}

export async function aplicarItens(b: Base, tx: Tx, escritorio_id: string, raiz: L, donos: Donos, itens: ItemOrigem[], r: Resumo, adiados: ItemOrigem[] | null = null) {
  if (!itens.length) return
  // Duas varreduras da mesma raiz se encontram (a do relógio e a que alguém pediu): a segunda espera a página da primeira, e a vê.
  await tx`select pg_advisory_xact_lock(hashtextextended(${`armazenamento.varrer:${escritorio_id}:${raiz.id}`}, 0))`
  const doBanco = await tx`select a.id, a.id_externo, a.caminho_origem, a.versao_externa, a.bytes_ausentes_desde, a.gravacao, a.pasta, a.pasta_fixada, a.visibilidade_forcada, a.visibilidade_motivo, a.visibilidade_por, a.estado, a.conferencia, a.conferencia_detalhe, a.dono_confirmado, a.sha256_origem
    from documento_arquivo a where a.raiz_id = ${raiz.id} and (a.id_externo = any(${itens.map((i) => i.id_externo)}) or a.caminho_origem = any(${itens.map((i) => i.caminho)}))`
  const porId = new Map(doBanco.filter((x) => x.id_externo).map((x) => [String(x.id_externo), x as L]))
  const porCaminho = new Map<string, L>()
  // Quem saiu da lista por ter virado versão (sem id e já gravado) não disputa o caminho.
  for (const x of doBanco) if (x.caminho_origem && (x.id_externo || x.gravacao === 'pendente')) porCaminho.set(String(x.caminho_origem), x as L)

  const resolvido = (i: ItemOrigem) => {
    const { dono } = donoDe(donos, raiz, i.caminho)
    return 'ignorar' in dono || dono.confirmado
  }
  const mudancas: { i: ItemOrigem; a: L | null }[] = []
  for (const i of itens) {
    const pelo_id = porId.get(i.id_externo)
    const a = pelo_id ?? porCaminho.get(i.caminho) ?? null
    if (a && !a.id_externo) continue // a gravação em curso conclui a dela
    // Outro arquivo no lugar de um conhecido: ou foi salvo de novo com outro id, ou o conhecido só
    // mudou de lugar e ainda vai aparecer. Decide no fim, com todos os movidos já anotados.
    if (a && !pelo_id && !a.bytes_ausentes_desde && adiados) {
      adiados.push(i)
      continue
    }
    if (a && a.conferencia !== 'cliente_desconhecido' && (a.dono_confirmado || !resolvido(i)) && a.caminho_origem === i.caminho && a.versao_externa === i.versao_externa && a.id_externo === i.id_externo && !a.bytes_ausentes_desde) continue
    mudancas.push({ i, a })
  }
  if (!mudancas.length) return
  const documentos = new Map((await tx`select * from documento where id = any(${mudancas.flatMap((m) => (m.a ? [String(m.a.id)] : []))}) for update`).map((d) => [String(d.id), d as L]))
  const posicoes = mudancas.map((m) => ({ ...m, ...donoDe(donos, raiz, m.i.caminho), antes: m.a ? donoDe(donos, raiz, m.a.caminho_origem ?? '') : null }))
  const marcas = await carregarMarcas(tx, posicoes.flatMap((p) => [{ pasta: p.lido.pasta, cliente_id: 'ignorar' in p.dono ? null : p.dono.cliente_id }, ...(p.a ? [{ pasta: p.a.pasta, cliente_id: documentos.get(p.a.id)?.cliente_id ?? null }] : [])]))
  const ctx = sistema(escritorio_id)
  const ler: string[] = []
  const novos: L[] = []
  const novosArquivos: L[] = []

  for (const { i, a, lido, dono, antes } of posicoes) {
    if (!a) {
      if ('ignorar' in dono) continue
      const linha = montar(escritorio_id, raiz, i, lido, dono, marcas)
      novos.push(linha.doc)
      novosArquivos.push(linha.arq)
      if (linha.arq.leitura_estado === 'pendente') ler.push(linha.doc.id)
      r.novos++
      if (!dono.claro) r.em_conferencia++
      continue
    }
    const doc = documentos.get(String(a.id))
    if (!doc) continue
    const mudouConteudo = a.versao_externa !== i.versao_externa && !(i.sha256 && (i.sha256 === doc.hash_sha256 || i.sha256 === a.sha256_origem))
    const mudouLugar = a.caminho_origem !== i.caminho
    // O dono só muda quando a PASTA mudou de dono; o que uma pessoa decidiu aqui continua valendo.
    const novoDono = mudouLugar && !(a.dono_confirmado === false && 'confirmado' in dono && dono.confirmado) && a.conferencia !== 'cliente_desconhecido' && !('ignorar' in dono) && antes && (('ignorar' in antes.dono) || antes.dono.cliente_id !== dono.cliente_id) && dono.cliente_id !== (doc.cliente_id ?? null) ? dono : null
    // Palpite que uma pessoa resolveu no raio-X: confirma, corrige o cliente ou manda ignorar.
    const palpite = a.dono_confirmado === false && a.conferencia === null
    if (palpite && !('ignorar' in dono) && dono.confirmado && (dono.cliente_id === (doc.cliente_id ?? null) || (await darCliente(tx, doc, dono.cliente_id)))) {
      a.dono_confirmado = true
      a.conferencia_detalhe = null
    }
    // Estava sem dono e agora tem (raio-X decidido, cliente cadastrado) ou foi mandado ignorar.
    const semDono = a.conferencia === 'cliente_desconhecido'
    if ((semDono || palpite) && 'ignorar' in dono) {
      await tx`update documento set arquivado_em = now(), visivel_ao_cliente = false where id = ${doc.id}`
      await tx`update documento_arquivo set conferencia = null, conferencia_detalhe = null where id = ${doc.id}`
      await trocarAnterior(tx, String(doc.id))
      continue
    }
    if (semDono && 'claro' in dono) {
      if (!dono.claro && !mudouConteudo && !mudouLugar && !a.bytes_ausentes_desde) continue
      if (dono.claro && (await darCliente(tx, doc, dono.cliente_id))) {
        a.conferencia = null
        a.conferencia_detalhe = dono.confirmado ? null : { pasta: lido.pasta_cliente }
        a.dono_confirmado = dono.confirmado
        const processa = raiz.processar && i.tamanho > 0 && i.tamanho <= TAMANHO_MAXIMO && legivel(doc.mime)
        await tx`update documento_arquivo set leitura_estado = ${processa ? 'pendente' : 'sem_leitor'} where id = ${doc.id}`
        await tx`update documento set extras = coalesce(extras, '{}'::jsonb) || ${tx.json({ leitura: processa ? 'pendente' : 'a_confirmar' })} where id = ${doc.id} and coalesce(extras->>'leitura', '') not in ('conferida', 'sem_leitor')`
        if (processa && !mudouConteudo) ler.push(String(doc.id))
      }
    }
    const arq: L = {
      ...a, id_externo: i.id_externo, caminho_origem: i.caminho, versao_externa: i.versao_externa, bytes_ausentes_desde: null,
      pasta: mudouLugar && !a.pasta_fixada ? lido.pasta : a.pasta,
      // O que a Heild gravou e uma pessoa mudou de pasta no armazenamento: a pasta é escolha dela.
      pasta_fixada: a.pasta_fixada || (mudouLugar && doc.origem !== 'nuvem_escritorio'),
      ...(novoDono ? { conferencia: 'cliente_mudou', conferencia_detalhe: { cliente_sugerido: novoDono.cliente_id } } : {}),
    }
    if (novoDono) r.em_conferencia++
    if (mudouLugar) r.movidos++
    if (mudouConteudo) {
      // Versão nova: o documento antigo fica (com as entregas e o hash dele) e sai da lista quando ela é lida.
      const n = montar(escritorio_id, raiz, i, lido, { cliente_id: doc.cliente_id ?? null, claro: true, confirmado: a.dono_confirmado }, marcas)
      Object.assign(n.doc, { tipo: doc.tipo, competencia: doc.competencia, versao: Number(doc.versao) + 1, versao_de: doc.id, tarefa_id: doc.tarefa_id, mensagem_id: doc.mensagem_id ?? null, cliente_id: doc.cliente_id ?? null })
      Object.assign(n.arq, { cliente_id: doc.cliente_id ?? null, pasta: arq.pasta, pasta_fixada: arq.pasta_fixada, visibilidade_forcada: a.visibilidade_forcada, visibilidade_motivo: a.visibilidade_motivo, visibilidade_por: a.visibilidade_por, conferencia: arq.conferencia, conferencia_detalhe: semIdentificacao(arq.conferencia_detalhe), dono_confirmado: a.dono_confirmado })
      const p = posicao(n.doc, n.arq, marcas)
      n.doc.visivel_ao_cliente = p.visivel
      n.doc.extras = { area: p.area, pasta: arq.pasta, leitura: n.doc.extras.leitura, ...(n.doc.extras.triar ? { triar: true } : {}), tipo_deduzido: doc.extras?.tipo_deduzido === true, ...((suspeitaDePessoal(doc) ?? n.doc.extras.tipo_sugerido) ? { tipo_sugerido: suspeitaDePessoal(doc) ?? n.doc.extras.tipo_sugerido, triar: true } : {}) }
      await tx`update documento_arquivo set id_externo = null, bytes_ausentes_desde = ${a.bytes_ausentes_desde ?? new Date().toISOString()} where id = ${doc.id}`
      await tx`update documento set extras = coalesce(extras, '{}'::jsonb) || ${tx.json({ versao_nova: n.doc.id })} where id = ${doc.id}`
      await inserir(tx, [n.doc], [n.arq])
      await trocarAnterior(tx, String(n.doc.id))
      if (doc.visivel_ao_cliente && doc.cliente_id) {
        const [x] = await tx`select d.arquivado_em, d.extras, a.id_externo, a.chave_entrega, a.entrega_expira_em, a.chave_processamento, a.processamento_expira_em, a.busca_erro, a.gravacao from documento d join documento_arquivo a on a.id = d.id where d.id = ${doc.id}`
        if (x && sendoAtualizado(x, x)) await avisarSemCopia(tx, doc)
      }
      if (n.arq.leitura_estado === 'pendente') ler.push(n.doc.id)
      r.versoes++
      await b.eventos.gravar(tx, ctx, { setor: setorDoDocumento(doc), nome: 'documento.versao', ferramenta: 'armazenamento.varrer', nivel: 'executar', resultado: 'ok', texto: `Achou uma versão nova de ${nomeNaTrilha(doc)}`, cliente_id: doc.cliente_id, resultado_ref: n.doc.id, argumentos_resumo: { versao_de: doc.id, versao: n.doc.versao } })
      continue
    }
    const p = posicao(doc, arq, marcas)
    // Saiu de `_escritorio`: deixa de ser do escritório até uma pessoa dizer de novo.
    if (doc.metadados?.do_escritorio !== undefined && !naPastaDoEscritorio(i.caminho, raiz)) await tx`update documento set metadados = metadados - 'do_escritorio' where id = ${doc.id}`
    await tx`update documento_arquivo set id_externo = ${i.id_externo}, caminho_origem = ${i.caminho}, versao_externa = ${i.versao_externa}, modificado_em = ${i.modificado_em}, bytes_ausentes_desde = null, pasta = ${arq.pasta}, pasta_fixada = ${arq.pasta_fixada}, dono_confirmado = ${a.dono_confirmado}, sha256_origem = ${i.sha256},
      conferencia = ${arq.conferencia ?? null}, conferencia_detalhe = ${jsonOuNulo(tx, arq.conferencia_detalhe)} where id = ${doc.id}`
    await tx`update documento set nome_arquivo = ${mudouLugar ? lido.nome : doc.nome_arquivo}, caminho = ${i.caminho}, visivel_ao_cliente = ${p.visivel}, extras = coalesce(extras, '{}'::jsonb) || ${tx.json({ area: p.area, pasta: arq.pasta })} where id = ${doc.id}`
    if (doc.versao_de) await trocarAnterior(tx, String(doc.id))
    if (novoDono) await b.eventos.gravar(tx, ctx, { setor: setorDoDocumento(doc), nome: 'documento.cliente_mudou', ferramenta: 'armazenamento.varrer', nivel: 'executar', resultado: 'ok', texto: `${nomeNaTrilha(doc)} foi para a pasta de outro cliente: precisa de conferência`, cliente_id: doc.cliente_id, resultado_ref: doc.id })
  }
  await inserir(tx, novos, novosArquivos)
  // O arquivo novo que o leitor não lê e cujo nome diz que é de pessoal: o DP precisa saber. Na primeira varredura seriam milhares.
  if (raiz.varrida_em) for (const d of novos) if (d.extras.leitura === 'a_confirmar' && d.extras.tipo_sugerido) await avisarPessoal(tx, String(d.id), 'O nome de um arquivo novo na pasta do escritório diz que ele é de pessoal.')
  for (const id of ler) await pedir(b, tx, F.ler, { escritorio_id, documento_id: id }, { singleton: id, prioridade: 5 })
}

function montar(escritorio_id: string, raiz: L, i: ItemOrigem, lido: ReturnType<typeof lerCaminho>, dono: { cliente_id: string | null; claro: boolean; confirmado: boolean }, marcas: (id: string) => Marca | undefined) {
  const id = novoIdPadrao('doc')
  const tipo = tipoPeloNome(lido.nome)
  const mime = tipoPelaExtensao(lido.nome) ?? 'application/octet-stream'
  const processa = raiz.processar && dono.claro && i.tamanho > 0 && i.tamanho <= TAMANHO_MAXIMO && legivel(mime)
  const doc: L = {
    escritorio_id, id, cliente_id: dono.cliente_id, tipo, competencia: competenciaDaTela(lido.competencia), nome_arquivo: lido.nome, mime, tamanho_bytes: i.tamanho, hash_sha256: 'nao_calculado', origem: 'nuvem_escritorio',
    enviado_por_tipo: 'sistema', enviado_por_id: null, backend_id: `arq:${raiz.id}`, caminho: i.caminho, visivel_ao_cliente: false, versao: 1, versao_de: null, tarefa_id: null, extras: {},
  }
  const arq: L = {
    escritorio_id, id, cliente_id: dono.cliente_id, estado: 'disponivel', pasta: lido.pasta, pasta_fixada: false, visibilidade_forcada: null, visibilidade_motivo: null, visibilidade_por: null, conferencia: dono.claro ? null : 'cliente_desconhecido', conferencia_detalhe: dono.confirmado ? null : { pasta: lido.pasta_cliente }, dono_confirmado: dono.confirmado,
    raiz_id: raiz.id, id_externo: i.id_externo, caminho_origem: i.caminho, versao_externa: i.versao_externa, sha256_origem: i.sha256, modificado_em: i.modificado_em, leitura_estado: processa ? 'pendente' : 'sem_leitor',
  }
  const p = posicao(doc, arq, marcas)
  // O que não vai ao leitor espera uma pessoa dizer o tipo, e o nome é a única testemunha de que é de pessoal.
  const suspeita = processa || regraDoDocumento({ tipo }) ? null : pessoalNoNome(lido.nome)
  Object.assign(doc, { visivel_ao_cliente: p.visivel, extras: { area: p.area, pasta: lido.pasta, tipo_deduzido: true, ...(raiz.varrida_em ? {} : { primeira_varredura: true }), leitura: processa ? 'pendente' : 'a_confirmar', ...(!processa && p.visivel ? { triar: true } : {}), ...(suspeita ? { tipo_sugerido: suspeita, triar: true } : {}) } })
  return { doc, arq }
}

async function inserir(tx: Tx, docs: L[], arqs: L[]) {
  if (!docs.length) return
  await tx`insert into documento ${tx(docs.map((d) => ({ ...d, extras: tx.json(d.extras) })) as never)}`
  await tx`insert into documento_arquivo ${tx(arqs.map((a) => ({ ...a, conferencia_detalhe: jsonOuNulo(tx, a.conferencia_detalhe) })) as never)}`
  // A busca acha pelo nome antes de o conteúdo ser lido.
  await tx`update documento_arquivo a set texto_busca = setweight(to_tsvector('portuguese', regexp_replace(d.nome_arquivo, '[_.()-]+', ' ', 'g')), 'A') from documento d where d.escritorio_id = a.escritorio_id and d.id = a.id and a.id = any(${docs.map((d) => String(d.id))})`
}

async function marcarAusentes(tx: Tx, raiz_id: string, ids: string[]) {
  if (!ids.length) return 0
  const r = await tx`update documento_arquivo set bytes_ausentes_desde = now() where raiz_id = ${raiz_id} and id_externo = any(${ids}) and bytes_ausentes_desde is null returning id`
  return r.length
}

/** Uma passada: a listagem inteira (primeira vez, ou origem que não avisa) ou só o que mudou. */
export async function varrer(b: Base, j: JobRaiz): Promise<Resumo | null> {
  const c = await conectorDaRaiz(b, j.escritorio_id, j.raiz_id)
  if (!c) return null
  const { raiz, conector } = c
  const r: Resumo = { novos: 0, versoes: 0, movidos: 0, ausentes: 0, em_conferencia: 0 }
  const limite = LIMITES_CONECTOR.itens_por_pagina
  const guardar = (tx: Tx, m: { cursor_mudancas?: string | null; fim?: boolean }) =>
    tx`update raiz_armazenamento set cursor_mudancas = ${m.cursor_mudancas === undefined ? raiz.cursor_mudancas : m.cursor_mudancas}, varrida_em = ${m.fim ? new Date().toISOString() : raiz.varrida_em} where id = ${raiz.id}`
  try {
    let porMudancas = Boolean(raiz.cursor_mudancas)
    if (porMudancas) {
      try {
        let cursor = String(raiz.cursor_mudancas)
        for (let mais = true; mais; ) {
          const p = await comPrazo(60_000, (s) => conector.mudancas({ raiz_id: raiz.id, cursor, limite }, s))
          await em(b, j.escritorio_id, async (tx) => {
            const donos = await carregarDonos(tx, raiz.id)
            const { gravados, removidos } = separar(p.mudancas, raiz.id)
            r.ausentes += await marcarAusentes(tx, raiz.id, removidos)
            const adiados: ItemOrigem[] = []
            await aplicarItens(b, tx, j.escritorio_id, raiz, donos, gravados, r, adiados)
            await aplicarItens(b, tx, j.escritorio_id, raiz, donos, adiados, r)
            // O cursor anda na mesma transação do índice: se cair no meio, a página vem de novo.
            await guardar(tx, { cursor_mudancas: p.cursor })
          })
          cursor = p.cursor
          mais = p.tem_mais
        }
      } catch (e) {
        if (!(e instanceof ErroConector) || e.codigo !== 'CURSOR_VENCIDO') throw e
        porMudancas = false
      }
    }
    if (!porMudancas) {
      const vistos = new Set<string>()
      const adiados: ItemOrigem[] = []
      let cursor: string | null = null
      let novo: string | null = null
      do {
        const p = await comPrazo(60_000, (s) => conector.listar({ raiz_id: raiz.id, cursor, limite }, s))
        const itens = p.itens.filter((i) => i.raiz_id === raiz.id && ItemOrigemEsquema.safeParse(i).success)
        for (const i of itens) vistos.add(i.id_externo)
        await em(b, j.escritorio_id, async (tx) => aplicarItens(b, tx, j.escritorio_id, raiz, await carregarDonos(tx, raiz.id), itens, r, adiados))
        if (p.proximo !== null && p.proximo === cursor) throw new ErroConector('CURSOR_VENCIDO', 'A listagem não avançou.')
        cursor = p.proximo
        novo = p.cursor_mudancas
      } while (cursor !== null)
      for (let k = 0; k < adiados.length; k += limite) await em(b, j.escritorio_id, async (tx) => aplicarItens(b, tx, j.escritorio_id, raiz, await carregarDonos(tx, raiz.id), adiados.slice(k, k + limite), r))
      // Só a listagem inteira prova que um arquivo sumiu.
      let depois = ''
      for (;;) {
        const lote = await em(b, j.escritorio_id, async (tx) => {
          const ls = await tx`select id, id_externo from documento_arquivo where raiz_id = ${raiz.id} and id_externo is not null and bytes_ausentes_desde is null and atualizado_em < ${raiz.agora} and id > ${depois} order by id limit 2000`
          r.ausentes += await marcarAusentes(tx, raiz.id, ls.map((l) => String(l.id_externo)).filter((x) => !vistos.has(x)))
          return ls
        })
        if (lote.length < 2000) break
        depois = String(lote.at(-1)!.id)
      }
      await em(b, j.escritorio_id, (tx) => guardar(tx, { cursor_mudancas: novo }))
      raiz.cursor_mudancas = novo
    }
    await em(b, j.escritorio_id, async (tx) => {
      const [atual] = await tx`select cursor_mudancas from raiz_armazenamento where id = ${raiz.id}`
      await guardar(tx, { cursor_mudancas: atual?.cursor_mudancas ?? null, fim: true })
      await tx`update conexao_armazenamento set ultimo_erro = null, vista_em = now() where id = ${raiz.conexao_id}`
      if (r.novos + r.versoes + r.movidos + r.ausentes) {
        await b.eventos.gravar(tx, sistema(j.escritorio_id), { nome: 'armazenamento.varrido', ferramenta: 'armazenamento.varrer', nivel: 'executar', resultado: 'ok', texto: `Atualizou o índice de arquivos: ${r.novos} novos, ${r.versoes} versões, ${r.movidos} movidos, ${r.ausentes} fora da pasta`, resultado_ref: raiz.id, argumentos_resumo: r })
      }
      // O que falhou e não se repetia sozinho (pasta sem permissão, disco cheio) tenta de novo a cada 6 horas.
      await tx`update documento_arquivo set gravacao = 'pendente' where gravacao = 'falhou' and estado = 'disponivel' and chave_processamento is not null and (gravacao_falhou_em is null or gravacao_falhou_em < now() - interval '6 hours')`
      // O que ficou esperando o armazenamento voltar (ou ser configurado) entra na fila de novo.
      for (const d of await tx`select a.id from documento_arquivo a where a.gravacao = 'pendente' and a.estado = 'disponivel' order by a.criado_em limit 500`) await pedir(b, tx, F.gravarOrigem, { escritorio_id: j.escritorio_id, documento_id: d.id }, { singleton: d.id })
    })
    return r
  } catch (e) {
    if (!(e instanceof ErroConector)) throw e
    await em(b, j.escritorio_id, async (tx) => {
      await tx`update conexao_armazenamento set ultimo_erro = ${e.codigo} where id = ${raiz.conexao_id}`
      // Anota a tentativa: o relógio não insiste a cada minuto numa origem desligada.
      await tx`update raiz_armazenamento set varrida_em = now() where id = ${raiz.id}`
    })
    return null
  }
}

function separar(ms: MudancaOrigem[], raiz_id: string) {
  // A última mudança de cada arquivo na página é a que vale.
  const ultima = new Map<string, MudancaOrigem>()
  for (const m of ms) {
    const [r, id] = m.tipo === 'gravado' ? [m.item.raiz_id, m.item.id_externo] : [m.raiz_id, m.id_externo]
    if (r === raiz_id && (m.tipo === 'removido' || ItemOrigemEsquema.safeParse(m.item).success)) ultima.set(id, m)
  }
  const v = [...ultima.values()]
  return { gravados: v.flatMap((m) => (m.tipo === 'gravado' ? [m.item] : [])), removidos: v.flatMap((m) => (m.tipo === 'removido' ? [m.id_externo] : [])) }
}
