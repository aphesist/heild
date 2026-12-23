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

## Onde está o código

- `app/src/telas/crm/numero-unico/`: regras puras (`canais`, `fluxo`, `triagem`, `horario`, `envio`, `clausula`), o motor que as liga à loja (`motor`) e as telas.
- Dados: `registro_tela` (`crm.numeros`, `crm.fluxos`, `crm.horario`, `crm.envio.categorias`) e campos em `extras.tela` da conversa. Os cartões são linhas de `cartao_aprovacao` (`mensagem.enviar_modelo`), as mesmas da central de aprovações. Vale nos adaptadores local e Supabase.
- UI Lab: grupo "CRM com número único", nove fichas (`app/src/lab/fichas-crm.tsx`). Cenário: `app/src/nucleo/semente/cenarios/crm.ts`.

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
| `s05b-crm-numero-unico.cjs` (novo, os seis itens; cinco blocos repetidos com o navegador em 15/06/2027, às 3h, e dois num sábado, com o mesmo resultado; cerca de 90 s) | 174 de 174 |
| Suíte completa (`fundacao-fumaca`, `s01` a `s10`, `s05b`, `s06b`, `s08a` a `s08d`, `s09b`), modo local | No commit `73da1c6`, 935 verificações passam, nenhuma falha; `s09-arquivos-config` para no meio (abaixo) |
| `ui-lab-qa.cjs`, fichas do CRM, cinco larguras | 2.055 casos, 0 achados |
| `ui-lab-qa.cjs`, Conversas, Números e Configurações › Integrantes, cinco larguras e quatro variantes | 60 casos, 0 achados (igual à base) |
| Mesmo detector nas outras abas de Números e nas gavetas, cinco larguras, claro e escuro | 110 telas, 0 achados |
| `ui-lab-qa.cjs --variantes=cen:…`, as quatro telas do CRM com 0, 1, 15, 50 e 200 itens e textos e valores extremos, em 390 e 1440 | 40 casos, 0 achados |
| `qa-edicao.cjs` em 390, 768, 1024 e 1440 | passa |

`s09-arquivos-config` para no primeiro acesso por convite, e para no mesmo ponto na base `wireframe`: o convite da semente (`cv-carla`, em `nucleo/semente/andrade.ts`) venceu em novembro de 2026 e a tela mostra "convite vencido". Com o relógio do navegador em 18/11/2026, o mesmo teste passa inteiro (48 de 48). A semente e o teste não foram mexidos, porque são de outra trilha.

## O que falta

- A regra única do CNPJ (`nucleo/cnpj.ts`), no lead e na pergunta de CNPJ do chatbot, quando ela entrar no `wireframe`.
- O convite vencido da semente, que trava o `s09-arquivos-config` desde a base.
- O serviço de WhatsApp, o QR e a leitura da saúde do número são simulados; o texto do aceite é o do plano e precisa da revisão jurídica prevista.
- O modo Supabase não foi exercitado nesta sessão (sem `.env.local`, por regra da onda); usa o mesmo caminho de gravação das outras telas.
