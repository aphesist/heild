# Entrega WF-EQUIPE · Contas da equipe

**Branch:** `wf-equipe-contas` (de `wireframe`) · **23/12/2026**

## O que ficou pronto

| Item do pedido | O que a tela faz | Onde |
| --- | --- | --- |
| 1. Duas formas de criar a conta | Configurações › **Equipe** (antes "Usuários"): "Convidar" (e-mail) e "Criar com código" (só o e-mail). Código `XXXX-XXXX-XXXX` de uso único, 48 h, mostrado uma vez, com copiar, validade (data absoluta) e gerar outro. Bloco "Aguardando o primeiro acesso" com o estado de cada conta (aguardando, vencido, muitas tentativas, sem código), revogar o código e cancelar a conta, com desfazer | `telas/config/UsuariosTela.tsx`, `equipe-codigo.tsx`, `equipe-ficha.tsx` |
| 2. Primeiro acesso | E-mail e código → quem você é → senha → verificação em duas etapas (obrigatória para Administrador e Gestor) → termo. Recusas: `CODIGO_INVALIDO`, `CODIGO_VENCIDO`, `CODIGO_JA_USADO` e tentativas demais | `telas/login/PrimeiroAcesso.tsx`, `VerificacaoDuasEtapas.tsx`, `passos.tsx` |
| 3. Segunda etapa e gestão | Entrada com código do app ou de recuperação; configuração forçada de quem precisa e não tem; em Minha conta: ligar, trocar, códigos novos, desligar; o Administrador redefine a de outra pessoa, sem ver nada | `telas/LoginTela.tsx`, `login/SegundaEtapa.tsx`, `login/BlocoVerificacao.tsx` |
| 4. Diretório | Comunicação interna › Diretório, para todos: foto, nome, cargo, setores, papel, e-mail e telefone; busca, filtro por setor, "Mensagem". Sem custo-hora, salário, horas ou avaliações | `telas/equipe/DiretorioTela.tsx`, `CartaoPessoa.tsx`, `PerfilDeTrabalho.tsx` |

Regras em `nucleo/repositorios/equipe.ts` e `regras-conta.ts`, com os nomes de ferramenta e de evento do plano. UI Lab: grupo "Equipe e entrada" (código de acesso, primeiro acesso, verificação em duas etapas, cartão de pessoa, diretório). Cenários em `nucleo/semente/cenarios/equipe.ts` (1, 3, 15, 50 e 200 pessoas, textos extremos).

Para ver os estados sem esperar: julia.ramos@ com `VENC-2345-6789` (vencido), lucas@ com `USAD-2345-6789` (já usado) e tiago.moraes@ (convite vencido). Num banco já guardado no navegador, eles aparecem depois de restaurar a demonstração.

**Validade pelo relógio da demonstração** (conserto do `s09` para todas as trilhas, commit e7be1d0): o convite de exemplo aparecia vencido desde 23/11 porque era comparado com o relógio da máquina.

**Sem migração** e nada tocado em nuvem. Nenhuma senha nem código de verdade: a conferência roda no navegador e é simulação; no produto ela é do servidor (trilha B5).

## Equipe nos cenários das telas reais

`nucleo/semente/cenarios/equipe-base.ts` tem o auxiliar comum, `completarEquipe(foto, tamanho, c)`: tamanho é o número de contas ativas, só acrescenta, é idempotente e usa ids e nomes determinísticos (`cn-u<n>`). O `cenarioEquipe` (em `cenarios/equipe.ts`, último da lista `MODULOS`) usa o auxiliar para `cen:iN`, de 1 a 200 pessoas, sempre com a Fernanda Lima; para menos gente, quem sobra fica desativado. Entra também quem espera o primeiro acesso em cada estado do código, e a equipe já vem dentro dos canais de conversa (sem isso, `useSincronizarCanais` incluía um por um ao abrir e a tela travava). **Vale para todas as telas**: com `cen:i200`, as das outras trilhas também veem 200 pessoas.

**Achado para outras trilhas (já existia sem a equipe):** com `i200`, navegando em sequência na mesma sessão, o Painel › Contábil e o Painel › Consultoria ficam mais de 12 s sem responder. Abertas sozinhas, carregam em menos de 1 s. A WF-QA-B achou a causa provável (um trabalho simulado que não terminava nos cenários) e o conserto chega com o #71. Com `cen:i3`, `#/bpo/rentabilidade` tem dois achados de "vão" (WF-QA-B).

## Arquivos compartilhados (acréscimo)

- `nucleo/permissoes/ferramentas.ts`: 11 ferramentas `conta.*`.
- `nucleo/semente/cenario.ts`: uma linha que expõe os cenários da equipe.
- `ambiente/conta.tsx`: verificação em duas etapas, foto e telefone de trabalho (saiu o interruptor de demonstração).
- `ambiente/suporte.tsx`, `dados/busca-s01.ts`, `telas/modulos.ts`: "Usuários" → "Equipe" e a entrada do diretório.
- `telas/Plataforma.tsx`: a tela do diretório.
- `lab/UiLab.tsx` e `lab/fichas-equipe.tsx` (novo).
- `scripts/fundacao-fumaca.cjs` (nome da aba) e `scripts/lib/rotas-qa.cjs` (rota do diretório).
- `nucleo/semente/andrade.ts`: uma linha que chama `equipe-demo.ts` (novo), no fim da semente.
- `telas/implantacao/ImplantacaoTela.tsx` e `telas/VitrineKit.tsx`: só a validade do convite (relógio da demonstração).
- `telas/config/EscritorioTela.tsx` (WF-QA-C): só o texto do segundo fator, autorizado pela coordenação.
- Cherry-pick do 4b4c950 (WF-QA-B): montadores de cenário por módulo e `cen:<nome>` no QA das telas.
- **Pasta da trilha WF-QA-A:** `telas/interna/AbaEquipe.tsx`, um botão "Diretório" no rodapé.

## Correções da revisão do PR #70 (23/12)

| Achado | O que mudou |
| --- | --- |
| 1. Link de convite ativava conta por código | O link só abre com convite por e-mail pendente; conta por código cai no primeiro acesso. `aceitarConvite` confere convite e validade no núcleo e é quem ativa |
| 2 e 3. Cancelar e reativar; sem volta | Quem nunca entrou reativa como "aguardando", sem código; "Revogar código" mantém a conta; o núcleo recusa ativar por edição |
| 4. Recarregar zerava o bloqueio | Tentativas e espera gravadas na conta, com a hora de liberação na tela |
| 5 e 6. Único Administrador | A ficha só trata como único quem é Administrador ativo; o núcleo recusa rebaixar, bloquear ou desativar o último |
| 7. Segundo fator só na tela | O núcleo lê a política e recusa |
| 8 e 10. Datas | "Vale até dd/mm/aaaa às 15h"; datas guardadas no relógio da demonstração |
| 9. Bloqueio pelo relógio da máquina | Exceção registrada em DECISOES |
| 11. Cancelar sem conferir | Exige conta pendente |
| 12. Números inventados | Desativar mostra o que está no nome da pessoa e repassa de verdade; o limite de usuários vem da assinatura |
| 13 a 16 e 19 | Confirmação ao fechar o código; erro tratado ao tirar a foto; contagem de tentativas igual para e-mail com e sem conta; resposta única na entrada; desfazer regrava só os campos da verificação |

Segunda leitura (sobre o 724ad25):

| Achado | O que mudou |
| --- | --- |
| A. A entrada trocava a verificação de outra pessoa | A porta de entrada só liga, em conta ativa sem verificação, e só a própria pessoa |
| B. Repasse para quem não tem o setor | Só aparece quem atende um dos setores; o resto fica sem responsável, e a ficha diz quanto |
| 6, 7 e 10 | Desfazer, mover, arquivar e desfazer criação passam pela regra da conta; códigos de recuperação exigem a lista completa; a geração do código usa o dia da demonstração |
| C, D, E e G | Reativar recusa o código aberto; o link de convite mostra a mesma tela com ou sem conta; conta que nunca entrou recebe a resposta genérica; a espera sai sozinha na lista, e a ficha mostra quem está parado |

## Limites do wireframe (para a API)

- `concluirPrimeiroAcesso` recebe os ids, não o código, e não olha a espera: na API, a conclusão tem de exigir o código ou um comprovante da conferência.
- Não há sincronização entre abas no banco local: uma aba no meio do primeiro acesso conclui mesmo que a conta tenha sido cancelada em outra.
- Convite por e-mail e código para a mesma conta ao mesmo tempo só acontece pela Vitrine do kit.

## Desvios e propostas

- Nomes de evento do plano (`conta.codigo_acesso.*`) e os três códigos de recusa, aprovados pela coordenação; o backend ainda precisa se alinhar.
- Cinco tentativas e 15 minutos de bloqueio, com `LIMITE_TAXA` (o código que o backend já usa para excesso de tentativas): proposta aceita.
- Recuperação do único Administrador pelo suporte da Heild: proposta, a confirmar com o dono.

## Falta (em pastas de outras trilhas)

- Texto "Usuários" ainda em `telas/inicio/roteador.ts` (WF-QA-A), `telas/config/EscritorioTela.tsx` e `PermissoesTela.tsx` (WF-QA-C), `telas/bpo/ConfigBpo.tsx` (WF-QA-B) e `telas/configuracoes.stories.tsx`.
- No celular, Configurações continua só leitura (regra anterior): criar conta é no computador ou no tablet.

## Como testar

```bash
cd app
npm run typecheck && npm run build
npx vite --port 6100
node scripts/s09c-equipe-contas.cjs /tmp/s09c
```

Na mão: entre como Fernanda (código do app: 123456) → Configurações › Equipe › Criar com código → saia → "Primeiro acesso com código".

## Testes

Depois das correções da revisão, sobre o branch com o `wireframe` que já tem o CRM (#63 e #72), no modo local (sem `.env.local`).

| Verificação | Resultado |
| --- | --- |
| `npm run typecheck` e `npm run build` (com as regras de rolagem e de raios) | passam |
| Suíte completa (`fundacao-fumaca`, `s01` a `s10`, `s05b`, `s06b`, `s08a` a `s08d`, `s09b`, `s09c`) | 19 arquivos, 1171 verificações, 0 falhas. O `s02` parou uma vez com a máquina carregada (item de menu fora da tela, no calendário) e passou sozinho, 29/29 |
| `s09c-equipe-contas.cjs` | 145/145 |
| `qa-edicao.cjs` | 258 casos, 0 com falha |
| `ui-lab-qa.cjs`, fichas `equipe-*` (5 larguras) | 391 casos, 0 achados |
| `ui-lab-qa.cjs`, telas Equipe, Diretório e Escritório (claro e escuro) | 30 casos, 0 achados |
| `ui-lab-qa.cjs`, Equipe e Diretório com 1, 3, 15, 50 e 200 pessoas (`cen:`), antes das correções | 60 casos, 0 achados |
| `ui-lab-qa.cjs`, comunicação interna com 3, 15 e 50 pessoas, antes das correções | 30 casos, 0 achados |
| `ui-lab-qa.cjs`, widgets Time, Carga, Equipe, Produtividade e Permissões, antes das correções | 790 casos, 0 achados |
| `ui-lab-qa.cjs`, todas as telas com `cen:i3`, antes das correções | 156 casos; só os 2 do BPO, que já existiam |

A repetir depois de trazer o #71 (conserto do trabalho simulado que não terminava): o QA visual das telas com 200 itens.

Prints olhados em 390, 768, 1024, 1440 e 1920, claro e escuro.
