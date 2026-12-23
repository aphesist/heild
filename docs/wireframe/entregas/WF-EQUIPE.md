# Entrega WF-EQUIPE · Contas da equipe

**Branch:** `wf-equipe-contas` (de `wireframe`) · **23/12/2026**

## O que ficou pronto

| Item do pedido | O que a tela faz | Onde |
| --- | --- | --- |
| 1. Duas formas de criar a conta | Configurações › **Equipe** (antes "Usuários"): "Convidar" (e-mail) e "Criar com código" (só o e-mail). Código `XXXX-XXXX-XXXX` de uso único, 48 h, mostrado uma vez, com copiar, validade e gerar outro. Bloco "Aguardando o primeiro acesso" com o estado de cada conta (aguardando, vencido, muitas tentativas, sem código) e cancelar com desfazer | `telas/config/UsuariosTela.tsx`, `equipe-codigo.tsx`, `equipe-ficha.tsx` |
| 2. Primeiro acesso | E-mail e código → quem você é → senha → verificação em duas etapas (obrigatória para Administrador e Gestor) → termo. Recusas: `CODIGO_INVALIDO`, `CODIGO_VENCIDO`, `CODIGO_JA_USADO` e tentativas demais | `telas/login/PrimeiroAcesso.tsx`, `VerificacaoDuasEtapas.tsx`, `passos.tsx` |
| 3. Segunda etapa e gestão | Entrada com código do app ou de recuperação; configuração forçada de quem precisa e não tem; em Minha conta: ligar, trocar, códigos novos, desligar; o Administrador redefine a de outra pessoa, sem ver nada | `telas/LoginTela.tsx`, `login/SegundaEtapa.tsx`, `login/BlocoVerificacao.tsx` |
| 4. Diretório | Comunicação interna › Diretório, para todos: foto, nome, cargo, setores, papel, e-mail e telefone; busca, filtro por setor, "Mensagem". Sem custo-hora, salário, horas ou avaliações | `telas/equipe/DiretorioTela.tsx`, `CartaoPessoa.tsx`, `PerfilDeTrabalho.tsx` |

Regras em `nucleo/repositorios/equipe.ts`, com os nomes de ferramenta e de evento do plano. UI Lab: grupo "Equipe e entrada" (código de acesso, primeiro acesso, verificação em duas etapas, cartão de pessoa, diretório). Cenários em `nucleo/semente/cenarios/equipe.ts` (1, 3, 15, 50 e 200 pessoas, textos extremos).

Para ver os estados sem esperar: julia.ramos@ com `VENC-2345-6789` (vencido), lucas@ com `USAD-2345-6789` (já usado) e tiago.moraes@ (convite vencido). Num banco já guardado no navegador, eles aparecem depois de restaurar a demonstração.

**Validade pelo relógio da demonstração** (conserto do `s09` para todas as trilhas, commit e7be1d0): o convite de exemplo aparecia vencido desde 23/11 porque era comparado com o relógio da máquina.

**Sem migração** e nada tocado em nuvem. Nenhuma senha nem código de verdade: a conferência roda no navegador e é simulação; no produto ela é do servidor (trilha B5).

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

## Desvios e propostas

- Verificação obrigatória também para o **Gestor**, como pediu a trilha; o plano (01, 2.5 e P12) só obriga o Administrador.
- Nomes de evento do plano (`conta.codigo_acesso.*`) e os três códigos de recusa, aprovados pela coordenação; o backend ainda precisa se alinhar.
- Cinco tentativas e 15 minutos de bloqueio, com `LIMITE_TAXA` (o código que o backend já usa para excesso de tentativas).
- Os volumes da equipe (1 a 200 pessoas) entram pelas fichas do UI Lab.

## Falta (em pastas de outras trilhas)

- Texto "Usuários" ainda em `telas/inicio/roteador.ts` (WF-QA-A), `telas/config/EscritorioTela.tsx` e `PermissoesTela.tsx` (WF-QA-C), `telas/bpo/ConfigBpo.tsx` (WF-QA-B) e `telas/configuracoes.stories.tsx`.
- No celular, Configurações continua só leitura (regra anterior): criar conta é no computador ou no tablet.
- **Montador da equipe para as telas reais** (`cen:<nome>` com 1 a 200 pessoas): a coordenação pediu que use o auxiliar `cenarios/equipe-base.ts` da WF-QA-A, que ainda não está no remoto. Os volumes da equipe estão nas fichas do UI Lab; nas telas reais, os cenários variam os textos, não o tamanho da equipe.

## Como testar

```bash
cd app
npm run typecheck && npm run build
npx vite --port 6100
node scripts/s09c-equipe-contas.cjs /tmp/s09c
```

Na mão: entre como Fernanda (código do app: 123456) → Configurações › Equipe › Criar com código → saia → "Primeiro acesso com código".

## Testes

Sobre o branch com o `wireframe` de 23/12 (f5e8b45) mesclado, no modo local (sem `.env.local`).

| Verificação | Resultado |
| --- | --- |
| `npm run typecheck` e `npm run build` (com as regras de rolagem e de raios) | passam |
| Suíte completa (`fundacao-fumaca`, `s01` a `s10`, `s06b`, `s08a` a `s08d`, `s09b`, `s09c`) | 18 arquivos, 896 verificações, 0 falhas |
| `s09c-equipe-contas.cjs` (novo) | 85/85 |
| `qa-edicao.cjs` | 198 casos, 0 com falha |
| `ui-lab-qa.cjs`, fichas `equipe-*` (5 larguras) | 391 casos, 0 achados |
| `ui-lab-qa.cjs`, telas Equipe, Diretório e Escritório (5 larguras × 4 variantes) | 60 casos, 0 achados |
| `ui-lab-qa.cjs`, telas Equipe e Diretório com cenários (`cen:i50`, `cen:i15.tl.ve`, `cen:i15.ts`) | 30 casos, 0 achados |

Prints olhados em 390, 768, 1024, 1440 e 1920, claro e escuro.
