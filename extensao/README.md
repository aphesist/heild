# Extensão de navegador da Heild

Chrome e Edge, Manifest V3. Desenho: `docs/planos/apis/EXTENSAO.md` (no `main`). Entrega, permissões e publicação: [`docs/backend/entregas/EXT.md`](../docs/backend/entregas/EXT.md).

```bash
cd extensao
npm ci
npm run typecheck
npm test              # unidade (a leitura de página usa o Chromium)
npm run test:e2e      # extensão carregada no Chromium, contra o servidor simulado (~3 min; precisa de openssl)
                      # HEILD_CHROME=<executável> troca o navegador (versão mínima: 140)
                      # com HEILD_API_REAL=<url>, também contra o servidor do Timesheet em demonstração
                      # com HEILD_APP=1 junto, também a página de vínculo do app/ (precisa de `npm ci` em app/
                      # e do servidor com HEILD_ORIGENS=https://app.heild.test)
npm run construir     # dist/producao/, para "carregar sem compactação"
HEILD_HOSTS_ARMAZENAMENTO=<host do bucket> npm run empacotar     # dist/heild-extensao-<versão>-{chrome,edge}.zip
```

| Variável do build | Padrão | Para quê |
| --- | --- | --- |
| `HEILD_ORIGEM_API` | `https://api.heild.com.br` | API (proposta: domínio ainda não comprado) |
| `HEILD_ORIGEM_APP` | `https://painel.heild.com.br` | Plataforma, onde fica a página de vínculo |
| `HEILD_ORIGENS_MARCA_BRANCA` | vazio | Domínios de escritórios com marca própria, por vírgula, sem curinga |
| `HEILD_HOSTS_ARMAZENAMENTO` | vazio | Host exato do bucket para onde o arquivo sobe; o `empacotar` falha sem ele |

| Pasta | O que tem |
| --- | --- |
| `src/contrato.ts` | **Todo** o formato das chamadas à API, em Zod: troca de formato se faz só aqui |
| `src/nucleo/` | Regras puras: portais, identificação do cliente, pulso, pausa, fila, downloads, estados |
| `src/fundo/` | Service worker: armazenamento, cofre do token, API, fila, captura, downloads |
| `src/conteudo/` | Script dos portais: instante da última entrada e identificador do cliente |
| `src/ui/` | Popup, opções e a página de arrastar arquivo; `marca/` é cópia do design system (`npm run marca`) |
| `testes/` | Unidade e ponta a ponta (`e2e/servidor.ts` é a API simulada) |
