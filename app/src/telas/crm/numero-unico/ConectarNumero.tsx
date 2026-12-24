import { CheckCircleIcon, DeviceMobileIcon, SealCheckIcon, SpinnerIcon, WhatsappLogoIcon } from '@phosphor-icons/react'
import { useMemo, useState } from 'react'
import { useSessao } from '@/ambiente/sessao'
import { Aviso, SeloDemonstracao } from '@/components/kit'
import { AreaRolagem } from '@/components/ui/area-rolagem'
import { Button } from '@/components/ui/button'
import { Campo, CampoEscolha, CampoTexto, Fichas, GavetaFormulario, Passos } from '@/components/ui/formulario'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { rotuloSetor } from '@/dados/crm'
import { cn } from '@/lib/utils'
import type { SetorIntegrante } from '@/theme/tipos'
import type { AceiteRisco, CanalNumero, ModoCanal, ProvedorCanal } from './canais'
import { opcoesSetor, SeletorModo } from './CartaoNumero'
import { CLAUSULA_TEXTO, CLAUSULA_TITULO, hashDoTexto, VERSAO_CLAUSULA } from './clausula'
import { agoraCrm } from './relogio'

/** Quem aceitou, com o texto inteiro: a prova fica no número e no registro de atividades. */
export async function registrarAceite(por: string): Promise<AceiteRisco> {
  const texto = `${CLAUSULA_TITULO} ${CLAUSULA_TEXTO}`
  return { por, em: agoraCrm(), versao: VERSAO_CLAUSULA, hash: await hashDoTexto(texto), texto, agente: navigator.userAgent }
}

/** A cláusula inteira, com a caixa de aceite. Só o Administrador marca. */
export function AceiteDoRisco({ aceito, onAceitar, podeAceitar }: { aceito: boolean; onAceitar: (v: boolean) => void; podeAceitar: boolean }) {
  return (
    <div className="flex min-h-0 flex-col gap-3">
      <AreaRolagem className="bg-sunken max-h-72 rounded-lg p-4 text-sm leading-relaxed">
        <p tabIndex={0} aria-label="Texto do aceite">
          <strong className="font-medium">{CLAUSULA_TITULO}</strong> {CLAUSULA_TEXTO}
        </p>
      </AreaRolagem>
      <label className={cn('flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm', !podeAceitar && 'cursor-not-allowed opacity-60')}>
        <input type="checkbox" checked={aceito} disabled={!podeAceitar} onChange={(e) => onAceitar(e.target.checked)} className="accent-foreground dark:[color-scheme:dark] mt-0.5 size-4 shrink-0" />
        <span className="min-w-0">
          Li e aceito, em nome do escritório.
          <span className="text-muted-foreground block text-xs">{podeAceitar ? `Fica registrado o seu nome, a data, a hora e a versão ${VERSAO_CLAUSULA} do texto.` : 'Só o Administrador aceita: peça a ele para abrir esta tela.'}</span>
        </span>
      </label>
    </div>
  )
}

/** QR de demonstração: um desenho estável, feito do texto; não conecta nada. */
export function QrDemonstracao({ semente }: { semente: string }) {
  const n = 25
  const celulas = useMemo(() => {
    let h = 2166136261
    const saida: [number, number][] = []
    const canto = (x: number, y: number) => (x < 8 && y < 8) || (x >= n - 8 && y < 8) || (x < 8 && y >= n - 8)
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) {
        h = Math.imul(h ^ (semente.charCodeAt((x * y + x) % semente.length) + x * 31 + y * 17), 16777619)
        if (!canto(x, y) && (h >>> 13) & 1) saida.push([x, y])
      }
    return saida
  }, [semente])
  return (
    <svg viewBox={`-2 -2 ${n + 4} ${n + 4}`} role="img" aria-label="QR de demonstração" className="size-48 shrink-0 rounded-lg bg-white text-black">
      {celulas.map(([x, y]) => (
        <rect key={`${x}-${y}`} x={x} y={y} width="1" height="1" fill="currentColor" />
      ))}
      {[
        [0, 0],
        [n - 7, 0],
        [0, n - 7],
      ].map(([x, y]) => (
        <g key={`${x}.${y}`} fill="none" stroke="currentColor">
          <rect x={x + 0.5} y={y + 0.5} width="6" height="6" />
          <rect x={x + 2} y={y + 2} width="3" height="3" fill="currentColor" stroke="none" />
        </g>
      ))}
    </svg>
  )
}

type Passo = 'uso' | 'aceite' | 'qr' | 'meta' | 'pronto'
const rotuloPasso: Record<Passo, string> = { uso: 'Uso', aceite: 'Aceite', qr: 'Ler o QR', meta: 'Meta', pronto: 'Pronto' }

/**
 * Conectar um número (04, A.1; WHATSAPP.md, 4.1): o uso (compartilhado ou de um
 * setor), o aceite do risco, que é obrigatório na conexão por QR, e a leitura
 * do código com o celular do escritório. Sem o aceite, o QR não aparece.
 */
export function ConectarNumero({ inicial, existentes, temIntegrante, podeAceitar, onFechar, onConectar }: { /** Religar um número que já existe: pula o uso. */ inicial?: CanalNumero; existentes: CanalNumero[]; temIntegrante: boolean; podeAceitar: boolean; onFechar: () => void; onConectar: (n: CanalNumero) => void }) {
  const { usuario } = useSessao()
  const [provedor, setProvedor] = useState<ProvedorCanal>(inicial?.provedor ?? 'whatsapp_web')
  const [modo, setModo] = useState<ModoCanal>(inicial?.modo ?? (existentes.some((n) => n.modo === 'compartilhado') ? 'setor' : 'compartilhado'))
  const semNumero = opcoesSetor().filter((o) => !existentes.some((n) => n.modo === 'setor' && n.setores_atendidos[0] === o.valor))
  const [setor, setSetor] = useState<SetorIntegrante>(semNumero.find((o) => o.valor !== 'gestao_atendimento')?.valor ?? 'gestao_atendimento')
  const [setores, setSetores] = useState<SetorIntegrante[]>(inicial?.setores_atendidos ?? ['gestao_atendimento', 'fiscal', 'dp', 'contabil', 'societario'])
  const [nome, setNome] = useState(inicial?.nome ?? '')
  const [aceito, setAceito] = useState(false)
  const [aceite, setAceite] = useState<AceiteRisco | null>(inicial?.aceite ?? null)
  const [lendo, setLendo] = useState(false)
  const [numero, setNumero] = useState('')
  const jaAceitou = !!inicial?.aceite && inicial.aceite.versao >= VERSAO_CLAUSULA
  const passos: Passo[] = [...(inicial ? [] : (['uso'] as Passo[])), ...(provedor === 'whatsapp_web' ? [...(jaAceitou ? [] : (['aceite'] as Passo[])), 'qr' as Passo] : ['meta' as Passo]), 'pronto']
  const [indice, setIndice] = useState(0)
  const passo = passos[Math.min(indice, passos.length - 1)]
  const avancar = () => setIndice((i) => i + 1)

  // Número novo da demonstração: o próximo livre da faixa do escritório.
  const conectar = () => {
    setLendo(true)
    window.setTimeout(() => {
      const usados = new Set(existentes.map((n) => n.numero))
      let k = 4
      while (usados.has(`+55 11 93000-000${k}`) && k < 9) k++
      const livre = usados.has(`+55 11 93000-000${k}`) ? `+55 11 93000-${String(1000 + existentes.length)}` : `+55 11 93000-000${k}`
      setNumero(inicial?.numero ?? livre)
      setLendo(false)
      avancar()
    }, 1400)
  }

  const nomePadrao = modo === 'setor' ? `Atendimento · ${rotuloSetor[setor]}` : 'Atendimento'
  const pode = { uso: modo === 'setor' || setores.length > 0, aceite: aceito && podeAceitar, qr: false, meta: false, pronto: true }[passo]
  const rotuloAcao = { uso: 'Continuar', aceite: 'Aceitar e mostrar o QR', qr: 'Aguardando o celular', meta: 'Aguardando a Meta', pronto: 'Concluir' }[passo]

  const seguir = async () => {
    if (passo === 'aceite') {
      setAceite(await registrarAceite(usuario.nome))
      return avancar()
    }
    if (passo !== 'pronto') return avancar()
    const setoresFinais = modo === 'setor' ? [setor] : setores
    onConectar({
      ...(inicial ?? {
        id: `num-${numero.replace(/\D/g, '').slice(-8)}`,
        numero,
        nome: nome.trim() || nomePadrao,
        provedor,
        modo,
        setores_atendidos: setoresFinais,
        setor_entrada_id: setoresFinais.includes('gestao_atendimento') ? 'gestao_atendimento' : setoresFinais[0],
        triagem: modo === 'setor' ? 'manual' : temIntegrante ? 'integrante' : 'menu',
        quem_passa_pelo_menu: 'por_contexto',
        principal: !existentes.some((n) => n.principal),
      }),
      aceite: provedor === 'whatsapp_web' ? aceite : null,
      estado: 'conectada',
      estado_desde: agoraCrm(),
      estado_detalhe: undefined,
    })
  }

  return (
    <GavetaFormulario
      aberta
      largura="lg"
      onFechar={onFechar}
      titulo={inicial ? `Ligar ${inicial.numero}` : 'Conectar número'}
      descricao={passo === 'aceite' ? 'Leia antes de ligar: esta conexão não é a oficial do WhatsApp.' : 'Você precisa do celular do escritório por perto.'}
      acao={rotuloAcao}
      acaoDesabilitada={!pode}
      onAcao={() => void seguir()}
      secundaria={
        indice > 0 && passo !== 'pronto' && !lendo ? (
          <Button type="button" variant="ghost" className="rounded-full" onClick={() => setIndice((i) => i - 1)}>
            Voltar
          </Button>
        ) : undefined
      }
    >
      <Passos passos={passos.map((p) => rotuloPasso[p])} atual={indice} />

      {passo === 'uso' && (
        <>
          <SeletorModo valor={modo} onMudar={setModo} />
          {modo === 'setor' ? (
            <Campo rotulo="Setor" ajuda="As conversas novas deste número caem direto nele.">
              {(id) => <CampoEscolha id={id} valor={setor} onMudar={setSetor} opcoes={semNumero.length ? semNumero : opcoesSetor()} />}
            </Campo>
          ) : (
            <div className="flex flex-col gap-1.5">
              <span className="text-sm font-medium">Setores que atendem por ele</span>
              <Fichas rotulo="Setores atendidos" valores={setores} onMudar={setSetores} opcoes={opcoesSetor()} />
              {!setores.length && <span className="text-destructive-text text-xs">Escolha ao menos um setor.</span>}
            </div>
          )}
          <Campo rotulo="Nome no WhatsApp" ajuda="É o que o cliente vê.">
            {(id) => <CampoTexto id={id} valor={nome} onMudar={setNome} placeholder={nomePadrao} />}
          </Campo>
          <Campo rotulo="Conexão" ajuda={provedor === 'whatsapp_web' ? 'Com o celular do escritório. Incluída no plano; pede o aceite do risco.' : 'Para enviar em massa. Paga à Meta, sem risco de bloqueio por conexão não oficial.'}>
            {(id) => (
              <CampoEscolha
                id={id}
                valor={provedor}
                onMudar={setProvedor}
                opcoes={[
                  { valor: 'whatsapp_web', rotulo: 'Por QR (não oficial)' },
                  { valor: 'whatsapp_cloud', rotulo: 'API oficial da Meta' },
                ]}
              />
            )}
          </Campo>
        </>
      )}

      {passo === 'aceite' && <AceiteDoRisco aceito={aceito} onAceitar={setAceito} podeAceitar={podeAceitar} />}

      {passo === 'qr' && (
        <div className="flex flex-col items-start gap-5 sm:flex-row">
          <div className="flex flex-col items-center gap-2 self-center sm:self-start">
            <QrDemonstracao semente={`${inicial?.id ?? nomePadrao}-${provedor}`} />
            <SeloDemonstracao fonte="WhatsApp" />
          </div>
          <div className="flex min-w-0 flex-col gap-3 text-sm">
            <ol className="flex list-decimal flex-col gap-1.5 pl-5">
              <li>No celular do escritório, abra o WhatsApp.</li>
              <li>Toque em Configurações e depois em Aparelhos conectados.</li>
              <li>Toque em Conectar aparelho e aponte para o código.</li>
            </ol>
            <p className="text-muted-foreground text-xs">O número continua no celular. Abra o WhatsApp nele ao menos uma vez a cada 14 dias para não desligar.</p>
            <Button type="button" variant="outline" className="w-fit rounded-full" onClick={conectar} disabled={lendo}>
              {lendo ? <SpinnerIcon className="animate-spin" /> : <DeviceMobileIcon />} {lendo ? 'Lendo o código…' : 'Simular a leitura no celular'}
            </Button>
          </div>
        </div>
      )}

      {passo === 'meta' && (
        <div className="flex flex-col gap-3 text-sm">
          <p>A janela da Meta pede a conta da empresa no Facebook e um código por SMS. O número continua no WhatsApp Business do celular.</p>
          <Button type="button" variant="outline" className="w-fit rounded-full" onClick={conectar} disabled={lendo}>
            {lendo ? <SpinnerIcon className="animate-spin" /> : <WhatsappLogoIcon />} {lendo ? 'Aguardando a Meta…' : 'Abrir a conexão da Meta'}
          </Button>
          <SeloDemonstracao fonte="WhatsApp Business (Meta)" />
        </div>
      )}

      {passo === 'pronto' && (
        <div className="flex flex-col gap-3 text-sm">
          <p className="flex items-center gap-2 font-medium">
            <CheckCircleIcon weight="fill" className="text-success size-5 shrink-0" />
            <span>
              <span className="tabular-nums">{numero}</span> conectado
            </span>
          </p>
          <ul className="flex list-disc flex-col gap-1 pl-5">
            {inicial ? <li>As mensagens que chegaram enquanto ele estava fora entram agora nas conversas.</li> : modo === 'setor' ? <li>As conversas novas caem direto em {rotuloSetor[setor]}.</li> : <li>{temIntegrante ? 'O integrante de Atendimento recebe, conversa e repassa ao setor certo.' : 'O chatbot recebe e o cliente escolhe o assunto no menu.'}</li>}
            {aceite && provedor === 'whatsapp_web' && <li>Risco aceito por {aceite.por}, versão {aceite.versao} do texto.</li>}
          </ul>
          {provedor === 'whatsapp_cloud' && (
            <Aviso tom="neutro" icone={<SealCheckIcon className="size-4" />}>
              Conexão oficial: os comunicados em massa podem sair por este número.
            </Aviso>
          )}
        </div>
      )}
    </GavetaFormulario>
  )
}

/** O aceite guardado: quem, quando, a versão e o texto que a pessoa leu. */
export function GavetaAceite({ numero, onFechar }: { numero: CanalNumero; onFechar: () => void }) {
  const a = numero.aceite
  if (!a) return null
  const d = new Date(a.em)
  return (
    <Sheet open onOpenChange={(v) => !v && onFechar()}>
      <SheetContent className="gap-0 sm:max-w-md">
        <SheetHeader>
          <SheetTitle>Aceite do risco · {numero.numero}</SheetTitle>
          <SheetDescription>O texto como foi aceito. O registro não muda nem se apaga.</SheetDescription>
        </SheetHeader>
        <AreaRolagem className="flex-1 px-4 pe-aviso [--pe:1.5rem]">
          <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-sm">
            <dt className="text-muted-foreground">Quem aceitou</dt>
            <dd>{a.por}</dd>
            <dt className="text-muted-foreground">Quando</dt>
            <dd className="tabular-nums">
              {d.toLocaleDateString('pt-BR')}, às {d.toTimeString().slice(0, 5)}
            </dd>
            <dt className="text-muted-foreground">Versão do texto</dt>
            <dd>{a.versao}</dd>
            <dt className="text-muted-foreground">Aparelho</dt>
            <dd className="min-w-0 break-words">{a.agente}</dd>
            <dt className="text-muted-foreground">Impressão digital</dt>
            <dd className="min-w-0 font-mono text-xs break-all">{a.hash}</dd>
          </dl>
          <p className="bg-sunken mt-4 rounded-lg p-4 text-sm leading-relaxed">{a.texto}</p>
        </AreaRolagem>
      </SheetContent>
    </Sheet>
  )
}
