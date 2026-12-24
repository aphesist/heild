# Entrega WF-CRM · CRM com número único

Branch `wf-crm-numero-unico` (base `wireframe`). Fonte: `docs/planos/subplanos/04-CRM.md`, adendos A.1 a A.13. Serviços pagos e IA seguem simulados; nada foi aplicado em nuvem e não há migração.

## O que foi feito

| Item | Onde ver | Como funciona |
| --- | --- | --- |
| Números e modos (A.1) | CRM › Números | Um cartão por número: compartilhado ou de um setor, setores, triagem e saúde, mudados no próprio valor. Conectar: uso, aceite do risco, QR. Sem aceite, sem QR. O aceite guarda quem, quando, versão e texto inteiro. |
| Triagem do integrante (A.3, A.5, A.6, A.10) | CRM › Conversas | Conversa sem menu, uma pergunta por vez; repassa com o motivo quando tem certeza; reclamação vai direto a uma pessoa; número desconhecido é identificado antes. Cada mensagem diz quem falou. Transferir mantém o número e mostra antes o que o cliente recebe; o destino abre com a conversa anterior. Nenhuma mensagem some. |
| Chatbot sem IA (A.2, A.4) | CRM › Números › Fluxo do chatbot | Perguntas, opções, destinos e mensagens editados no lugar. A conferência acusa opção sem destino, laço e beco sem saída, e trava a publicação. O teste roda na própria tela. Com integrante, a tela avisa que nenhum cliente vê o menu. |
| Horário (A.12) | CRM › Números › Horário | Desligado por padrão. Ligado, quem escreve fora recebe a resposta fixa, sem IA, com o horário; a triagem espera abrir. "Testar" mostra os dois casos com o dia e a hora escolhidos. |
| Envio por categoria (A.11) | Configurações › Integrantes e CRM › Números › Respostas do integrante | Nove categorias: cartão (padrão), automático ou desligado. No cartão, a mensagem do cliente vem à vista e os valores mudam no lugar. |
| Sugestão com lacunas (A.13) | CRM › Conversas › integrante sugere | Já atendia ao adendo; entrou no teste. |

Para ver ao vivo: painel Demonstração (Ctrl+Shift+D), bloco do CRM: cliente escreve no compartilhado, responde que é da folha, desconhecido, reclamação, some no chatbot, o expediente abre, guia emitida, número cai e volta.

## Segundo PR (depois do #63)

- **Pergunta frequente** (`resposta_factual`), a décima categoria de envio.
- **E-mail sem remetente confirmado:** aviso na conversa e na lista, com documento e cadastro travados até uma pessoa confirmar (`app/src/telas/crm/remetente.tsx`).
- **Mensagem editada no celular:** o texto atual no balão e o original num toque.
- **Acabamento de CRM › Números:** no celular, o botão desce e o subtítulo usa a largura toda; as notas fecham o vão sob o cartão da esquerda; os treze cadastros ficam numa linha só, que rola.
- **Título no escuro:** não mudou. A cor dele já é a mais clara (`texto`, contra `texto suave` do subtítulo); ele só apaga quando a página rola e passa pelo esmaecido do topo, igual no claro.

## Terceiro PR (depois do #72)

- **Base de perguntas frequentes** (proposta da coordenação, para o dono ver): em Números › Respostas do integrante, na linha "Pergunta frequente". Escrever, corrigir no lugar, aprovar; texto mudado volta a rascunho; "Automático" só com ao menos uma aprovada. Guardada em `registro_tela` (`crm.perguntas`).
- **Quem escreveu não é contato do cliente** (`nao_e_contato`): aviso e confirmação próprios e, depois, a oferta separada e opcional de adicionar como contato.
- **Aviso automático fora das 8h às 20h:** "na fila: sai às 8h", com o dia quando não é hoje.
- **Fim da conversa:** a última mensagem não fica mais atrás do botão do chat.
- **Data, hora, prazo e valor não se cortam:** conferido em 320 e 390 px em Conversas (dezesseis abertas), Leads, Comunicados, Números e base de perguntas. Só havia um caso, corrigido: a próxima ação do lead ("enviada há 3 dias · vista ontem") agora quebra. A prévia da mensagem na lista de conversas segue cortada: é o começo do texto que alguém escreveu.

Arquivos compartilhados: `nucleo/permissoes/ferramentas.ts` (quatro linhas: `base_perguntas.listar`, `.salvar`, `.tirar` e `.aprovar`, os nomes do servidor), `dados/crm.ts` (campos opcionais), `ambiente/lab-s05.tsx` (três botões de demonstração). O arquivo do horário (`AbaHorario.tsx`) solta a fila quando o relógio de "Testar" anda.

**Defeito do componente comum, encontrado pelo `s05b`:** a pilha de avisos do canto cobre as ações da direita das listas por até 8 segundos. Está com a WF-QA-A; ver o DECISOES.

**Roteiros sem depender do tempo:** `scripts/lib/esperas.cjs` espera o resultado em vez de contar milissegundos, aciona pelo teclado o que os avisos podem cobrir e desloca só a data. O `clock.install` do Playwright atrasava os cronômetros da página, e os avisos demoravam a sair.

## Quarto PR (o que chega ao cliente, inteiro, antes de aprovar)

O cartão que manda algo a um cliente mostra para quem vai (nome, canal, número ou e-mail), o assunto, a mensagem inteira e cada anexo com nome, tipo e competência, e só depois os botões. Vale na conversa, na central de aprovações e na confirmação do "Aprovar os N". Corrigir um valor muda a mensagem na hora. A regra e os motivos estão no DECISOES.

- **Peça:** `components/compostos/ao-cliente.tsx` (`OQueClienteRecebe`). O cartão a mostra quando recebe `aoCliente` (`dados/tipos.ts`).
- **CRM:** `aoClienteDoCartao` (`numero-unico/motor.ts`) monta o texto com a mesma função que envia; o que se lê é o que sai.
- **Também corrigidos:** o reenvio por outro canal, a proposta ao lead e o rascunho do boletim, que rolava por dentro.
- **Lead sem número:** proposta, contrato e retomada ficam travados, com o que falta; o WhatsApp se completa na própria ficha.
- **Teste:** blocos `central`, `reenvio` e `lead` do `s05b`. **Ficha:** "Envios na central de aprovações" (`crm-central`), com 60, 600 e 3.000 caracteres.

### Outros módulos: cartões que mandam algo ao cliente sem mostrar a mensagem

Para cada um, basta preencher `aoCliente` ao criar o cartão. Caminhos a partir de `app/src/`.

| Módulo | Onde | O que sai | O que falta |
| --- | --- | --- | --- |
| Fiscal | `telas/painel/fiscal.tsx:599` | guias | destinatário, mensagem; anexos só como valores |
| Fiscal | `telas/painel/fiscal.tsx:610` | cobrança de guia (também `s03/gatilhos.tsx:71`) | destinatário e mensagem |
| Fiscal | `telas/painel/fiscal.tsx:950` | resumo do mês | **texto cortado em 90 caracteres no próprio dado**; o inteiro está em `dados.texto` |
| Contábil | `telas/painel/contabil.tsx:235` | cobrança de documentos | a mensagem existe em `dados.texto` e não aparece; destinatário |
| Contábil | `telas/painel/contabil.tsx:475` | pergunta sobre lançamentos | o mesmo |
| Contábil | `telas/painel/contabil.tsx:838` | relatório e declaração | destinatário e mensagem |
| Consultoria | `telas/painel/consultoria.tsx:176`, `:450`, `:513` | parecer e estudos | destinatário e mensagem |
| DP | `telas/painel/dp.tsx:253`, `:470`, `:760`, `:969` | contrato, pacote da folha, simulado e termo | destinatário (só "contato do assunto folha") e mensagem |
| Notas | `telas/painel/notas/blocos.tsx:146` | orientação de autXML | a mensagem existe em `acao.texto` e não aparece; destinatário |
| Societário | `telas/painel/societario.tsx:478`, `:948`, `:1071` | contrato para assinar, régua de certificados, pedido de acessos | destinatários e mensagem de cada um |
| Obrigações | `telas/painel/obrigacoes.tsx:1037` | cobrança de pré-requisitos em lote | destinatários e mensagem de cada um |
| Documentos | `telas/painel/documentos-aba.tsx:118` | documento | destinatário e mensagem |
| Painel | `telas/painel/trilha/index.tsx:491` | dossiê ao sucessor | endereço do sucessor e mensagem |
| Arquivos | `telas/arquivos/acoes-documento.tsx:336` | documento | endereço, mensagem e tipo do anexo |
| Implantação | `telas/implantacao/ImplantacaoTela.tsx:475` | campanha de acessos | destinatários e mensagem |
| BPO | `telas/bpo/ImplantacaoBpo.tsx:311`, `:376` | convite do app | endereço e mensagem |
| Financeiro | `telas/financeiro/CobrancaTela.tsx:292`, `:297` | cobrança firme (D+10) e aviso formal (D+30) | destinatário por nome e mensagem; o texto do cartão manda "pré-visualizar", e não há prévia |
| Financeiro | `telas/financeiro/ContratosTela.tsx:180`, `:672`, `:756`, `:995` | aditivo, proposta de avulso (dois lugares) e cartas de reajuste | destinatários e mensagem |
| Financeiro | `telas/financeiro/CobrancaTela.tsx:69`, `:212`, `:338`, `:349`; `ContratosTela.tsx:830` | cobranças do mês, substituição, acordo e avulsa | a conferir com o módulo: a aprovação emite a cobrança, e o aviso ao cliente vem junto |
| App do cliente | `cliente/motor.ts:47`, `:71`, `:93`, `:114` | simulado, declaração, termo, reenvio | endereço e mensagem |
| App do cliente | `cliente/motor.ts:134` | resposta no app | a mensagem aparece; falta a empresa |
| Demonstração | `dados/simulacao.ts:267`, `:418`, `:571`, `:622`; `dados/exemplo.ts:618`, `:794` | prévias da folha, guias, PGDAS-D com a guia, assinatura | mensagem (os textos estão em `ambiente/efeitos.tsx`) |

**Lugares que aprovam sem mostrar o cartão**, e portanto também sem a mensagem, seja qual for o módulo: o sino (`ambiente/interface.tsx:286`), a Visão geral, com o lote (`telas/inicio/widgets-inicio.tsx:269`) e cada aviso (`:281`), e os pendentes do Painel (`telas/painel/anatomia.tsx:185`). Os envios do CRM não passam por eles. Sugestão: quando o cartão manda algo a um cliente, trocar "Aprovar" por "Ver e aprovar", que abre a central nele.

## Onde está o código

- `app/src/telas/crm/numero-unico/`: regras puras (`canais`, `fluxo`, `triagem`, `horario`, `envio`, `perguntas`, `clausula`), o motor que as liga à loja (`motor`) e as telas.
- Dados: `registro_tela` (`crm.numeros`, `crm.fluxos`, `crm.horario`, `crm.envio.categorias`, `crm.perguntas`) e campos em `extras.tela` da conversa. Os cartões são linhas de `cartao_aprovacao` (`mensagem.enviar_modelo`), as mesmas da central de aprovações. Vale nos adaptadores local e Supabase.
- UI Lab: grupo "CRM com número único", treze fichas (`app/src/lab/fichas-crm.tsx`). Cenário: `app/src/nucleo/semente/cenarios/crm.ts`.

## Arquivos compartilhados tocados

- `nucleo/semente/cenario.ts`: importação e uma linha em `MODULOS`.
- Trazidos de outras trilhas, sem mudança: `4b4c950` (WF-QA-B, cenários nas telas reais) e `4d97b67` (WF-QA-A, seletor de hora). Quem integrar depois recebe os mesmos commits.
- `nucleo/permissoes/ferramentas.ts`: só acréscimo, as ferramentas do A.7.
- `ambiente/efeitos.tsx`: os cartões `s05b-` vão para o CRM.
- `ambiente/lab-s05.tsx`: botões de demonstração.
- `dados/crm.ts`: campos opcionais e duas conversas novas no fim (Loja Bela Vista e Café Central).
- `lab/UiLab.tsx`: registro das fichas.
- `telas/config/integrantes-s09.tsx`: só o bloco de envio ao cliente e a lista de clientes-piloto (sai o interruptor).
- `components/ui/formulario.tsx` e `lab/fichas.tsx`: `Segmentado` com opção impedida (commit próprio, `e2e6cba`).

`telas/crm/config/Numero.tsx` ficou sem uso, porque o cartão novo o substitui, e foi apagado com o aceite da coordenação.

## Testes

| Verificação | Resultado |
| --- | --- |
| `npm run build` (regras de rolagem e raios) e typecheck | passam |
| `s05b-crm-numero-unico.cjs` (todos os itens; nove blocos repetidos com o navegador em 15/06/2027, às 3h, e dois num sábado, com o mesmo resultado) | 306 de 306; passa também com o processador 8 vezes mais lento e com avisos que nunca somem |
| Suíte completa (os 20 roteiros `fundacao-fumaca` e `s01` a `s10`), modo local, sobre o `wireframe` em `bfb6492` | 20 de 20, 1.296 verificações, nenhuma falha |
| Ficha `crm-central`, com 60, 600 e 3.000 caracteres e anexo de nome longo, e as outras fichas de cartão e conversa do CRM, cinco larguras | 267 casos, 0 achados |
| A central de verdade em 390, 768, 1024, 1080 e 1440, com resposta de 60, 600 e 3.000 caracteres vinda da base | nas 15, a mensagem inteira antes do botão e nada cortado. Em 4, a régua acusa o esmaecido da lista no vão entre os cartões seguintes, de outros setores; depende de onde a rolagem para |
| `ui-lab-qa.cjs`, fichas do CRM, do `Segmentado` e das abas, cinco larguras | 3.670 casos, 0 achados |
| `ui-lab-qa.cjs`, as quatro telas do CRM e Configurações › Integrantes, em 390, 768, 1024 e 1440, quatro variantes | 80 casos, 0 achados |
| Mesmo detector em todas as abas de Números e nas gavetas, claro e escuro (rodada do segundo PR) | 228 telas, em seis larguras, 0 achados |
| As telas do CRM de novo neste PR, em 390, 768, 1024 e 1440, quatro variantes | 64 casos, 0 achados |
| `ui-lab-qa.cjs --variantes=cen:…`, as quatro telas do CRM com 0, 1, 15, 50 e 200 itens e textos e valores extremos, em 390 e 1440 | 40 casos, 0 achados |
| `qa-edicao.cjs` em 390, 768, 1024 e 1440 | passa |

## O que falta

- `conversa.confirmar_remetente` existe no branch `be-e6-crm`, ainda fora do `backend`. A ligação das telas ao servidor (adaptador `api`) fica para depois: até lá, a trava do remetente, a base de perguntas e a fila valem só na tela.
- A regra que reconhece pergunta sobre dado do cliente (`pedeDadoDoCliente`) está mais completa no servidor do que na demonstração. O servidor também não deixa sair sozinha a resposta com data, valor ou número; a tela só alerta. As duas chegam com o adaptador `api` (`base_perguntas.listar` traz `pede_dado_do_cliente` e `sempre_com_cartao`).
- **Variáveis dos modelos:** os exemplos da tela (`app/src/dados/crm.ts`) usam `{nome}`, `{valor}` e `{data}`; as do servidor são `{cliente}`, `{servico}`, `{competencia}`, `{vencimento}`, `{documento}` e as demais do BE-E6. No servidor, modelo com variável livre nunca dispensa o cartão (`MODELO_COM_VARIAVEL_LIVRE`): com os nomes de hoje, nenhuma categoria iria ao automático. Trocar os nomes na ligação.
- **Do #67, na mesma ligação:** `conversa.adicionar_contato`, `conversa.tirar_contato`, `conversa.confirmar_documento` e a recusa `CLIENTE_MUDOU`. O mapa está em `docs/backend/entregas/BE-E6.md`, "O que o adaptador `api` da tela precisa chamar".
- O botão "modo simulação", em Conversas, quebra em duas linhas com texto longo. A WF-QA-A corrige na junção dela.
- O serviço de WhatsApp, o QR e a leitura da saúde do número são simulados; o texto do aceite é o do plano e precisa da revisão jurídica prevista.
- O modo Supabase não foi exercitado nesta sessão (sem `.env.local`, por regra da onda); usa o mesmo caminho de gravação das outras telas.
