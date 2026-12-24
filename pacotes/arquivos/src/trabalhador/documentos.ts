import { createHash, randomUUID } from 'node:crypto'
import { mesmoCnpj, normalizarCnpj, regraDoDocumento, nomeNaTrilha, setorDoDocumento, naoLido } from '@heild/dominio'
import type { Tx } from '@heild/processos'
import { suspeitaDePessoal } from '../acesso.ts'
import type { Base } from '../ambiente.ts'
import { ErroConector } from '../armazenamento/contrato.ts'
import { FILAS_ARQUIVOS as F, type JobDocumento, type JobRecalcular } from '../filas.ts'
import { chaveDoObjeto, exigirChaveDoEscritorio } from '../objetos/contrato.ts'
import { caminhoNaArvore, competenciaDaTela, competenciaIso, conteudoConfere, ESPERA_CAPTURA, ESPERA_DONO, ESPERA_PESSOA, nomeSeguro, pastaDoCliente, pastaDoTipo, TAMANHO_MAXIMO } from '../regras.ts'
import { anexoSemProva, naTrilha, RECUSA_SEM_PROVA } from '../remetente.ts'
import { carregarDocumento, carregarMarcas, comPrazo, conectorDaRaiz, em, HORA, jsonOuNulo, notificar, pedir, posicao, PRAZO, sistema, VALIDADE, type L } from './comum.ts'
import { legivel, LeitorForaDoAr, LeitorOcupado, LeituraFalhou, limparCaracteres, type Lido } from './leitor.ts'
import { substituida, versaoAssume } from '../nucleo.ts'

export const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')
const depoisDe = (ms: number) => new Date(Date.now() + ms).toISOString()

/** Troca a anterior quando a versão nova assume (`versaoAssume`). A nova que caiu antes disso devolve o lugar. */
export async function trocarAnterior(tx: Tx, id: string) {
  const [nova] = await tx`select * from documento where id = ${id}`
  const espera = Boolean(nova?.versao_de) && ESPERA_DONO.includes(String((await tx`select conferencia from documento_arquivo where id = ${id}`)[0]?.conferencia))
  let de = nova?.versao_de
  while (de) {
    const [a] = await tx`select * from documento where id = ${de} for update`
    if (!a || a.arquivado_em) return
    if (nova!.arquivado_em && !nova!.extras?.substituido_por) return void (await tx`update documento set extras = extras - 'versao_nova' where id = ${a.id}`)
    if (!nova!.arquivado_em && !versaoAssume(nova!, a, espera)) return
    await tx`update documento set arquivado_em = now(), visivel_ao_cliente = false, extras = ${tx.json(substituida(a.extras, nova!.extras?.substituido_por ?? id))} where id = ${a.id}`
    de = a.versao_de
  }
}

/* ---------- 1. Conferir o que subiu ---------- */


export async function conferir(b: Base, j: JobDocumento) {
  const x = await em(b, j.escritorio_id, async (tx) => {
    const r = await carregarDocumento(tx, j.documento_id)
    const [envio] = await tx`select sha256_declarado, automatico, dispositivo_id from envio_arquivo where documento_id = ${j.documento_id}`
    return r && { ...r, envio }
  })
  if (!x || x.arq.estado !== 'aguardando_conferencia' || !x.arq.chave_processamento) return
  exigirChaveDoEscritorio(x.arq.chave_processamento, j.escritorio_id)
  const bytes = await b.objetos.ler(x.arq.chave_processamento, TAMANHO_MAXIMO)
  const hash = bytes ? sha(bytes) : null
  const defeito = !bytes
    ? 'O arquivo não chegou. Envie de novo.'
    : bytes.length !== Number(x.doc.tamanho_bytes)
      ? 'O arquivo chegou incompleto. Envie de novo.'
      : x.envio?.sha256_declarado && x.envio.sha256_declarado !== hash
        ? 'O arquivo chegou diferente do original. Envie de novo.'
        : !conteudoConfere(x.doc.mime, bytes)
          ? 'O conteúdo não é do tipo que o nome do arquivo diz.'
          : null
  await em(b, j.escritorio_id, async (tx) => {
    const r = await carregarDocumento(tx, j.documento_id, true)
    if (!r || r.arq.estado !== 'aguardando_conferencia') return
    const { doc, arq } = r
    const base = { cliente_id: doc.cliente_id, setor: setorDoDocumento(doc), resultado_ref: doc.id, nivel: 'executar' as const, resultado: 'ok' as const }
    const suspeita = defeito ? null : await anexoSemProva(tx, hash!)
    const email = suspeita ? { igual_a_email_nao_confirmado: suspeita } : {}
    const motivo = defeito ?? (suspeita && x.envio?.automatico !== false ? RECUSA_SEM_PROVA : null)
    if (motivo) {
      await tx`update documento_arquivo set estado = 'recusado', motivo_recusa = ${motivo}, gravacao = 'nao_pedida', leitura_estado = 'sem_leitor', processamento_expira_em = now() where id = ${doc.id}`
      await tx`update documento set hash_sha256 = 'recusado', visivel_ao_cliente = false, arquivado_em = now(), extras = coalesce(extras, '{}'::jsonb) || ${tx.json({ recusado: motivo })} where id = ${doc.id}`
      await b.eventos.gravar(tx, sistema(j.escritorio_id), { ...base, nome: 'documento.recusado', ferramenta: 'documento.registrar', texto: `Recusou ${nomeNaTrilha(doc)}: ${motivo}`, argumentos_resumo: { motivo, ...email } })
      await trocarAnterior(tx, String(doc.id))
      return
    }
    // Mostrar ao cliente é de uma pessoa: o que um integrante registra numa pasta que ele vê fica escondido
    // até alguém mostrar ou aprovar o cartão de `documento.enviar_cliente`. A captura da extensão também espera: o cliente
    // foi escolhido num clique, e uma pessoa confirma, na plataforma, de quem é (`documento.confirmar_origem`). A guia
    // que o portal identificou se solta sozinha, mas só depois de lida (`capturaSeConfirma`).
    const captura = Boolean(x.envio?.dispositivo_id)
    const seguro: L = { ...arq, estado: 'disponivel', ...(captura ? { conferencia: 'captura' } : {}) }
    const segurar = (captura || x.envio?.automatico !== false) && doc.origem !== 'upload_cliente_app' && arq.visibilidade_forcada === null
    if (segurar) seguro.visibilidade_forcada = false
    const p = posicao(doc, seguro, await carregarMarcas(tx, [{ pasta: arq.pasta, cliente_id: doc.cliente_id }]))
    const [igual] = await tx`select id from documento where hash_sha256 = ${hash!} and cliente_id is not distinct from ${doc.cliente_id} and id <> ${doc.id} and arquivado_em is null order by criado_em limit 1`
    await tx`update documento_arquivo set estado = 'disponivel', suspeita_mensagem_id = ${suspeita?.mensagem_id ?? null} where id = ${doc.id}`
    if (segurar) await tx`update documento_arquivo set visibilidade_forcada = false, visibilidade_motivo = ${captura ? ESPERA_CAPTURA : ESPERA_PESSOA}, visibilidade_por = 'sistema' where id = ${doc.id}`
    if (captura) await tx`update documento_arquivo set conferencia = 'captura', conferencia_detalhe = ${tx.json({ cliente_sugerido: doc.cliente_id, portal: doc.extras?.portal ?? null, ...(arq.conferencia_detalhe?.identificacao ? { identificacao: arq.conferencia_detalhe.identificacao } : {}) })} where id = ${doc.id}`
    await tx`update documento set hash_sha256 = ${hash!}, visivel_ao_cliente = ${p.visivel}, extras = coalesce(extras, '{}'::jsonb) || ${tx.json({ area: p.area, ...(igual ? { igual_a: igual.id } : {}) })} where id = ${doc.id}`
    await trocarAnterior(tx, String(doc.id))
    await b.eventos.gravar(tx, sistema(j.escritorio_id), { ...base, nome: 'documento.conferido', ferramenta: 'documento.registrar', texto: `Conferiu ${nomeNaTrilha(doc)}${suspeita ? `: ${naTrilha(suspeita)}` : ''}`, argumentos_resumo: { hash, visivel_ao_cliente: p.visivel, igual_a: igual?.id ?? null, ...email } })
    await pedir(b, tx, F.ler, j, { singleton: doc.id, prioridade: 20 })
    await pedir(b, tx, F.gravarOrigem, j, { singleton: doc.id, prioridade: 20 })
  })
}

/* ---------- 2. Ler: texto, campos e miniatura ---------- */

export const avisarPessoal = (tx: Tx, id: string, porque: string) =>
  notificar(tx, { id: `nt-pessoal-${id}`, setor: 'dp', papeis: ['administrador'], titulo: 'Documento pode ser de pessoal', corpo: `${porque} Só quem é do Departamento Pessoal o vê até alguém de lá dizer se é, em Documentos.` })

/** Pelas três da fila e pelas do relógio: depois disso o documento segue sem leitura, em vez de tentar para sempre. */
const TENTATIVAS_LEITURA = 12
const OCUPADO_S = 20
/**
 * O leitor fora do ar não gasta tentativa: o documento espera cada vez mais (de 40 segundos a 1 hora).
 * Depois destas, umas seis horas, aparece como `falhou` por indisponibilidade, e o relógio o devolve a
 * `pendente` (`retomarLeituras`).
 */
const ADIAMENTOS_LEITURA = 12
/**
 * O arquivo que derruba o serviço chega aqui igual ao leitor fora do ar, e cada queda para a leitura de
 * todos. O que separa os dois casos é o que aconteceu com os outros: ciclo em que outro documento foi
 * lido conta contra este, e no segundo a leitura dele acaba de vez.
 */
const CICLOS_LEITURA = 2
const ESPERA_MAXIMA_S = 3600

export async function ler(b: Base, j: JobDocumento) {
  const x = await em(b, j.escritorio_id, (tx) => carregarDocumento(tx, j.documento_id))
  if (!x || x.arq.estado !== 'disponivel' || x.arq.leitura_estado !== 'pendente') return
  const { doc, arq } = x
  if (!legivel(doc.mime) || Number(doc.tamanho_bytes) > TAMANHO_MAXIMO) {
    await em(b, j.escritorio_id, async (tx) => {
      await tx`update documento_arquivo set leitura_estado = 'sem_leitor', texto_busca = setweight(to_tsvector('portuguese', ${pesquisavel(doc.nome_arquivo)}), 'A') where id = ${doc.id}`
      // O leitor não lê este formato e nunca vai ler: ou uma pessoa da equipe já disse o tipo (`documento.registrar`), ou espera uma.
      // Mostrar ao cliente enquanto o arquivo estava na fila também é responder: só uma pessoa mostra. Na versão nova, a escolha veio da anterior.
      const respondeu = arq.visibilidade_forcada === true && arq.visibilidade_por && arq.visibilidade_por !== 'sistema' && !doc.versao_de
      await tx`update documento set extras = coalesce(extras, '{}'::jsonb) || ${tx.json(respondeu ? { leitura: 'conferida' } : { leitura: 'a_confirmar', triar: true })} where id = ${doc.id} and extras->>'leitura' = 'pendente'`
      await trocarAnterior(tx, String(doc.id))
    })
    return
  }
  const chave = arq.chave_processamento ?? arq.chave_entrega
  if (chave) exigirChaveDoEscritorio(chave, j.escritorio_id)
  if (!chave || !(await b.objetos.cabecalho(chave))) {
    if (arq.raiz_id && arq.id_externo) await buscarOrigem(b, { ...j, para: 'leitura' })
    return
  }
  // Conta antes de ler: a leitura que derruba o processo também gasta a tentativa.
  const [conta] = await em(b, j.escritorio_id, (tx) => tx`update documento_arquivo set leitura_tentativas = leitura_tentativas + 1 where id = ${doc.id} returning leitura_tentativas as n`)
  let lido: Awaited<ReturnType<Base['leitor']['ler']>> = null
  let falha: string | null = null
  let indisponivel = false
  try {
    lido = await b.leitor.ler({
      tipo_conteudo: doc.mime, nome: doc.nome_arquivo,
      bytes: () => b.objetos.ler(chave, TAMANHO_MAXIMO),
      url: async () => (await b.objetos.assinarGet({ chave, validade_s: VALIDADE.url_s, tipo_conteudo: doc.mime })).url,
    })
  } catch (e) {
    if (e instanceof LeitorOcupado) {
      // Outro documento está na vez: volta para a fila, sem gastar tentativa.
      await em(b, j.escritorio_id, async (tx) => {
        await tx`update documento_arquivo set leitura_tentativas = leitura_tentativas - 1 where id = ${doc.id}`
        await pedir(b, tx, F.ler, j, { singleton: doc.id, depois: OCUPADO_S })
      })
      return
    }
    if (e instanceof LeitorForaDoAr) {
      // A mensagem diz o que o serviço respondeu (400 é configuração errada), nunca a URL.
      console.error(JSON.stringify({ nivel: 'erro', tarefa: 'ler_documento', id: doc.id, erro: e.message }))
      const [a] = await em(b, j.escritorio_id, async (tx) => {
        const r = await tx`update documento_arquivo set leitura_tentativas = leitura_tentativas - 1, leitura_adiada = leitura_adiada + 1, leitura_ciclo_em = case when leitura_adiada = 0 then now() else leitura_ciclo_em end where id = ${doc.id} returning leitura_adiada as n, leitura_ciclos as ciclos`
        const n = Number(r[0]?.n ?? 0)
        if (n >= ADIAMENTOS_LEITURA) return tx`update documento_arquivo set leitura_ciclos = leitura_ciclos + (case when heild_interno.leitor_leu_outro(id, leitura_ciclo_em) then 1 else 0 end) where id = ${doc.id} returning leitura_adiada as n, leitura_ciclos as ciclos`
        if (n < ADIAMENTOS_LEITURA) await pedir(b, tx, F.ler, j, { singleton: doc.id, depois: Math.min(OCUPADO_S * 2 ** n, ESPERA_MAXIMA_S) })
        return r
      })
      if (Number(a?.n ?? 0) < ADIAMENTOS_LEITURA) return
      indisponivel = Number(a?.ciclos ?? 0) < CICLOS_LEITURA
      falha = indisponivel ? 'O serviço de leitura está fora do ar. A leitura será tentada de novo.' : 'O leitor cai toda vez que abre este arquivo.'
    } else if (e instanceof LeituraFalhou) falha = e.message
    else if (Number(conta?.n) >= TENTATIVAS_LEITURA) falha = 'O leitor não conseguiu terminar este arquivo.'
    else throw e
  }
  // O nome leva o hash: reprocessar grava por cima do mesmo objeto.
  const chaveTexto = lido?.texto ? chaveDoObjeto('texto', j.escritorio_id, `${doc.id}/${doc.hash_sha256.slice(0, 16)}.txt`) : null
  const chaveMini = lido?.miniatura ? chaveDoObjeto('miniatura', j.escritorio_id, `${doc.id}/${doc.hash_sha256.slice(0, 16)}.webp`) : null
  if (chaveTexto) await b.objetos.gravar(chaveTexto, Buffer.from(lido!.texto), 'text/plain; charset=utf-8')
  if (chaveMini) await b.objetos.gravar(chaveMini, lido!.miniatura!, 'image/webp')

  await em(b, j.escritorio_id, async (tx) => {
    const r = await carregarDocumento(tx, j.documento_id, true)
    if (!r || r.arq.leitura_estado !== 'pendente') return
    const l = lido?.leitura
    // O tipo que o leitor palpitou também é achado, mesmo sem certeza para valer como tipo.
    if (l && !l.pessoal && l.confianca >= 0.5 && (l.tipo === 'holerite' || l.tipo === 'folha')) l.pessoal = l.tipo
    const deOutro = await cnpjDeOutro(tx, r.doc, r.arq, l, lido?.texto ?? '')
    const confirmada = !deOutro && (await capturaSeConfirma(tx, r.doc, r.arq, l))
    if (deOutro) {
      await tx`update documento_arquivo set conferencia_detalhe = coalesce(conferencia_detalhe, '{}'::jsonb) || ${tx.json({ cnpj_de_outro: deOutro })} where id = ${doc.id}`
      await notificar(tx, {
        id: `nt-captura-${doc.id}`, papeis: ['administrador', 'gestor'], titulo: 'Guia capturada pode ser de outro cliente',
        corpo: `${deOutro === 'cliente' ? 'Uma guia guardada pela extensão traz o CNPJ ou o CPF de outro cliente do escritório.' : 'O CNPJ dentro de uma guia guardada pela extensão não é o do cliente escolhido.'} Ela está escondida do cliente. Confirme de quem é em Documentos.`,
      })
    }
    // Por que a captura que o portal identificou espera uma pessoa, para a tela dizer.
    const porque = l && !confirmada && r.arq.conferencia === 'captura' && r.arq.conferencia_detalhe?.identificacao?.confere ? [...l.faltou, ...(l.pessoal ? ['pessoal'] : [])] : []
    if (porque.length) await tx`update documento_arquivo set conferencia_detalhe = coalesce(conferencia_detalhe, '{}'::jsonb) || ${tx.json({ espera: porque })} where id = ${doc.id}`
    if (confirmada) r.arq = { ...r.arq, conferencia: null, conferencia_detalhe: null, visibilidade_forcada: null, visibilidade_motivo: null, visibilidade_por: null }
    // O que foi enviado como extrato e não trouxe lançamento avisa: ninguém fica achando que ele foi lido.
    if (l && r.doc.tipo === 'extrato' && !l.extrato?.lancamentos.length && !l.avisos.some((a) => a.includes('nenhum lançamento'))) l.avisos = [...l.avisos.slice(0, 19), 'Este arquivo foi enviado como extrato, mas nenhum lançamento foi lido: confira']
    // O leitor só preenche o que ninguém disse: tipo "outro" ou deduzido do nome, e competência vazia.
    // Folha e holerite têm acesso mais restrito: o que o nome disse ser um deles não afrouxa pela leitura.
    const deduzido = r.doc.tipo === 'outro' || (r.doc.extras?.tipo_deduzido === true && r.doc.tipo !== 'holerite' && r.doc.tipo !== 'folha')
    // Na versão nova, o de pessoal fica como suspeita, e não como tipo: a anterior só sai quando o DP disser.
    const soSuspeita = Boolean(r.doc.versao_de) && regraDoDocumento({ tipo: l?.tipo }) && !regraDoDocumento(r.doc)
    const lidoComo = l?.tipo && deduzido && l.confianca >= 0.8 && !soSuspeita ? l.tipo : r.doc.tipo
    // No documento que o cliente já via, o tipo que mudaria a área (que logins veem) espera uma pessoa, a não
    // ser o de pessoal, que fecha o acesso. Na primeira leitura ninguém o via ainda, e vale o que o leitor reconheceu.
    const outraArea = r.doc.extras?.leitura !== 'pendente' && Boolean(r.doc.visivel_ao_cliente) && lidoComo !== r.doc.tipo && !regraDoDocumento({ tipo: lidoComo }) && posicao({ ...r.doc, tipo: lidoComo }, r.arq, await carregarMarcas(tx, [{ pasta: r.arq.pasta, cliente_id: r.doc.cliente_id }])).area !== (r.doc.extras?.area ?? null)
    const tipo = outraArea ? r.doc.tipo : lidoComo
    const competencia = r.doc.competencia ?? (l && l.confianca >= 0.8 ? competenciaDaTela(competenciaIso(l.campos.competencia)) : null)
    // Gravado ou não: a ordem em que a leitura e a gravação terminam não muda o que se sugere.
    const sugerida = tipo !== r.doc.tipo && !r.doc.versao_de && !r.arq.pasta_fixada && r.doc.origem !== 'nuvem_escritorio' && r.doc.origem !== 'upload_cliente_app' ? pastaDoTipo(tipo) : r.arq.pasta
    const marcas = await carregarMarcas(tx, [{ pasta: sugerida, cliente_id: r.doc.cliente_id }, { pasta: r.arq.pasta, cliente_id: r.doc.cliente_id }])
    // A leitura nunca mostra ao cliente o que ele não via: a pasta visível fica como sugestão, e uma
    // pessoa confirma (`documento.classificar` ou `documento.mover`).
    const revelaria = !confirmada && !r.doc.visivel_ao_cliente && posicao({ ...r.doc, tipo }, { ...r.arq, pasta: sugerida }, marcas).visivel
    const pasta = revelaria ? r.arq.pasta : sugerida
    const p = posicao({ ...r.doc, tipo }, { ...r.arq, pasta }, marcas)
    const visivel = (confirmada || r.doc.visivel_ao_cliente) && p.visivel
    // Dado de pessoal gruda: o que o leitor achou vale contra o tipo que qualquer um disse, e a suspeita que já
    // havia não sai pela leitura. Quem a tira é uma pessoa do DP (`documento.classificar`).
    const talvezPessoal = regraDoDocumento({ tipo }) ? null : ((r.doc.extras?.nao_e_pessoal ? null : l?.pessoal) ?? suspeitaDePessoal({ ...r.doc, tipo }))
    // O tipo vale para o acesso parcial do cliente se o leitor o reconheceu no arquivo, ou se uma pessoa o disse depois de uma leitura.
    // Com qualquer sinal de pessoa física ou de relação de trabalho (`sinal_de_pessoa`), o leitor não confirma sozinho: o recibo de um acerto
    // também é um recibo. O documento segue aberto à equipe e vai para a triagem.
    // Nem com o que veio de imagem, em que o OCR troca letra e algarismo, ou com texto escondido na página: a prova tem de estar à vista.
    const legivel = l?.origem_texto !== 'ocr' && !l?.faltou.includes('texto_oculto')
    const reconheceu = Boolean(l && legivel && !talvezPessoal && !l.sinal_de_pessoa && l.tipo === tipo && l.confianca >= 0.8)
    const tipo_confirmado = reconheceu ? 'leitor' : r.doc.extras?.tipo_confirmado === 'pessoa' && tipo === r.doc.tipo ? 'pessoa' : null
    // O trecho em `metadados` é o que os procedimentos dos integrantes leem, sem olhar quem é o dono: o
    // texto de documento de pessoal não vai para lá. Quem pode ler acha em `documento.obter`.
    const setor = setorDoDocumento({ tipo, extras: { ...r.doc.extras, area: p.area, tipo_sugerido: talvezPessoal } })
    // Quem usava o documento deixa de ver: o DP precisa saber. Só na primeira varredura da pasta, em que seriam milhares, fica apenas na triagem.
    if (talvezPessoal && l?.pessoal && !suspeitaDePessoal(r.doc) && !r.doc.extras?.primeira_varredura) {
      await avisarPessoal(tx, String(doc.id), l.sinal_de_pessoal === 'duvida' ? 'O leitor desconfia que um documento registrado como outro tipo é de folha, e não tem certeza.' : 'O leitor achou dado de folha ou holerite num documento registrado como outro tipo.')
    }
    const campos = l && {
      ...(l.campos.data_emissao ? { data_emissao: l.campos.data_emissao } : {}), ...(l.campos.vencimento ? { vencimento: l.campos.vencimento } : {}), // Valor em dúvida não vai para onde os integrantes leem: a conferência da guia o tomaria por certo. O do documento de pessoal é o que alguém ganha, e também não vai.
      ...(!setor && l.campos.valor_centavos !== null && !l.campos.valor_conferir ? { valor_centavos: l.campos.valor_centavos } : {}),
      ...(l.campos.competencia ? { periodo_referencia: l.campos.competencia } : {}), ...(lido!.texto && !setor ? { texto_extraido: limparCaracteres(lido!.texto.slice(0, 2000)) } : {}),
    }
    await tx`update documento_arquivo set leitura_estado = ${falha ? 'falhou' : 'lida'}, leitura = ${tx.json((l ?? { erro: falha, ...(indisponivel ? { indisponivel } : {}) }) as never)}, lida_em = now(), leitura_ciclos = ${falha ? tx`leitura_ciclos` : 0}, pasta = ${pasta}, chave_texto = ${chaveTexto}, chave_miniatura = ${chaveMini},
      texto_busca = setweight(to_tsvector('portuguese', ${pesquisavel(r.doc.nome_arquivo)}), 'A') || to_tsvector('portuguese', ${(lido?.texto ?? '').slice(0, 400_000)}) where id = ${doc.id}`
    if (confirmada) await tx`update documento_arquivo set conferencia = null, conferencia_detalhe = null, visibilidade_forcada = null, visibilidade_motivo = null, visibilidade_por = null where id = ${doc.id}`
    await tx`update documento set tipo = ${tipo}, competencia = ${competencia}, visivel_ao_cliente = ${visivel}, metadados = (coalesce(metadados, '{}'::jsonb) - ${setor ? ['texto_extraido', 'valor_centavos'] : []}::text[]) || ${tx.json((campos ?? {}) as never)},
      extras = coalesce(extras, '{}'::jsonb) || ${tx.json({ area: p.area, pasta, leitura: indisponivel ? 'pendente' : falha ? 'falhou' : 'lida', tipo_confirmado, ...((falha && !indisponivel && visivel) || (!falha && !tipo_confirmado) ? { triar: true } : {}), ...(revelaria ? { pasta_sugerida: sugerida } : {}), ...(talvezPessoal ? { tipo_sugerido: talvezPessoal, triar: true } : outraArea ? { tipo_sugerido: lidoComo, triar: true } : {}) })} where id = ${doc.id}`
    await trocarAnterior(tx, String(doc.id))
    await b.eventos.gravar(tx, sistema(j.escritorio_id), {
      setor, nome: 'documento.registrar_leitura', ferramenta: 'documento.registrar_leitura', nivel: 'executar', resultado: 'ok', texto: falha ? `Não conseguiu ler ${nomeNaTrilha({ ...doc, tipo })}: ${falha}` : `Leu ${nomeNaTrilha({ ...doc, tipo })}`, cliente_id: doc.cliente_id, resultado_ref: doc.id,
      argumentos_resumo: { ...(deOutro ? { cnpj_de_outro: deOutro } : {}), ...(confirmada ? { captura: 'o CNPJ do portal é o do cliente', visivel_ao_cliente: visivel } : {}), origem_texto: l?.origem_texto ?? null, tipo, competencia, confianca: l?.confianca ?? null, lancamentos: l?.extrato?.lancamentos.length ?? 0, a_conferir: l?.extrato?.lancamentos.filter((y) => y.conferir).length ?? 0, linhas_descartadas: l?.extrato?.descartadas.reduce((s, y) => s + y.linhas, 0) ?? 0 },
    })
    // O gatilho que classifica a competência (B2) espera o documento já com o texto lido. Só o que
    // chegou por envio: a primeira varredura traz o arquivo inteiro do escritório de uma vez. E nunca o
    // de pessoal, que não é do Contábil. Com o leitor fora do ar, o evento espera o texto: sem ele, o
    // procedimento rodaria no vazio, e o segundo evento cairia na execução já parada.
    if (!indisponivel && !setor && doc.cliente_id && !competencia && r.doc.origem !== 'nuvem_escritorio') {
      await b.eventos.gravar(tx, sistema(j.escritorio_id), { setor, nome: 'documento.criar', ferramenta: 'documento.registrar', nivel: 'executar', resultado: 'ok', texto: `Recebeu ${nomeNaTrilha({ ...doc, tipo })}`, cliente_id: doc.cliente_id, resultado_ref: doc.id, argumentos_resumo: { documento_id: doc.id } })
    }
  })
}
/**
 * A captura da extensão aparece sozinha ao cliente só com duas testemunhas: o CNPJ inteiro do cadastro dele
 * na página do portal e dentro do arquivo. Sem CNPJ dentro, espera; com o de outro cliente, espera e avisa
 * (`cnpjDeOutro`). Espera também se alguma parte do arquivo não foi lida com certeza (`faltou`) ou se há sinal de
 * pessoal: o que não se leu pode ser de outro. O arquivo é o que a própria extensão enviou, registrado por ela e lido como guia. O que
 * uma pessoa já decidiu fica, e a suspeita de um integrante de que é de outro cliente espera uma.
 */
async function capturaSeConfirma(tx: Tx, doc: L, arq: L, l: Lido['leitura'] | undefined): Promise<boolean> {
  const i = arq.conferencia_detalhe?.identificacao
  if (arq.conferencia !== 'captura' || arq.visibilidade_por !== 'sistema' || i?.como !== 'portal' || i.tipo !== 'guia' || doc.versao_de || arq.suspeita_mensagem_id || doc.arquivado_em || doc.extras?.cliente_sugerido !== undefined) return false
  if (!l || l.origem_texto === 'ocr' || l.faltou.length || l.pessoal || regraDoDocumento(doc)) return false
  if (doc.tipo !== 'guia' || l.tipo !== 'guia' || l.confianca < 0.8 || l.campos.cnpjs.length >= 20) return false // 20 é o teto da leitura: pode faltar algum.
  const [cliente] = await tx`select documento from cliente where id = ${doc.cliente_id}`
  if (!mesmoCnpj(i.cnpj, cliente?.documento) || !l.campos.cnpjs.some((x) => mesmoCnpj(x, cliente?.documento))) return false
  const [envio] = await tx`select 1 from envio_arquivo where documento_id = ${doc.id} and dispositivo_id is not null`
  return Boolean(envio)
}

/**
 * O CNPJ dentro da guia capturada aponta para outro? É o clique no cliente errado, que ninguém veria na fila
 * sem olhar. `empresa`: há CNPJ e nenhum é o do cadastro, inteiro. A mesma raiz não basta: matriz e filial
 * podem ser clientes diferentes, e o cadastro não diz quando são o mesmo. `cliente`: um deles é o de outro
 * cliente do escritório, ou o CPF, em qualquer grafia e em qualquer página, mesmo com o do cadastro ao lado.
 */
async function cnpjDeOutro(tx: Tx, doc: L, arq: L, l: Lido['leitura'] | undefined, texto: string): Promise<'empresa' | 'cliente' | null> {
  if (arq.conferencia !== 'captura' || !l || (doc.tipo !== 'guia' && l.tipo !== 'guia')) return null
  const [cliente] = await tx`select documento from cliente where id = ${doc.cliente_id}`
  const alheios = l.campos.cnpjs.filter((x) => !mesmoCnpj(x, cliente?.documento))
  const outros = (await tx`select documento from cliente where id is distinct from ${doc.cliente_id} and documento is not null`).map((x) => String(x.documento)).filter((x) => !mesmoCnpj(x, cliente?.documento))
  if (citaAlgum(`${texto}\n${alheios.join('\n')}`, outros)) return 'cliente'
  return normalizarCnpj(cliente?.documento) !== null && l.campos.cnpjs.length > 0 && alheios.length === l.campos.cnpjs.length ? 'empresa' : null
}

/** Só letras e algarismos, com os que o OCR e a fonte confundem no mesmo sinal. */
const cru = (t: string) => t.normalize('NFKC').toUpperCase().replace(/[^0-9A-Z]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1').replace(/S/g, '5').replace(/B/g, '8').replace(/Z/g, '2')
/** O texto traz algum destes CNPJ ou CPF, com qualquer pontuação, espaço ou quebra de linha no meio? */
export function citaAlgum(texto: string, documentos: string[]): boolean {
  const por = new Map<number, Set<string>>()
  for (const d of documentos.map(cru)) if (d.length === 11 || d.length === 14) por.set(d.length, (por.get(d.length) ?? new Set()).add(d))
  if (!por.size) return false
  const t = cru(texto)
  for (const [n, ds] of por) for (let i = 0; i + n <= t.length; i++) if (ds.has(t.slice(i, i + n))) return true
  return false
}

/** O nome sem os sinais que grudam as palavras (`guia_das-10.pdf` → `guia das 10 pdf`). */
const pesquisavel = (nome: string) => nome.replace(/[_\-.()[\]]+/g, ' ')

/* ---------- 3. Gravar o original no armazenamento do escritório ---------- */

export async function gravarOrigem(b: Base, j: JobDocumento) {
  const x = await em(b, j.escritorio_id, async (tx) => {
    const r = await carregarDocumento(tx, j.documento_id, true)
    if (!r || r.arq.estado !== 'disponivel' || r.arq.gravacao !== 'pendente' || !r.arq.chave_processamento) return null
    const [raiz] = await tx`select r.id, r.pasta_recebidos, r.pasta_entregas from raiz_armazenamento r join conexao_armazenamento c on c.escritorio_id = r.escritorio_id and c.id = r.conexao_id
      where c.principal and c.situacao = 'ativa' and r.situacao = 'ativa' order by r.criado_em, r.id limit 1`
    if (!raiz) return null
    const [cliente] = r.doc.cliente_id ? await tx`select nome, documento from cliente where id = ${r.doc.cliente_id}` : []
    const dono = cliente ? { nome: String(cliente.nome), documento: String(cliente.documento ?? '') } : null
    const nome = nomeSeguro(r.doc.nome_arquivo)
    const mes = competenciaIso(r.doc.competencia) ?? new Date(r.doc.criado_em).toISOString().slice(0, 7)
    const caminho = r.doc.origem === 'upload_cliente_app' ? `${raiz.pasta_recebidos}/${pastaDoCliente(dono)}/${mes}/${nome}` : `${raiz.pasta_entregas}/${caminhoNaArvore({ cliente: dono, competencia: r.doc.competencia, pasta: r.arq.pasta, nome })}`
    // Anota o destino antes de gravar: a varredura que passar no meio reconhece o arquivo.
    await tx`update documento_arquivo set raiz_id = ${raiz.id}, caminho_origem = ${caminho} where id = ${r.doc.id}`
    return { ...r, raiz_id: String(raiz.id), caminho }
  })
  if (!x) return
  exigirChaveDoEscritorio(x.arq.chave_processamento, j.escritorio_id)
  try {
    const c = await conectorDaRaiz(b, j.escritorio_id, x.raiz_id)
    if (!c) return
    const origem = await b.objetos.assinarGet({ chave: x.arq.chave_processamento, validade_s: VALIDADE.url_s, tipo_conteudo: x.doc.mime })
    const g = await comPrazo(60_000, (o) => c.conector.gravar({ raiz_id: x.raiz_id, caminho: x.caminho, origem, tamanho: Number(x.doc.tamanho_bytes), sha256: x.doc.hash_sha256, tipo_conteudo: x.doc.mime }, o))
    await em(b, j.escritorio_id, async (tx) => {
      const r = await carregarDocumento(tx, j.documento_id, true)
      if (!r || r.arq.gravacao !== 'pendente') return
      // Se a varredura criou outra entrada para este mesmo arquivo, ela sai: a de verdade é esta.
      const outras = await tx`update documento_arquivo set id_externo = null, raiz_id = null, leitura_estado = 'sem_leitor' where raiz_id = ${x.raiz_id} and id_externo = ${g.item.id_externo} and id <> ${x.doc.id} and gravacao = 'nao_pedida' returning id`
      if (outras.length) await tx`update documento set arquivado_em = now(), visivel_ao_cliente = false, extras = coalesce(extras, '{}'::jsonb) || ${tx.json({ substituido_por: x.doc.id })} where id = any(${outras.map((o) => String(o.id))})`
      for (const o of outras) await trocarAnterior(tx, String(o.id))
      const [jaTem] = await tx`select id from documento_arquivo where raiz_id = ${x.raiz_id} and id_externo = ${g.item.id_externo} and id <> ${x.doc.id}`
      const conflito = g.situacao === 'com_sufixo'
      await tx`update documento_arquivo set gravacao = 'gravado', gravacao_erro = null, gravacao_falhou_em = null, id_externo = ${jaTem ? null : g.item.id_externo}, caminho_origem = ${g.item.caminho}, versao_externa = ${g.item.versao_externa}, modificado_em = ${g.item.modificado_em},
        conferencia = ${r.arq.conferencia ?? (conflito ? 'conflito' : null)}, conferencia_detalhe = ${jsonOuNulo(tx, conflito && !r.arq.conferencia ? { pedido: x.caminho, gravado: g.item.caminho } : r.arq.conferencia_detalhe)} where id = ${x.doc.id}`
      await tx`update documento set backend_id = ${`arq:${x.raiz_id}`}, caminho = ${g.item.caminho} where id = ${x.doc.id}`
      await b.eventos.gravar(tx, sistema(j.escritorio_id), { setor: setorDoDocumento(r.doc), nome: 'documento.gravado', ferramenta: 'documento.registrar', nivel: 'executar', resultado: 'ok', texto: `Gravou ${nomeNaTrilha(r.doc)} no armazenamento do escritório${conflito ? ', ao lado de outro com o mesmo nome' : ''}`, cliente_id: x.doc.cliente_id, resultado_ref: x.doc.id, argumentos_resumo: { situacao: g.situacao } })
    })
  } catch (e) {
    if (!(e instanceof ErroConector)) throw e
    await em(b, j.escritorio_id, async (tx) => {
      await tx`update documento_arquivo set gravacao_erro = ${e.codigo}, gravacao = ${e.repetivel ? 'pendente' : 'falhou'}, gravacao_falhou_em = now() where id = ${j.documento_id} and gravacao = 'pendente'`
      if (!e.repetivel) await b.eventos.gravar(tx, sistema(j.escritorio_id), { setor: setorDoDocumento(x.doc), nome: 'documento.gravacao_falhou', ferramenta: 'documento.registrar', nivel: 'executar', resultado: 'erro', texto: `Não gravou ${nomeNaTrilha(x.doc)} no armazenamento: ${e.message}`, cliente_id: x.doc.cliente_id, resultado_ref: x.doc.id, argumentos_resumo: { codigo: e.codigo } })
    })
    // Fora do ar: a fila repete com espera crescente, e a varredura seguinte pede de novo.
    if (e.repetivel) throw e
  }
}

/* ---------- 4. Buscar o original sob demanda ---------- */

export interface JobBuscar extends JobDocumento {
  para: 'entrega' | 'leitura' | 'pacote'
}

/** Devolve a chave da cópia, ou nulo com o motivo gravado em `busca_erro`. */
export async function buscarOrigem(b: Base, j: JobBuscar): Promise<string | null> {
  const x = await em(b, j.escritorio_id, (tx) => carregarDocumento(tx, j.documento_id))
  if (!x || x.arq.estado !== 'disponivel') return null
  const { doc, arq } = x
  const pronta = copiaValida(arq)
  if (pronta) {
    if (j.para === 'leitura' && arq.leitura_estado === 'pendente') await em(b, j.escritorio_id, (tx) => pedir(b, tx, F.ler, { escritorio_id: j.escritorio_id, documento_id: doc.id }, { singleton: doc.id }))
    return pronta
  }
  if (!arq.raiz_id || !arq.id_externo) return null
  const processamento = j.para === 'leitura'
  const chave = chaveDoObjeto(processamento ? 'leitura' : 'entrega', j.escritorio_id, `${doc.id}/${randomUUID()}`)
  try {
    const c = await conectorDaRaiz(b, j.escritorio_id, arq.raiz_id)
    if (!c) throw new ErroConector('ORIGEM_INDISPONIVEL', 'A conexão com o armazenamento está pausada.')
    const destino = await b.objetos.assinarPut({ chave, tipo_conteudo: doc.mime, uma_vez: true, validade_s: VALIDADE.url_s })
    const veio = await comPrazo(PRAZO, (s) => c.conector.obter({ raiz_id: arq.raiz_id, id_externo: arq.id_externo, caminho: arq.caminho_origem, destino, tamanho_maximo: TAMANHO_MAXIMO }, s))
    // O hash é sobre o que chegou; o que o conector diz não vale como prova.
    const bytes = await b.objetos.ler(chave, TAMANHO_MAXIMO)
    if (!bytes) throw new ErroConector('TRANSFERENCIA_FALHOU', 'A cópia não chegou.')
    const hash = sha(bytes)
    const conhecido = /^[0-9a-f]{64}$/.test(doc.hash_sha256)
    // Sem o hash de quando a pessoa respondeu pelo arquivo, a versão que a varredura anotou diz se ele ainda é o mesmo.
    const trocado = !conhecido && !naoLido(doc) && Boolean(veio.versao_externa && arq.versao_externa) && veio.versao_externa !== arq.versao_externa
    if ((conhecido && hash !== doc.hash_sha256) || trocado) {
      // Mudou na origem desde a última varredura: vira versão nova pelo índice, nunca troca calada.
      await em(b, j.escritorio_id, (tx) => pedir(b, tx, F.varrer, { escritorio_id: j.escritorio_id, raiz_id: arq.raiz_id }, { singleton: `${j.escritorio_id}:${arq.raiz_id}` }))
      throw new ErroConector('CONTEUDO_DIVERGENTE', 'O arquivo mudou no armazenamento do escritório.')
    }
    if (!conteudoConfere(doc.mime, bytes)) throw new ErroConector('SEM_PERMISSAO', 'O conteúdo não é do tipo que o nome do arquivo diz.')
    await em(b, j.escritorio_id, async (tx) => {
      if (!conhecido) {
        await tx`update documento set hash_sha256 = ${hash}, tamanho_bytes = ${bytes.length} where id = ${doc.id} and hash_sha256 = ${doc.hash_sha256}`
        // O arquivo já está na pasta do escritório: não se recusa, mas a equipe fica sabendo.
        const suspeita = await anexoSemProva(tx, hash)
        if (suspeita) {
          await tx`update documento_arquivo set suspeita_mensagem_id = ${suspeita.mensagem_id} where id = ${doc.id}`
          await b.eventos.gravar(tx, sistema(j.escritorio_id), { cliente_id: doc.cliente_id, setor: setorDoDocumento(doc), resultado_ref: doc.id, nivel: 'executar', resultado: 'ok', nome: 'documento.conferido', ferramenta: 'armazenamento.varrer', texto: `Achou ${nomeNaTrilha(doc)} na pasta: ${naTrilha(suspeita)}`, argumentos_resumo: { hash, igual_a_email_nao_confirmado: suspeita } })
        }
      }
      if (processamento) await tx`update documento_arquivo set chave_processamento = ${chave}, processamento_expira_em = ${depoisDe(VALIDADE.processamento)}, bytes_ausentes_desde = null, busca_erro = null, busca_erro_em = null where id = ${doc.id}`
      else await tx`update documento_arquivo set chave_entrega = ${chave}, entrega_expira_em = ${depoisDe(VALIDADE.entrega)}, bytes_ausentes_desde = null, busca_erro = null, busca_erro_em = null where id = ${doc.id}`
      if (arq.leitura_estado === 'pendente') await pedir(b, tx, F.ler, { escritorio_id: j.escritorio_id, documento_id: doc.id }, { singleton: doc.id })
    })
    return chave
  } catch (e) {
    await b.objetos.apagar(chave).catch(() => {})
    if (!(e instanceof ErroConector)) throw e
    await em(b, j.escritorio_id, (tx) => tx`update documento_arquivo set busca_erro = ${e.codigo}, busca_erro_em = now(),
      bytes_ausentes_desde = ${e.codigo === 'ARQUIVO_NAO_ENCONTRADO' ? (arq.bytes_ausentes_desde ?? new Date().toISOString()) : arq.bytes_ausentes_desde}, leitura_estado = ${processamento && !e.repetivel ? 'falhou' : arq.leitura_estado} where id = ${doc.id}`)
    if (processamento && !e.repetivel) await em(b, j.escritorio_id, (tx) => tx`update documento set extras = coalesce(extras, '{}'::jsonb) || '{"leitura": "falhou"}' where id = ${doc.id} and extras->>'leitura' = 'pendente'`)
    // Quem espera na tela pede de novo; a leitura em segundo plano repete sozinha.
    if (processamento && e.repetivel) throw e
    return null
  }
}

/** A cópia que ainda serve. Sobram 10 minutos: a URL vale 5, e ninguém apaga no meio. */
export function copiaValida(arq: L): string | null {
  const limite = Date.now() + HORA / 6
  if (arq.chave_entrega && new Date(arq.entrega_expira_em).getTime() > limite) return arq.chave_entrega
  // Sem o original gravado, a cópia de processamento é a única e não vence.
  if (arq.chave_processamento && (arq.gravacao === 'pendente' || arq.gravacao === 'falhou' || new Date(arq.processamento_expira_em).getTime() > limite)) return arq.chave_processamento
  return null
}

/** A anterior de uma versão que ainda espera, e de que não há mais cópia: o cliente a vê, e não a baixa. O original já é o da nova. */
export const sendoAtualizado = (doc: L, arq: L): boolean => Boolean(doc.extras?.versao_nova) && !naoLido(doc) && !doc.arquivado_em && (!arq.id_externo || ['CONTEUDO_DIVERGENTE', 'ARQUIVO_NAO_ENCONTRADO'].includes(arq.busca_erro)) && !copiaValida(arq)

/* ---------- 5. A marca da pasta mudou ---------- */

export async function recalcular(b: Base, j: JobRecalcular): Promise<number> {
  let depois = ''
  let mudados = 0
  for (;;) {
    const n = await em(b, j.escritorio_id, async (tx) => {
      // Trava primeiro e lê depois, em duas consultas: numa só, a parte física viria de antes da espera, e
      // o arquivo que acabou de ser conferido seria escondido como se ainda não tivesse sido.
      const ids = (await tx`select d.id from documento d where d.id > ${depois} and d.cliente_id is not null and d.arquivado_em is null ${j.cliente_id ? tx`and d.cliente_id = ${j.cliente_id}` : tx``}
        and exists (select 1 from documento_arquivo a where a.escritorio_id = d.escritorio_id and a.id = d.id) order by d.id limit 500 for update of d`).map((l) => String(l.id))
      if (!ids.length) return 0
      const ls = await tx`select a.id, a.pasta, a.estado, a.conferencia, a.dono_confirmado, a.visibilidade_forcada, d.cliente_id, d.tipo, d.origem, d.arquivado_em, d.visivel_ao_cliente, d.versao_de, d.extras from documento_arquivo a join documento d on d.escritorio_id = a.escritorio_id and d.id = a.id
        where a.id = any(${ids}) and d.cliente_id is not null and d.arquivado_em is null`
      const marcas = await carregarMarcas(tx, ls.map((l) => ({ pasta: l.pasta, cliente_id: l.cliente_id })))
      const grupos = new Map<string, { ids: string[]; visivel: boolean; area: string }>()
      for (const l of ls) {
        const p = posicao(l, l, marcas)
        if (p.visivel === l.visivel_ao_cliente && p.area === l.extras?.area) continue
        const k = `${p.visivel}|${p.area}`
        const g = grupos.get(k) ?? { ids: [], ...p }
        g.ids.push(l.id)
        grupos.set(k, g)
      }
      for (const g of grupos.values()) {
        await tx`update documento set visivel_ao_cliente = ${g.visivel}, extras = coalesce(extras, '{}'::jsonb) || ${tx.json({ area: g.area })} where id = any(${g.ids})`
        mudados += g.ids.length
      }
      for (const l of ls) if (l.versao_de) await trocarAnterior(tx, String(l.id))
      depois = ids.at(-1)!
      return ids.length
    })
    if (n < 500) break
  }
  if (mudados) await em(b, j.escritorio_id, (tx) => b.eventos.gravar(tx, sistema(j.escritorio_id), { nome: 'pasta.visibilidade_aplicada', ferramenta: 'pasta.definir_visibilidade', nivel: 'executar', resultado: 'ok', texto: `Aplicou a mudança de visibilidade em ${mudados} ${mudados === 1 ? 'documento' : 'documentos'}`, cliente_id: j.cliente_id, argumentos_resumo: { documentos: mudados } }))
  return mudados
}
