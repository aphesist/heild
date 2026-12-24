// Os casos da regra do resumo (scripts/regra-resumo.mjs). `acusa` e `passa` valem para a linha.
/* eslint-disable */
// @ts-nocheck
declare const brl: any, dinheiro: any, Numero: any, NumeroInteiro: any, Kpi: any, Button: any, ValorEditavel: any, CampoNumero: any, CampoTexto: any, CartaoAprovacao: any, CartaoPendente: any, BotaoNivel: any, CaixaSelecao: any, Barras: any, Tooltip: any, postar: any, setFiltro: any, executar: any, repos: any, aprovar: any, pagarTudo: any, nav: any, distribuivel: any, conta: any, criar: any, centavos: any, v: any, x: any

export const arredonda = [
  <p>{brl(v, false)}</p>, // acusa
  <p>{dinheiro(v, 0)}</p>, // acusa
  <p>{brl(v)}</p>, // passa
  <p>{dinheiro(v, 2)}</p>, // passa
  <p>{brl(v, true)}</p>, // passa
  <p>{`Total ${brl(v, false)}`}</p>, // acusa
  <Button>Pagar {brl(v, false)}</Button>, // acusa
  <p data-resumo>{brl(v, false)}</p>, // passa
  <ul data-resumo><li><b>{brl(v, false)}</b></li></ul>, // passa
  <Numero valor={brl(v, false)} rotulo="a pagar" />, // passa
  <NumeroInteiro valor={brl(v, false)} />, // passa
  <Kpi valor={brl(v, false)} rotulo="a pagar" />, // passa
  <Kpi valor={brl(v)} rotulo="a pagar" onClick={() => postar(brl(v, false))} />, // acusa
  <ul data-resumo><li onClick={() => postar({ valor: brl(v, false) })}>x</li></ul>, // acusa
  <CartaoAprovacao cartao={{ argumentos: [{ rotulo: 'Total', valor: brl(v, false) }] }} />, // acusa
  <BotaoNivel onClick={() => postar({ argumentos: [{ valor: dinheiro(v, 0) }] })} />, // acusa
  // resumo: barra do gráfico, que marca a linha
  <Barras dados={[{ detalhe: brl(v, false) }]} />, // passa
]
export const texto = `Lote de ${brl(v, false)}` // acusa
export const frase = (n: number) => dinheiro(Math.abs(n), 0) // acusa
export const curta = (n: number) => dinheiro(n, n > 1 ? 2 : 0) // passa

export const contem = [
  <div data-resumo><Button>Aprovar</Button></div>, // acusa
  <div data-resumo><button type="button">x</button></div>, // acusa
  <div data-resumo><span><a href="#">abrir</a></span></div>, // acusa
  <div data-resumo><input /></div>, // acusa
  <div data-resumo><select /></div>, // acusa
  <div data-resumo><ValorEditavel valor={v} /></div>, // acusa
  <div data-resumo><CampoNumero valor={v} /></div>, // acusa
  <div data-resumo><CampoTexto valor={v} /></div>, // acusa
  <div data-resumo>{x && <CartaoAprovacao cartao={x} />}</div>, // acusa
  <div data-resumo>{x && <CartaoPendente id={x} />}</div>, // acusa
  <div data-resumo>{x.map((y: any) => <BotaoNivel key={y.id} />)}</div>, // acusa
  <div data-resumo><CaixaSelecao /></div>, // acusa
  <div data-resumo><Tooltip conteudo="x"><span>1</span></Tooltip></div>, // passa
  <div data-resumo><Numero valor="1" rotulo="x" /></div>, // passa
  <button type="button" data-resumo onClick={() => setFiltro(x)}><span>1</span></button>, // passa
  <button type="button" data-resumo onClick={() => postar(x)}><span>1</span></button>, // acusa
  <button type="button" data-resumo onClick={() => executar(() => repos.contas.atualizar(x))}><span>1</span></button>, // acusa
  <div role="button" data-resumo onClick={aprovar}><span>1</span></div>, // acusa
  <Kpi valor="1" rotulo="a pagar" onClick={() => pagarTudo(x)} />, // acusa
  <Kpi valor="1" rotulo="a pagar" onClick={() => setFiltro('pagar')} />, // passa
  <Kpi valor="1" rotulo="a pagar" onClick={() => nav.irPara({ aba: 'pagar' })} />, // passa
  <div><Button>Aprovar</Button><p data-resumo>1</p></div>, // passa
]

export const aoReal = [
  { valor: Math.round(distribuivel * 0.55) }, // acusa
  { valor: Math.floor(v) }, // acusa
  { valor: Math.ceil(v / 3) }, // acusa
  { valor: +v.toFixed(0) }, // acusa
  { valor: v | 0 }, // acusa
  { valor: ~~v }, // acusa
  criar(Math.round(conta.valor)), // acusa
  { custo_hora: x ? Math.round(v / x) : 0 }, // acusa
  { valor: centavos(distribuivel * 0.55) }, // passa
  { valor: Math.round(v * 100) / 100 }, // passa
  { pct: Math.round((x.valor / v) * 100) }, // passa
  { horas: Math.round(v) }, // passa
  { minutos: Math.round((x.custo?.maquina_seg ?? 60) / 60) }, // passa
  { largura: Math.floor(v) }, // passa
  // resumo: múltiplo de R$ 50, o mesmo na tela e no cartão
  { valor: Math.round(v / 50) * 50 }, // passa
]

/** O texto do cartão montado no repositório, fora das telas. */
export const doRepositorio = (tx: { gravar: (t: string, x: object) => void }, titulo: string) => {
  tx.gravar('cartao_aprovacao', { resumo_humano: `${titulo} (${dinheiro(v, 0)})` }) // acusa
  tx.gravar('cartao_aprovacao', { resumo_humano: `${titulo} (${dinheiro(v)})` }) // passa
}
