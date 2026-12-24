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

## Quinto PR (os outros módulos)

Todo cartão que manda algo a cliente, em qualquer módulo, mostra a mensagem antes do botão, e aprovar envia exatamente o que ele mostrou.

- **Uma função por ação.** `registrarEnvio(acao, monta)` (`ambiente/envios-registro.ts`) monta a mensagem. O cartão mostra o que ela devolve e o efeito manda o que ela devolve (`enviar`, `enviarDoCartao` em `ambiente/envios.ts`). As de cada módulo ficam ao lado do efeito; as do Fiscal, Contábil e Consultoria em `telas/painel/s03/envios.ts`, as do Financeiro em `telas/financeiro/envios.ts` e as dos cartões da demonstração em `ambiente/envios-fixos.ts`.
- **Para quem vai.** `destinoDo` usa a conversa do setor; sem ela, o contato do assunto na ficha. Sem endereço, o cartão diz o que falta e só deixa abrir a ficha ou recusar. Num lote, quem não tem endereço fica de fora, o cartão diz quem, e os outros recebem.
- **Lote.** Até três clientes, a mensagem de cada um. A partir de quatro com o mesmo modelo, a mensagem uma vez, com os campos marcados, e os dados de cada um em lista.
- **Cobrança.** Meio, valor, vencimento e pagador, com a mensagem que acompanha, no texto da régua do escritório.
- **"Ver e aprovar"** no sino, nos avisos do Início (um a um e em lote) e nos pendentes do Painel: abre a central no cartão. Nenhum dos quatro aprova por conta própria.
- **Regra de build.** `scripts/regra-ao-cliente.cjs`, com a lista fechada em `scripts/lib/acoes-cartao.cjs`: 89 ações de cartão, cada uma como "manda" ou "não manda". Ação nova fora da lista, ação que manda sem `registrarEnvio`, efeito que manda por fora do cartão e botão que aprova sem mostrar param o build.
- **Prova.** `scripts/ao-cliente.cjs` põe na central um cartão de cada ação que manda, aprova e compara o que saiu com o que o cartão mostrava: pessoa, canal, texto, assunto e anexos.
- **Ficha.** "Cartão que manda a vários clientes ou cobra" (`crm-cartao-modulos`).

O que mudou para quem usa, além da prévia:

- Cartões que diziam "enviado" e não mandavam nada agora mandam: os do Financeiro, as réguas do Societário, a cobrança em lote de Obrigações, o convite do BPO, a campanha de acessos, contratos, simulados e termos do DP, e "Enviar guias ao cliente" pela aba.
- O cartão "Gerar as cobranças de dezembro" pedido pelo chat aprovava sem fazer nada; agora é o mesmo lote do Financeiro, e decidir um decide o outro.
- A notificação formal de débito vai por e-mail ou, sem ele, pelo app. Nunca pelo WhatsApp.
- O dossiê de saída pede o e-mail do escritório sucessor. O convite do BPO pede o WhatsApp de quem não está na ficha.

### Envio direto

Quando a própria pessoa manda, sem cartão, vale a mesma regra: a confirmação mostra o mesmo bloco antes do botão, e sai o que ela mostrou.

- **Um caminho só.** `useEnvioDireto` (`ambiente/envio-direto.tsx`). `enviarDireto(id, …)` abre a confirmação com `<OQueClienteRecebe>` e manda; `mandar(id, …)` é para o formulário que já mostra o bloco. As mensagens do BPO ficam em `telas/bpo/envios-diretos.ts` e as do Financeiro no fim de `telas/financeiro/envios.ts`.
- **Regra de build.** A mesma `regra-ao-cliente`, com a lista em `scripts/lib/envios-diretos.cjs`, que também guarda o motivo de cada aviso com "enviado" que não vai a cliente.
- **Prova.** `scripts/ao-cliente.cjs` faz pela tela os 51 envios diretos da lista: a mensagem aparece, desistir não manda, confirmar manda o que apareceu. A prova falha se um envio da lista não tiver o caminho até ele. Outro caso prova que sem endereço não há botão de enviar.
- **Sem caminho na tela:** nenhum. O único caso era a gaveta Transmitir, que nenhuma tela abria: saiu do código.
- **Achados ao provar um a um, corrigidos:** "Pedir certificado A1", "Pedir variáveis" e "Cobrar extratos", na lista de Ações do setor, diziam "Feito" sem mandar nada; "Confirmar pelo extrato" dizia "recibo enviado" sem enviar; pedir ao integrante a cobrança de uma tarefa, pelo cartão do chat, dizia "Cobrei" sem cobrar; os horários para reunião saíam sem mostrar a mensagem; ao lead, "Oi, Dr.!" virou "Oi, Dr. Paulo!".
- **O que o integrante faz sem ninguém pedir na hora:** cobrar documentos, a pergunta do PIX e a renovação do certificado param no cartão. O aviso e o lembrete do lote do BPO seguem sozinhos, pelo escalonamento da empresa, e cada passo grava a mensagem. As provas são `sim-docs`, `sim-pix`, `certificado-30-dias`, `cliente-responde` e `direto:bpo.escalonar`, mais `trabalho-simulado-ctb016.cjs`.
- **Texto sem mensagem:** a regra de build confere todo o `src/`, com os dados e a semente da demonstração. O que o histórico conta de antes de ela abrir aponta a mensagem (`cv8`, `cv12` a `cv18`), com o dia e o anexo conferidos.
- **Financeiro na lista de Conversas:** antes a cobrança ficava gravada e a lista não a mostrava. A prova é `historico`, no `ao-cliente.cjs`.
- **Uma fatura, um número:** o app do cliente e as fichas leem a cobrança do Financeiro (`telas/financeiro/faturas.ts`), e o "já paguei" e a contestação do app chegam nela. A prova é `scripts/fatura-unica.cjs`.
- **Contestação:** para a cobrança inteira, e só a resposta da gestão encerra. As telas para responder esperam a BE-E7B.
- **Cartão encerrado:** cancelado, vencido, decidido por outra pessoa ou substituído, mostra como terminou, sem botões, na conversa, na central e no sino. Com a validade passada, também, mesmo que o estado ainda diga pendente.
- **Quem decide:** todo cartão tem linha no banco, e quem não tem alçada lê "Só … pode decidir", sem botão. O clique que escapar é recusado com a mesma frase.
- **Só o que o escritório contratou:** no painel Demonstração, "Só BPO" e o Pacote BPO desligado trocam o Financeiro e o app na origem (`nucleo/semente/contratado.ts`). A mesma prova confere os três cenários.
- **O resto das telas nos dois cenários:** a lista por módulo e a régua com os cenários estão em `docs/wireframe/cenarios-contratados/`; é a próxima trilha.
- **Reenvio de comunicado:** quem o WhatsApp falhou e já recebeu por e-mail fica gravado no comunicado e sai do próximo reenvio, também depois de recarregar. Prova: `scripts/comunicado-reenvio.cjs`.
- **`npm run suite`:** roda todas as provas com um comando e conta erro no console como falha; `--dev` roda no servidor de desenvolvimento, onde o React avisa de chave repetida.
- **Registro:** a mensagem a quem não tem conversa no CRM fica no evento `mensagem.enviar`, com destinatário, texto e anexos.
- **Também corrigido:** o assunto da cobrança preserva nomes próprios ("extrato Inter", e não "extrato inter"); a lista de Provedor e saúde mostra 8 números e o resto em "Ver todos"; `qa-desfazer` prova o aviso "O envio voltou ao cartão" ao mudar a última pergunta aprovada, o ponto que faltava.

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
