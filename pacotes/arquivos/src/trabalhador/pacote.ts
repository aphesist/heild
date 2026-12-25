import { NAO_LIDO } from '@heild/dominio'
import type { Base } from '../ambiente.ts'
import type { JobPacote } from '../filas.ts'
import { chaveDoObjeto, exigirChaveDoEscritorio } from '../objetos/contrato.ts'
import { nomeSeguro, TAMANHO_MAXIMO } from '../regras.ts'
import { criarZip } from '../zip.ts'
import { em, VALIDADE, type L } from './comum.ts'
import { buscarOrigem, copiaValida, sendoAtualizado } from './documentos.ts'

export const TETO_PACOTE = { documentos: 300, bytes: 200 * 1024 * 1024 }

/** O zip do mês: os documentos e o `manifesto.csv` com o SHA-256 de cada um. */
export async function montarPacote(b: Base, j: JobPacote) {
  const p = await em(b, j.escritorio_id, async (tx) => (await tx`select * from pacote_documentos where id = ${j.pacote_id}`)[0] as L | undefined)
  if (!p || p.estado === 'pronto') return
  const arquivos: { nome: string; bytes: Uint8Array; em: Date }[] = []
  const linhas = ['arquivo;tipo;competencia;sha256;tamanho_bytes;situacao']
  const usados = new Set<string>()
  let total = 0
  let atualizando = 0
  let erro: string | null = null
  for (const id of p.documento_ids as string[]) {
    const x = await em(b, j.escritorio_id, async (tx) => (await tx`select d.id, d.nome_arquivo, d.tipo, d.competencia, d.criado_em, d.extras, d.arquivado_em, a.* from documento d join documento_arquivo a on a.escritorio_id = d.escritorio_id and a.id = d.id where d.id = ${id} and d.cliente_id = ${p.cliente_id} and d.arquivado_em is null and d.visivel_ao_cliente and not (coalesce(d.extras->>'leitura', '') = any(${[...NAO_LIDO]}))`)[0] as L | undefined)
    if (!x) continue
    const chave = copiaValida(x) ?? (await buscarOrigem(b, { escritorio_id: j.escritorio_id, documento_id: id, para: 'pacote' }))
    if (chave) exigirChaveDoEscritorio(chave, j.escritorio_id)
    const bytes = chave ? await b.objetos.ler(chave, TAMANHO_MAXIMO) : null
    let nome = nomeSeguro(x.nome_arquivo)
    for (let k = 2; usados.has(nome.toLowerCase()); k++) nome = nomeSeguro(x.nome_arquivo).replace(/(\.[^.]+)?$/, (e) => ` (${k})${e}`)
    usados.add(nome.toLowerCase())
    const [d] = await em(b, j.escritorio_id, (tx) => tx`select hash_sha256 from documento where id = ${id}`)
    linhas.push([nome, x.tipo, x.competencia ?? '', bytes ? d!.hash_sha256 : '', bytes?.length ?? '', bytes ? 'incluido' : sendoAtualizado(x, x) ? 'sendo atualizado pelo escritorio' : 'indisponivel agora: o arquivo esta no servidor do escritorio'].map(celula).join(';'))
    if (!bytes) {
      if (sendoAtualizado(x, x)) atualizando++
      continue
    }
    total += bytes.length
    if (total > TETO_PACOTE.bytes) {
      erro = 'O mês passa de 200 MB: baixe os documentos um a um.'
      break
    }
    arquivos.push({ nome, bytes, em: new Date(x.criado_em) })
  }
  if (!erro && !arquivos.length) erro = atualizando ? 'Os documentos deste mês estão sendo atualizados pelo escritório.' : 'Nenhum arquivo está disponível agora. O servidor do escritório está desligado; tente mais tarde.'
  if (erro) return void (await em(b, j.escritorio_id, (tx) => tx`update pacote_documentos set estado = 'falhou', erro = ${erro} where id = ${p.id}`))
  arquivos.push({ nome: 'manifesto.csv', bytes: Buffer.from(`\ufeff${linhas.join('\r\n')}\r\n`), em: new Date() })
  const chave = chaveDoObjeto('entrega', j.escritorio_id, `pacotes/${p.id}.zip`)
  await b.objetos.gravar(chave, criarZip(arquivos), 'application/zip')
  await em(b, j.escritorio_id, (tx) => tx`update pacote_documentos set estado = 'pronto', erro = null, chave = ${chave}, expira_em = ${new Date(Date.now() + VALIDADE.pacote).toISOString()} where id = ${p.id}`)
}

/** Aspas e nada que a planilha entenda como fórmula. */
const celula = (v: unknown) => {
  const s = String(v)
  return `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`
}
