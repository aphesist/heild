import { useState } from 'react'
import { Caixa } from '@/components/compostos/blocos'
import { Carregando, EstadoErro } from '@/components/kit'
import { CODIGO_DE_EXEMPLO, CODIGOS_DE_EXEMPLO, contaDoCenario, pessoasDaEquipe, TAMANHOS_EQUIPE, type TextoEquipe } from '@/nucleo/semente/cenarios/equipe'
import { CartaoCodigoAcesso, type EstadoAcesso } from '@/telas/config/equipe-codigo'
import { CartaoPessoa } from '@/telas/equipe/CartaoPessoa'
import { ListaDiretorio } from '@/telas/equipe/DiretorioTela'
import { BlocoVerificacao } from '@/telas/login/BlocoVerificacao'
import { PrimeiroAcesso, type InicioPrimeiroAcesso } from '@/telas/login/PrimeiroAcesso'
import { SegundaEtapa, type ModoSegundaEtapa } from '@/telas/login/SegundaEtapa'
import { ConfigurarVerificacao } from '@/telas/login/VerificacaoDuasEtapas'
import type { FichaLab } from './fichas'
import type { ParamsLab } from './parametros'
import { agoraDaDemonstracao } from '@/nucleo/repositorios/equipe'
import { plural } from '@/lib/plural'

/**
 * Peças das contas da equipe (WF-EQUIPE): o cartão do código, o primeiro
 * acesso, o cartão de pessoa e o diretório, e a verificação em duas etapas.
 * Os mesmos componentes das telas; os dados vêm de semente/cenarios/equipe.ts.
 */
const nada = () => {}
const escritorio = 'Contábil Andrade & Lima Ltda'
const escritorioDe = (t: TextoEquipe) => (t === 'curto' || t === 'numeros' ? escritorio : 'Sociedade de Contabilidade, Auditoria e Assessoria Empresarial Andrade, Lima & Figueiredo Ltda')
const daquiA = (h: number) => new Date(agoraDaDemonstracao() + h * 3_600_000).toISOString()

/** A largura da peça na tela de verdade: a coluna do login e o modal. */
function Coluna({ children }: { children: React.ReactNode }) {
  return <div className="mx-auto w-full max-w-sm">{children}</div>
}

/* ---------- Cartão do código de acesso ---------- */

const variantesCodigo = [
  { valor: 'novo', rotulo: 'Recém-gerado (com o código)' },
  { valor: 'aguardando', rotulo: 'Aguardando primeiro acesso' },
  { valor: 'vencido', rotulo: 'Código vencido' },
  { valor: 'bloqueado', rotulo: 'Muitas tentativas' },
  { valor: 'sem_codigo', rotulo: 'Sem código válido' },
  { valor: 'ativa', rotulo: 'Ativa' },
]

function FichaCodigo({ p }: { p: ParamsLab }) {
  const conta = contaDoCenario('colaborador', p.texto)
  const novo = p.variante === 'novo'
  const estado = (novo ? 'aguardando' : p.variante) as EstadoAcesso
  return (
    <Coluna>
      <CartaoCodigoAcesso
        email={conta.email}
        estado={estado}
        codigo={novo ? CODIGO_DE_EXEMPLO : undefined}
        expiraEm={estado === 'vencido' ? daquiA(-5) : estado === 'sem_codigo' || estado === 'ativa' ? undefined : daquiA(47)}
        liberaEm={estado === 'bloqueado' ? daquiA(0.25) : undefined}
        onGerar={p.estado === 'so-leitura' || estado === 'ativa' ? undefined : nada}
        onRevogar={p.estado === 'so-leitura' || novo || estado === 'ativa' ? undefined : nada}
        gerando={p.estado === 'carregando'}
      />
    </Coluna>
  )
}

/* ---------- Primeiro acesso ---------- */

const variantesPrimeiro = [
  { valor: 'codigo', rotulo: 'Passo: código' },
  { valor: 'errado', rotulo: 'Código errado' },
  { valor: 'vencido', rotulo: 'Código vencido' },
  { valor: 'usado', rotulo: 'Código já usado' },
  { valor: 'tentativas', rotulo: 'Tentativas demais' },
  { valor: 'voce', rotulo: 'Passo: você' },
  { valor: 'senha', rotulo: 'Passo: senha' },
  { valor: 'seguranca', rotulo: 'Segurança (opcional)' },
  { valor: 'seguranca-obrigatoria', rotulo: 'Segurança (obrigatória)' },
  { valor: 'termo', rotulo: 'Passo: termo' },
]

function inicioDe(variante: string, texto: TextoEquipe): InicioPrimeiroAcesso {
  if (variante === 'codigo') return {}
  if (variante === 'errado') return { recusa: { motivo: 'CODIGO_INVALIDO', restantes: 4 } }
  if (variante === 'vencido') return { recusa: { motivo: 'CODIGO_VENCIDO' } }
  if (variante === 'usado') return { recusa: { motivo: 'CODIGO_JA_USADO' } }
  if (variante === 'tentativas') return { recusa: { motivo: 'LIMITE_TAXA', liberaEm: daquiA(0.25) } }
  const passo = variante === 'voce' ? 1 : variante === 'senha' ? 2 : variante === 'termo' ? 4 : 3
  return { passo, conta: contaDoCenario(variante === 'seguranca-obrigatoria' ? 'gestor' : 'colaborador', texto) }
}

function FichaPrimeiroAcesso({ p }: { p: ParamsLab }) {
  return (
    <Coluna>
      <PrimeiroAcesso escritorio={escritorioDe(p.texto)} contas={[]} onVoltar={nada} onEntrar={nada} inicio={inicioDe(p.variante, p.texto)} />
    </Coluna>
  )
}

/* ---------- Cartão de pessoa e diretório ---------- */

function FichaPessoaDoDiretorio({ p }: { p: ParamsLab }) {
  const [pessoa] = pessoasDaEquipe(1, p.texto)
  if (p.estado === 'carregando') return <Carregando linhas={3} />
  const dados = p.variante === 'sem-contato' ? { ...pessoa, telefone: undefined, cargo: undefined, setores: [] } : p.variante === 'muitos-setores' ? { ...pessoasDaEquipe(2, 'muito-longo')[1], nome: pessoa.nome, email: pessoa.email } : pessoa
  return (
    <div className="mx-auto w-full max-w-xs">
      <CartaoPessoa pessoa={dados} voce={p.estado === 'selecionado'} onMensagem={p.estado === 'so-leitura' ? undefined : nada} />
    </div>
  )
}

function FichaDiretorio({ p }: { p: ParamsLab }) {
  if (p.estado === 'carregando') return <Carregando linhas={3} />
  if (p.estado === 'erro') return <EstadoErro descricao="Não deu para carregar a equipe." onTentar={nada} />
  const pessoas = p.estado === 'vazio' ? [] : pessoasDaEquipe(Number(p.variante) || 15, p.texto)
  return <ListaDiretorio key={`${p.variante}:${p.texto}`} pessoas={pessoas} euId="eq-0" onMensagem={nada} />
}

/* ---------- Verificação em duas etapas ---------- */

const variantesVerificacao = [
  { valor: 'ligada', rotulo: 'Perfil: ligada' },
  { valor: 'ligada-obrigatoria', rotulo: 'Perfil: ligada e obrigatória' },
  { valor: 'poucos-codigos', rotulo: 'Perfil: acabando os códigos' },
  { valor: 'desligada', rotulo: 'Perfil: desligada' },
  { valor: 'pendente', rotulo: 'Perfil: pendente' },
  { valor: 'outra-pessoa', rotulo: 'Administrador vendo outra pessoa' },
  { valor: 'configurar', rotulo: 'Configurar: aplicativo' },
  { valor: 'codigos', rotulo: 'Configurar: códigos de recuperação' },
  { valor: 'entrada', rotulo: 'Entrada: código do app' },
  { valor: 'recuperacao', rotulo: 'Entrada: código de recuperação' },
  { valor: 'bloqueada', rotulo: 'Entrada: tentativas demais' },
]

function FichaVerificacao({ p }: { p: ParamsLab }) {
  const conta = contaDoCenario('gestor', p.texto)
  const [entradas, setEntradas] = useState(0)
  const v = p.variante
  if (v === 'configurar' || v === 'codigos')
    return (
      <Coluna>
        <ConfigurarVerificacao key={v} conta={conta.email} escritorio={escritorioDe(p.texto)} motivo="Obrigatória para Gestor." inicioEm={v === 'codigos' ? 'codigos' : 'app'} codigosIniciais={CODIGOS_DE_EXEMPLO} onPronto={nada} onVoltar={nada} />
      </Coluna>
    )
  if (v === 'entrada' || v === 'recuperacao' || v === 'bloqueada') {
    const modo: ModoSegundaEtapa = v === 'entrada' ? 'app' : v === 'recuperacao' ? 'recuperacao' : 'bloqueado'
    return (
      <Coluna>
        <SegundaEtapa key={`${v}:${p.estado}:${entradas}`} usuarioId={conta.id} motivo="Obrigatória para Gestor." inicioEm={modo} erroInicial={p.estado === 'erro' ? 'Código errado. Restam 4 tentativas.' : undefined} onConfirmado={() => setEntradas((n) => n + 1)} onVoltar={nada} />
      </Coluna>
    )
  }
  const ligada = v === 'ligada' || v === 'ligada-obrigatoria' || v === 'poucos-codigos' || v === 'outra-pessoa'
  return (
    <Coluna>
      <Caixa>
        <BlocoVerificacao
          ligada={ligada}
          obrigatoria={v === 'ligada-obrigatoria' || v === 'pendente' || v === 'outra-pessoa'}
          ligadaEm={ligada ? '2026-11-02T12:00:00Z' : undefined}
          codigosRestantes={v === 'poucos-codigos' ? 1 : 8}
          propria={v !== 'outra-pessoa'}
          nome={conta.nome}
          onLigar={nada}
          onTrocar={nada}
          onCodigos={nada}
          onDesligar={nada}
          onRedefinir={nada}
        />
      </Caixa>
    </Coluna>
  )
}

export const fichasEquipe: FichaLab[] = [
  {
    id: 'equipe-codigo',
    nome: 'Cartão do código de acesso',
    grupo: 'Equipe e entrada',
    descricao: 'O código de uso único (48 horas) aparece só logo depois de gerado, com copiar e gerar outro; depois, o cartão mostra o estado da conta, a validade (data absoluta) e revogar, nunca o código.',
    eixos: { estados: ['padrao', 'carregando', 'so-leitura', 'hover', 'foco'], texto: true, variantes: variantesCodigo },
    render: (p) => <FichaCodigo p={p} />,
  },
  {
    id: 'equipe-primeiro-acesso',
    nome: 'Primeiro acesso',
    grupo: 'Equipe e entrada',
    descricao: 'E-mail e código, quem você é, senha, verificação em duas etapas e termo, com cada recusa do código.',
    eixos: { estados: ['padrao', 'hover', 'foco'], texto: true, variantes: variantesPrimeiro },
    render: (p) => <FichaPrimeiroAcesso key={`${p.variante}:${p.texto}`} p={p} />,
  },
  {
    id: 'equipe-verificacao',
    nome: 'Verificação em duas etapas',
    grupo: 'Equipe e entrada',
    descricao: 'O bloco do perfil e da ficha da pessoa, a configuração com QR e códigos de recuperação e a segunda etapa da entrada.',
    eixos: { estados: ['padrao', 'erro', 'hover', 'foco'], texto: true, variantes: variantesVerificacao },
    render: (p) => <FichaVerificacao p={p} />,
  },
  {
    id: 'equipe-pessoa',
    nome: 'Cartão de pessoa',
    grupo: 'Equipe e entrada',
    descricao: 'Foto, nome, cargo, papel, setores e contato de trabalho. Nada de custo-hora, salário, horas ou avaliações.',
    eixos: { estados: ['padrao', 'selecionado', 'so-leitura', 'carregando', 'hover', 'foco'], texto: true, variantes: [{ valor: 'completo', rotulo: 'Completo' }, { valor: 'sem-contato', rotulo: 'Sem cargo, setor e telefone' }, { valor: 'muitos-setores', rotulo: 'Muitos setores' }] },
    render: (p) => <FichaPessoaDoDiretorio p={p} />,
  },
  {
    id: 'equipe-diretorio',
    nome: 'Diretório da equipe',
    grupo: 'Equipe e entrada',
    descricao: 'Busca, filtro por setor e os cartões: equipes de 1, 3, 15, 50 e 200 pessoas; acima de 60, "Mostrar mais".',
    eixos: { estados: ['padrao', 'vazio', 'carregando', 'erro', 'hover', 'foco'], texto: true, variantes: TAMANHOS_EQUIPE.map((n) => ({ valor: String(n), rotulo: `${plural(n, 'pessoa', 'pessoas')}` })) },
    render: (p) => <FichaDiretorio p={p} />,
  },
]
