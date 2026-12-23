import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import type { AdaptadorCanal, EventoCanal, ItemEntrada } from './contrato.ts'

/**
 * `email_local`: uma caixa em pasta, para desenvolver e testar sem conta de e-mail. O que está em
 * `<raiz>/<caixa>/entrada/*.json` chegou; o que sai vai para `<raiz>/<caixa>/saida/<id>.json`.
 */
export const EmailLocal = z
  .object({
    id: z.string().regex(/^[\w-]{1,80}$/),
    de: z.email(),
    de_nome: z.string().max(120).nullish(),
    para: z.email(),
    assunto: z.string().max(300),
    texto: z.string().max(100_000),
    fio: z.string().min(1).max(200),
    em: z.iso.datetime(),
    enviado: z.boolean().default(false),
    referencia: z.string().nullish(),
    /** O remetente é quem diz ser? (o que o DMARC responde numa caixa de verdade) */
    autenticado: z.boolean().default(true),
    anexos: z.array(z.object({ nome: z.string().max(200), mime: z.string().max(120), base64: z.string() }).strict()).max(20).default([]),
  })
  .strict()
export type EmailLocal = z.input<typeof EmailLocal>

export function adaptadorEmailLocal(raiz = process.env.HEILD_EMAIL_LOCAL_DIR ?? path.resolve(process.cwd(), '.dados/email')): AdaptadorCanal {
  const pasta = (caixa: unknown, qual: 'entrada' | 'saida') => path.join(raiz, String(caixa).toLowerCase().replace(/[^a-z0-9@._-]/g, '_').replace(/\.{2,}/g, '_'), qual)
  return {
    conector: 'email_local',
    midia: 'email',
    hosts: () => [],
    segredo_da_plataforma: true,
    configuracao: (c) => ({ caixa: c.endereco }),
    async enviar(x, s) {
      const p = pasta(x.configuracao.caixa, 'saida')
      const fio = s.email?.fio ?? `fio-${s.mensagem_id}`
      await mkdir(p, { recursive: true })
      const e: EmailLocal = { id: s.mensagem_id, de: String(x.configuracao.caixa), para: s.chat_id, assunto: s.email?.assunto ?? '', texto: s.texto, fio, em: x.agora().toISOString(), enviado: true, referencia: s.mensagem_id, anexos: s.anexos.map((a) => ({ nome: a.nome, mime: a.mime, base64: Buffer.from(a.bytes).toString('base64') })) }
      await writeFile(path.join(p, `${s.mensagem_id}.json`), JSON.stringify(EmailLocal.parse(e), null, 2))
      return { id_externo: s.mensagem_id, fio }
    },
    async conferir(x, s) {
      const ha = await readFile(path.join(pasta(x.configuracao.caixa, 'saida'), `${s.mensagem_id}.json`)).then(() => true, () => false)
      return ha ? { id_externo: s.mensagem_id } : null
    },
    async buscar(x, cursor) {
      const p = pasta(x.configuracao.caixa, 'entrada')
      const lidos = new Set(Array.isArray(cursor?.lidos) ? (cursor.lidos as string[]) : [])
      const novos = (await readdir(p).catch(() => [] as string[])).filter((n) => n.endsWith('.json') && !lidos.has(n)).sort().slice(0, 50)
      const itens: ItemEntrada[] = []
      for (const n of novos) {
        const e = EmailLocal.parse(JSON.parse(await readFile(path.join(p, n), 'utf8')))
        itens.push({ ref_canal: String(x.configuracao.caixa), tipo: 'email', id_externo: `msg:${e.id}`, chave_ordem: `fio:${e.fio}`, ocorrido_em: new Date(e.em), conteudo: JSON.stringify(e) })
      }
      return { itens, cursor: { lidos: [...lidos, ...novos] }, ha_mais: novos.length === 50 }
    },
    normalizar({ conteudo }): EventoCanal {
      const e = EmailLocal.parse(conteudo)
      return {
        tipo: 'mensagem', id: e.id, chat_id: (e.enviado ? e.para : e.de).toLowerCase(), de_mim: e.enviado, pela_api: e.enviado && Boolean(e.referencia), referencia: e.referencia ?? null, texto: e.texto.trim(),
        midias: e.anexos.map((a, i) => ({ ref: String(i), nome: a.nome, mime: a.mime, tamanho: null })), responde_a: null, em: new Date(e.em), nome: e.enviado ? null : (e.de_nome ?? null), telefone: null, email: { assunto: e.assunto, fio: e.fio, rfc_id: null, autenticado: e.autenticado },
      }
    },
    async baixar(x, m, mensagem) {
      const e = EmailLocal.parse(JSON.parse(await readFile(path.join(pasta(x.configuracao.caixa, 'entrada'), `${path.basename(mensagem)}.json`), 'utf8')))
      return { bytes: Buffer.from(e.anexos[Number(m.ref)]!.base64, 'base64'), mime: m.mime }
    },
    conectar: async () => ({ situacao: 'conectado' }),
    saude: async () => ({ situacao: 'conectado', motivo: null, restricao: null }),
  }
}
