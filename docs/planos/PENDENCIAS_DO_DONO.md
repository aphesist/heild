# Pendências do dono (fora do sistema)

**Versão 0.1 · 15/11/2026.** O que só o Enzo pode fazer fora do código: contratos, contas, cadastros e conversas. Ficam em aberto até ele resolver. Quando um item for feito, marque `[x]`, ponha a data e registre em [ATUALIZACOES.md](ATUALIZACOES.md) se mudar algum plano.

A origem de cada item está no plano de APIs ([apis/ORDEM_DE_IMPLEMENTACAO.md](apis/ORDEM_DE_IMPLEMENTACAO.md), seções 1, 2.2 e 2.3, e [apis/PERGUNTAS.md](apis/PERGUNTAS.md)).

## 0. Resolvido: os dois projetos do Supabase voltaram (23/12/2026)

Os dois projetos tinham sido pausados pelo plano gratuito, por falta de uso desde 15/11: o HEILD-PROD (`jccwtyeqookthkonbbxn`, do wireframe) e o HEILD-BACKEND (`zfjivmgujytrqaiagvpm`). O Enzo restaurou os dois em 23/12/2026, e a coordenação conferiu: os endereços voltaram a existir por volta das 04h50 (UTC) e a demonstração publicada (`heild-six.vercel.app`) abre a tela de entrada com as contas de demonstração.

- [x] HEILD-PROD restaurado (23/12/2026)
- [x] HEILD-BACKEND restaurado (23/12/2026)
- [ ] **Para não voltar a acontecer:** o plano gratuito pausa de novo depois de cerca de uma semana sem uso. Ou o plano pago, ou uma verificação diária que abra a demonstração e faça uma consulta mínima no projeto do backend (proposta da coordenação, a ligar com o seu de acordo).
- [ ] **Migrações novas no HEILD-BACKEND.** Conferido em 23/12/2026, com o projeto de volta: a conferência `backend-nuvem` conecta e para, como foi desenhada, porque faltam duas migrações no projeto (`20261222120000_e4b_agente.sql`, as tabelas do agente local, e `20261222170000_abertos_fontes.sql`, as fontes públicas). Ela não migra sozinha. Aplicar no projeto pede a sua autorização, como da outra vez, e o token de gestão renovado (item abaixo). Outras virão a cada entrega que entrar no `backend`. **Atualização do mesmo dia:** com a fundação integrada, falta também a migração da trava do cartão (`20261222090000_sync_cartao.sql`), que é só do HEILD-BACKEND e nunca vai ao HEILD-PROD. **Contagem certa, lida da própria conferência depois de a fundação entrar: são quatro.** Além das três acima, falta `20261115180000_s06b_lancamento_manual.sql` (o lançamento manual de horas, que veio com o wireframe atual). Com o Timesheet integrado no mesmo dia, são **cinco**: entra `20261222140000_e7a_timesheet_servidor.sql`. Com o acesso de assistentes externos integrado, são **seis**: entra `20261222160000_mcp_aberto.sql`.
- [ ] **Token de gestão:** o token da API de gestão do Supabase guardado no ambiente das sessões deixou de valer (resposta 401), e o conector do Supabase desta sessão está ligado a outra organização, que não tem os projetos da Heild. Sem um dos dois, as sessões não conseguem conferir o estado dos projetos; renovar quando for preciso.

## 0.1 Pequenas conferências que só uma pessoa de fora consegue fazer (23/12/2026)

- [ ] **Um cálculo no Sicalc, por um contador do piloto.** Falta saber se o Sicalc trunca ou arredonda a fração de centavo na multa e nos juros de mora (não achamos fonte oficial). Pedir a um dos contadores um DARF em atraso cujo cálculo dê fração (por exemplo, principal de R$ 100,70 com 3 dias de atraso: a multa de 0,99% dá R$ 0,99693; o Sicalc mostra R$ 0,99 ou R$ 1,00?) e mandar o print. Até lá, as ferramentas de cálculo respondem com a marca "não conferido com o Sicalc".
- [ ] **Uma segunda guia no Sicalc, pelo mesmo contador.** As fontes oficiais divergem sobre quando a multa de mora começa a contar: a lei diz "primeiro dia subsequente ao vencimento"; as páginas do Sicalc dizem "primeiro dia útil". Pedir um DARF com vencimento numa sexta-feira e pagamento na segunda seguinte (por exemplo, vencimento em 18/12/2026 e pagamento em 21/12/2026): o Sicalc cobra 1 dia de multa (0,33%) ou 3 dias (0,99%)? Até lá a ferramenta segue a regra documentada do Sicalc e avisa da divergência.
- [ ] **Mais duas guias no Sicalc, se o contador puder.** (a) Vencimento em 28/12/2023 e pagamento em 10/01/2024: o Sicalc cobra 9 dias de multa (contando a partir de 02/01) ou 13 (a partir de 29/12, último dia útil do ano, sem atendimento bancário)? (b) Um pagamento em 31/12: o Sicalc aceita a data ou leva para o primeiro dia útil de janeiro, com 1% de juros a mais?
- [ ] **Qual é o sistema do servidor do escritório que guarda os arquivos localmente** (Windows, Linux ou um NAS, e qual): o instalador do agente local muda conforme a resposta, e para NAS ainda não existe pacote.
- [ ] **Com o contador do piloto: quais páginas da Caixa o DP usa (Conectividade Social, FGTS)?** A extensão não mede tempo em sites de banco, e por isso o domínio `caixa.gov.br` inteiro está bloqueado como portal de trabalho. Se o DP usa a Conectividade Social, abre-se só o endereço exato dessa página, não o domínio.

## 0.2 Decisões pequenas que apareceram na construção (23/12/2026)

Nenhuma trava o trabalho: cada uma segue com a proposta abaixo até você dizer o contrário.

- [ ] **Administrador único que perde o aplicativo e os códigos da verificação em duas etapas.** Não há outro Administrador para redefinir. Proposta: a recuperação é pelo suporte da Heild, com conferência de identidade.
- [ ] **Endereço da API em produção.** Proposta: `api.heild.com.br` (o app fica em `painel.heild.com.br`).
- [ ] **Quem vê o custo-hora no Timesheet.** Hoje: Gestor e Administrador. A restrição só a Administrador está pronta atrás de uma configuração.
- [ ] **Holerite e folha no app e nos arquivos.** Proposta já aplicada: só DP, Gestor e Administrador.
- [ ] **Captura de NF-e e CT-e quando outro sistema consulta o mesmo CNPJ na SEFAZ.** Proposta: não liga sozinha; no vínculo do certificado a pessoa responde se outro sistema consulta, e "sim" ou "não sei" deixa pausado (duas consultas concorrentes bloqueiam as duas por uma hora).
- [ ] **CPF e telefone das pessoas dos clientes (sócios e contatos).** Hoje toda a equipe do escritório vê, mesmo com a carteira de clientes ligada. Proposta: com a carteira ligada, o CPF aparece inteiro só para quem tem o cliente na carteira, o Gestor e o Administrador, e mascarado para os demais; o telefone continua visível.
- [ ] **Horário dos avisos automáticos ao cliente (WhatsApp e e-mail).** Hoje nada impede um aviso automático às 3 da manhã. Proposta já aplicada: aviso que o sistema inicia sozinho só sai entre 8h e 20h, no fuso do escritório; resposta a quem acabou de escrever não tem essa trava.
- [ ] **Com o contador do piloto: desconto dado num acordo reduz a nota fiscal de serviço da cobrança de origem?** Hoje não reduz (o desconto é posterior e condicionado ao pagamento).
- [ ] **Acordo de dívida que o cliente não paga.** O plano não diz o que acontece. Proposta já aplicada: a gestão é avisada a cada parcela vencida; nada quebra sozinho; uma pessoa pode quebrar o acordo, com outra aprovando, e aí o desconto deixa de valer (dívida de R$ 1.000,00 com 10% de desconto em 3x de R$ 300,00, uma paga: o saldo volta a R$ 700,00).
- [ ] **Com o contador do piloto: 13º honorário de quem entrou no meio do ano.** O plano só trata o proporcional na saída. Proposta já aplicada, como opção do contrato: os mesmos avos (contrato desde novembro paga 2/12 em dezembro, e não o 13º cheio). **Acerto de 23/12:** enquanto você não decide, o padrão de todo contrato continua o 13º integral, como era; o proporcional é uma opção que se marca no contrato.
- [ ] **Licença da fonte da marca (PP Neue Montreal) para a extensão.** O design system registra licença de uso web. Distribuir o arquivo da fonte dentro do pacote da extensão, na loja do Chrome, pode pedir outra licença (aplicativo ou distribuição). Até você confirmar, a extensão usa a fonte do sistema.
- [ ] **Correção da própria sessão no Timesheet.** Proposta já aplicada: a pessoa corrige a própria sessão direto enquanto o mês está aberto, e a correção fica visível ao Gestor; depois de uma contestação recusada, a mesma sessão só muda pelo Gestor.
- [ ] **Baixa manual de cobrança e pagamento em dobro.** Quando alguém dá baixa à mão e depois chega o aviso do provedor (Asaas), o sistema precisa saber se é o mesmo dinheiro ou um segundo pagamento. Proposta em aplicação: a baixa manual diz por onde o dinheiro entrou. "Pelo boleto ou Pix da cobrança" casa com o aviso que chegar depois. "Fora" (TED, Pix direto na conta, dinheiro) faz o aviso contar como outro pagamento, que vira crédito do cliente para devolver ou abater, com aviso à gestão. Sem a informação, nada se junta sozinho: uma pessoa responde.
- [ ] **Limite de desconto somado.** Vários descontos pequenos seguidos passavam sem chegar ao Administrador (três aditivos de 10% somam 27%). Proposta em aplicação: o limite compara o desconto acumulado do cliente em 12 meses, somando aditivos e acordos; encargo dispensado num acordo conta como desconto.
- [ ] **"Travar estas regras" nas instruções do integrante.** A sessão de revisão das Configurações achou que esse controle aparecia na tela mas nunca era gravado. Proposta em aplicação: o controle sai da tela até você decidir; a recomendação é recriá-lo só junto das instruções pessoais do integrante.
- [ ] **Avisos empilhados no canto da tela.** Três ou quatro ações seguidas empilhavam avisos do pé da tela até o meio, por cima dos botões das listas. Proposta em aplicação: a pilha em repouso ocupa a altura de um aviso, com os anteriores recolhidos atrás, e abre ao passar o mouse; no máximo três vivos.
- [ ] **"SAIR" entre canais.** Quando o cliente manda "SAIR" no WhatsApp, o e-mail também para? Proposta em aplicação: o descadastro vale para o canal por onde veio (aquele número ou aquele endereço), e a equipe é avisada para combinar com o cliente por onde ele recebe as guias.
- [ ] **Reabrir mês fechado do Timesheet.** Nesta entrega, mês fechado fica fechado. A reabertura pede desenho: o que acontece com a fotografia do mês e com o que já foi cobrado.
- [ ] **Texto do aceite do cliente para a manifestação conclusiva de notas.** Hoje o cliente que aceita o termo pelo app autoriza a captura e a ciência, mas não a manifestação conclusiva (confirmar, desconhecer), e a equipe não pode ampliar por ele. Proposta em aplicação: o app oferece esse serviço com um texto de aceite próprio; o texto é proposta e pede a sua leitura (e a de um advogado, se quiser).
- [ ] **Certificado que volta ao uso.** Quando a equipe desfaz a revogação de um certificado, ou tenta desfazer uma revogação feita pelo cliente e é recusada, o cliente é avisado no app. O que o cliente revogou, só ele desfaz.
- [ ] **Horário do suporte da Heild (D11).** Proposta: segunda a sexta, das 8h às 18h.
- [ ] **O que quem aprova pode mudar no cartão.** Proposta em vigor na construção: só os valores editáveis e as lacunas que o cartão mostra; nunca o cliente, o setor nem o registro (para outro cliente, é outro pedido). Ver o adendo de 23/12/2026 no Desenho do Sistema.
- [ ] **Nome do serviço nas mensagens que saem sozinhas.** Proposta em vigor: só o nome público do catálogo; título de tarefa é interno e, sem nome público, a mensagem vai a cartão. Ver o adendo de 23/12/2026 no plano 04.
- [ ] **13º diluído em contrato que começa no meio do ano.** Com o 13º `integral` e a política de diluir nas mensalidades, um contrato que começa em julho cobra a metade no primeiro ano (499,98 de 1.000,01), porque só há seis mensalidades. Fica assim até você dizer: é isso mesmo, ou o 13º inteiro deve caber nos meses que restam?
- [ ] **Quem pode ligar um e-mail ao cadastro do sócio que aprova pagamentos (BPO).** Hoje é a equipe do escritório que convida a pessoa do cliente para o app. Para o sócio que aprova lote de pagamento, isso deixaria alguém da equipe ligar um e-mail seu ao cadastro dele e aprovar por ele. Proposta para a entrega do BPO, antes de ligar o pagamento: o primeiro acesso de quem aprova pagamento pede uma confirmação que não dependa de quem convidou (um código enviado ao telefone do cadastro, ou a confirmação de um segundo Administrador). Na construção de hoje já vale: um acesso vivo por pessoa, e cadastro da equipe não vira acesso de cliente.
- [ ] **Arquivo capturado pela extensão: quando aparece ao cliente.** Proposta em vigor: sozinho, só a guia cujo CNPJ o próprio portal mostra e confere com o cliente; cliente escolhido à mão na extensão espera uma pessoa confirmar na plataforma; folha e holerite sempre esperam. O plano original dizia que a guia chegava ao app sem passo a mais em todos os casos. Ver o adendo de 23/12/2026 em `apis/EXTENSAO.md`. **Endurecido mais tarde no mesmo dia:** a guia só aparece sozinha quando o CNPJ inteiro do cliente está dentro do arquivo e também na página do portal; a guia de filial paga pelo CNPJ da matriz espera uma pessoa. **Pergunta:** o cadastro do cliente deve poder dizer que uma filial (outro CNPJ da mesma raiz) pertence ao mesmo cliente, para essa guia voltar a aparecer sozinha?
- [ ] **Cliente com crédito e a régua de cobrança.** Proposta em vigor: quem tem crédito em aberto no escritório não recebe lembrete, aviso formal nem segunda via sozinho; a régua espera e a gestão é avisada para abater ou devolver. Ver o adendo de 23/12/2026 (mais tarde) no plano 09.
- [ ] **Quando quem pede pode decidir sozinho, no Financeiro.** Para o escritório com um aprovador só não ficar travado, quem pediu pode decidir o próprio pedido em operações do dia a dia (criar cobrança, emitir nota, lembrete, acordo sem desconto, reajuste no índice). Proposta em vigor para três operações mais pesadas: **fechar o mês, cancelar NFS-e e pausar parte dos serviços de um cliente** pedem outra pessoa sempre que o escritório tiver outra com alçada; só quando há uma pessoa só é que ela decide sozinha.
- [ ] **Base de perguntas frequentes do CRM.** Entrou no `wireframe` como proposta, em Números › Respostas do integrante, na linha "Pergunta frequente": a equipe escreve e aprova as respostas; texto alterado volta a rascunho; o modo "Automático" só liga com ao menos uma resposta aprovada. Falta você olhar na demonstração e dizer se fica assim.


## 1. Lista do dia 1 do piloto (caminho crítico)

Os prazos de terceiros não aceleram com IA. Pedir cedo evita travar o piloto em bloco (2 escritórios, 5 clientes cada, todos os setores).

| # | Item | Por quê | Prazo de terceiros | Situação |
| --- | --- | --- | --- | --- |
| 1 | **e-CNPJ A1 da Heild** | Pré-requisito do contrato SERPRO | Em geral no mesmo dia (AC) | [ ] |
| 2 | **Contrato SERPRO** (Integra Contador e Consulta CNPJ) e conversa com o comercial sobre o modelo A (uma contratante para vários escritórios) | Caixa postal do e-CAC, situação fiscal, PGDAS-D e DAS. No piloto vale o preço normal da loja (faixa 1); o modelo A só pesa em escala | Chaves em até 10 min; o aceite do modelo A, a confirmar | [ ] |
| 3 | **Procurações dos 10 clientes** no e-CAC | Sem elas, nenhuma consulta paga ao SERPRO | O escritório tem até 30 dias para aceitar | [ ] |
| 4 | **Conta InfoSimples e DPA** | Certidões e DTE estaduais no piloto | Cadastro imediato; DPA a confirmar | [ ] |
| 5 | **Certificado de assinatura de código OV** do agente local | Sem ele, o Windows mostra o aviso do SmartScreen ao instalar | US$ 150 a 300 por ano | [ ] |
| 6 | **Domínio heild.com.br e página de política de privacidade** | Destrava a verificação do app Google e as lojas da extensão. LP em heild.com.br, sistema em painel.heild.com.br (Locaweb) | — | [ ] |
| 7 | **Contas de desenvolvedor** na Chrome Web Store, no Edge Add-ons e no Microsoft Partner Center | Extensão de navegador e publisher verification da Microsoft | Revisão das lojas, a confirmar | [ ] |
| 8 | **Saída do sandbox do SES** (AWS, São Paulo) | Convites e e-mails do sistema | Horas a um dia | [ ] |
| 9 | **Produção restrita** do ADN (NFS-e), do eSocial e do Reinf | Testes com certificado antes da produção | A confirmar | [ ] |
| 10 | **DPAs** do fornecedor de modelos (Anthropic) e do Supabase | Dado completo vai ao fornecedor de modelos, sem máscara, sob DPA e sem treino | Em geral documento padrão dos termos comerciais | [ ] |
| 11 | **Certificados em nuvem e plano de assinatura eletrônica** para os 2 escritórios | ECD, ECF e o que pede A3; fluxo de assinatura do contador | A confirmar | [ ] |
| 12 | **Número de teste da Meta** (WhatsApp oficial) | Teste da API oficial, que fica só para envio em massa grande pago pelo escritório | — | [ ] |
| 13 | **Projetos Supabase de produção em São Paulo** | O HEILD-PROD atual serve ao wireframe; produção vem depois | — | [ ] |

## 2. Outros

| Item | Detalhe | Situação |
| --- | --- | --- |
| **Cadastro no INLABS** (Imprensa Nacional) | Em inlabs.in.gov.br, quando sair da manutenção. A senha nunca vai para o chat nem para o repositório: o Administrador da Heild digita na tela de integrações e ela vai para o cofre | [ ] |
| **Revisão jurídica da cláusula de aceite do WhatsApp não oficial** | Recomendada, não trava o piloto. O texto está em [apis/WHATSAPP.md](apis/WHATSAPP.md) | [ ] |
| **Mensagem para o Leandro** (15 perguntas) | Rascunho em [Mensagem_para_o_Leandro.md](Mensagem_para_o_Leandro.md) | [ ] |
| **Liberação da Heild no Google Workspace do escritório do piloto** | O administrador do Workspace marca a Heild como app confiável em Controles de API. Passo a passo em [apis/ARMAZENAMENTO.md](apis/ARMAZENAMENTO.md), seção 2.1. Só quando o conector estiver pronto | [ ] |
| **Verificação de escopo restrito do Google e CASA anual** | Só antes de vender em escala; fora do caminho crítico do piloto | [ ] |
| **Parceria com a Thomson Reuters (Domínio)** | Só depois do piloto; até lá, arquivo de troca | [ ] |
| **Lojas de app (Google Play e App Store)** | Depois; o app do cliente é webapp por padrão | [ ] |
