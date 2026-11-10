# Guia de Troubleshooting e Catálogo de Erros Conhecidos

Este guia reúne o histórico completo de erros encontrados durante o desenvolvimento, suas causas raízes exatas e os procedimentos aplicados para resolvê-los de forma duradoura.

---

## 📋 Catálogo de Problemas e Soluções

### 1. `Cannot read properties of undefined (reading 'sendTextMessage')`

- **Sintoma**: Ao tentar despachar uma mensagem, o erro acima aparecia no console ou no painel de diagnóstico da extensão.
- **Causa Raiz**:
  - No `@wppconnect/wa-js`, a propriedade `WPP.webpack.isReady` é um **booleano síncrono** (`boolean`) e **não uma Promise**. Fazer `await WPP.webpack.isReady` retornava `false` imediatamente sem aguardar o carregamento real dos módulos do WhatsApp Web.
  - Ao tentar acessar `WPP.chat.sendTextMessage`, o objeto `WPP.chat` ainda estava `undefined` porque os módulos internos não haviam sido vinculados pelo loader do Webpack.
- **Solução Aplicada**:
  - Implementada a função de sincronização `ensureWebpackReady()`, que aguarda o callback oficial `WPP.webpack.onReady(...)` antes de qualquer execução de envio ou abertura de conversa.
  - Adicionada verificação de segurança antes de acessar `WPP.chat`.

---

### 2. `Uncaught SyntaxError: Cannot use import statement outside a module`

- **Sintoma**: Os scripts de conteúdo (`injected.js` e `isolated.js`) falhavam silenciosamente logo na linha 1 na aba do WhatsApp Web.
- **Causa Raiz**:
  - O Vite / Rollup, ao compilar múltiplos pontos de entrada, gerava code-splitting extraindo helpers para `chunks/_commonjsHelpers-...js` e inserindo um `import { ... } from "..."` na primeira linha dos content scripts.
  - No Google Chrome Manifest V3, **content scripts declarados no `manifest.json` não são módulos ES** e rejeitam instruções `import` estáticas.
- **Solução Aplicada**:
  - Criado o plugin customizado `buildContentScriptsPlugin` no `extension/vite.config.ts`, que utiliza o `esbuild` para compilar `injected.ts` e `isolated.ts` como **arquivos IIFE 100% autocontidos** (`(() => { ... })();`) sem nenhum chunk externo compartilhado.

---

### 3. Mensagens Presas na Fila ("Fila Pendente: 1" ou mais)

- **Sintoma**: O usuário clicava em enviar, a mensagem entrava na fila pendente e nunca era despachada pelo WhatsApp Web.
- **Causas Raízes**:
  1. **Falta da permissão `"tabs"`**: No Chrome MV3, sem a permissão `"tabs"`, `chrome.tabs.query` oculta a propriedade `url` das abas. O background não conseguia encontrar a aba do WhatsApp Web e congelava a fila.
  2. **Delays orgânicos artificiais**: O motor de humanização estava aplicando intervalos variáveis de 20 a 35 segundos (`sleep`) mesmo em mensagens de teste disparadas manualmente pelo botão do popup.
- **Soluções Aplicadas**:
  - Adicionadas as permissões `"tabs"` e `"scripting"` no `extension/manifest.json`.
  - Disparos manuais do popup agora utilizam `priority: 'high'`, que ignora pausas artificiais no background e despacha a mensagem imediatamente.
  - Adicionado o botão **"🗑️ Limpar"** no popup para esvaziar a fila e zerar erros da memória com 1 clique.

---

### 4. Envio no Chat Errado (Conversa que Já Estava Aberta)

- **Sintoma**: Ao solicitar envio para o número `A`, a mensagem era digitada na conversa com o contato `B` que já estava selecionada na tela.
- **Causa Raiz**:
  - A verificação de chat aberto (`isChatOpen`) continha um fallback que retornava `true` caso existisse **qualquer campo de mensagem aberto no rodapé**. Como já havia uma conversa aberta, o sistema achava que já era o destinatário e digitava nela.
- **Solução Aplicada**:
  - **Trava de Segurança Absoluta**: O sistema agora compara estritamente os dígitos e o nome do contato ativo no cabeçalho.
  - **Se o chat ativo NÃO for o do destinatário, o envio é ABORTADO IMEDIATAMENTE** com mensagem de erro clara, impedindo qualquer digitação em conversas alheias.

---

### 5. `Não foi possível localizar o campo de pesquisa na barra lateral do WhatsApp Web`

- **Sintoma**: A automação tentava buscar o contato na barra lateral, mas não encontrava o campo de pesquisa.
- **Causa Raiz**:
  - Em atualizações recentes, a Meta alterou o campo de pesquisa da barra lateral de um elemento `div[contenteditable="true"]` para uma tag **`<input type="text">`** padrão. Os seletores antigos procuravam apenas `div`.
- **Solução Aplicada**:
  - Ampliado o método `findSearchInput` para cobrir `#side input[type="text"]`, `#side input`, `[data-testid="chat-list-search"]`, botões de *"Nova conversa"* e seletores do editor Lexical.
  - Adicionada detecção direta na lista de conversas recentes (`#pane-side`): se o contato já estiver visível na lateral, a extensão clica nele diretamente sem precisar pesquisar.

---

### 6. Contatos Não Encontrados por Causa do 9º Dígito no Brasil

- **Sintoma**: Ao digitar o número com o 9º dígito (ex: `489991233224`), a busca dizia que o contato não foi encontrado.
- **Causa Raiz**:
  - Contas antigas do WhatsApp no Brasil muitas vezes foram registradas com 8 dígitos (`489912-3324`), enquanto celulares novos utilizam 9 dígitos (`4899912-3324`).
- **Solução Aplicada**:
  - Criada a função `getDestinationVariants(to)`: a extensão gera automaticamente as variantes possíveis (com 9 dígitos, sem 9 dígitos, com 55 e sem 55).
  - Executa a função `dispatchWithFallback`: testa as variações com criação automática de conversa (`createChat: true`), garantindo que o WhatsApp Web encontre a conta correta independentemente de como foi registrada na Meta.

---

### 7. Envio Manual Travado — Overlay do Copilot Injetado na Árvore React do WhatsApp

- **Sintoma**: Com a extensão ativa, a digitação/clique em **Enviar** no WhatsApp Web parava de funcionar (composer não respondia, foco era roubado, Enter não disparava). Ao desativar a extensão e recarregar a aba, o envio manual voltava imediatamente ao normal.
- **Causa Raiz**:
  - O `CopilotOverlayManager` injetava o botão com `footer.prepend(btn)` **dentro do `<footer>`**, que é parte do DOM gerenciado pelo React/Lexical do WhatsApp Web.
  - O `MutationObserver` observava `document.body` com `subtree: true` e ficava **permanentemente ativo** (default `enabled: true`), rodando `checkAndInjectButton` a cada mutação.
  - O React reconciliava a árvore, o Lexical re-renderizava o composer e o estado de foco/editor era dessincronizado — quebrando o envio manual.
- **Solução Aplicada** (arquivos: `copilot-overlay.ts`, `isolated.ts`):
  - Overlay movido para **Shadow DOM** (`attachShadow({ mode: 'closed' })`), com host `<div id="wa-bridge-copilot-host">` fixo posicionado em `document.body` — **fora** da árvore do React.
  - `MutationObserver` agora observa apenas `#main` e **desconecta após a primeira injeção** (`observer.disconnect()`).
  - Default de `enabled` virou `false` (só ativa via `chrome.storage` / popup).
  - `insertBtn` agora usa seletor correto `#main footer div[contenteditable="true"]` em vez de `div[contenteditable="true"]` genérico (que pegava também o editor de busca).
- **Regra Consolidada**: **NUNCA** injetar elementos dentro de `#main`, `footer`, ou qualquer nó que o React/Lexical do WhatsApp Web gerencie. Sempre usar Shadow DOM hospedado em `document.body`.

---

### 8. Content Scripts Duplicados por Re-Injeção do Background

- **Sintoma**: Após navegação/reload, handlers de eventos e `chrome.runtime.onMessage` disparavam duas vezes; mensagens podiam ser enviadas em duplicidade ou o `postMessage` entre mundos ficava concorrente.
- **Causa Raiz**:
  - `background/index.ts` chama `chrome.scripting.executeScript` para reinjetar `isolated.js` e `injected.js` quando o `PING` falha, mas os content scripts **não tinham guarda de unicidade**.
  - Cada re-execução registrava novos listeners (`window.addEventListener('message')`, `chrome.runtime.onMessage`, `WPP.on(...)`) sem remover os anteriores.
- **Solução Aplicada** (arquivos: `injected.ts`, `isolated.ts`, `copilot-overlay.ts`):
  - Flags globais de unicidade em cada mundo:
    - `window.__WA_BRIDGE_MAIN_LOADED__` (injected / MAIN)
    - `window.__WA_BRIDGE_ISOLATED_LOADED__` (isolated / ISOLATED)
    - `window.__WA_COPILOT_LOADED__` (módulo do Copilot)
  - Em `injected.ts`: `boot()` só executa se a flag ainda não estiver setada.
  - Em `isolated.ts`: `window.addEventListener` e `chrome.runtime.onMessage.addListener` só registram se `!alreadyLoaded`.
  - `CopilotOverlayManager` só instancia/init se `!alreadyLoaded`.
  - A flag do Copilot é definida **no topo do módulo** (imports avaliam antes do corpo do entrypoint), então o `isolated.ts` lê `__WA_COPILOT_LOADED__` para decidir se instancia.
  - `destroy()` reseta `window.__WA_COPILOT_LOADED__ = false` para permitir reativação limpa via popup.

---

### 9. Fallback DOM Agressivo Mascarando Erros do WPP

- **Sintoma**: Quando o envio via `WPP.chat.sendTextMessage` falhava por qualquer motivo (timeout, chat ainda não aberto, "módulos inicializando"), o `isolated.ts` caía **automaticamente** no `BrowserAutomator.sendViaDom`, que digita no composer e clica no botão Enviar de forma sintética.
- **Causa Raiz**:
  - O `try/catch` em `isolated.ts` tratava **qualquer erro** do `sendToMain('WPP_SEND_TEXT')` como "vamos tentar via DOM", sem distinguir a causa.
  - O `findSendButton()` tem fallback cego `footer button` que pega o **último botão** do footer — com o Copilot injetado lá, podia clicar no botão errado.
- **Impacto**: envio podia falhar silenciosamente, ir para conversa errada, ou acionar a trava anti-chat-errado desnecessariamente.
- **Solução Pendente** (itens 3–5 do plano, ainda não aplicados):
  - Só usar `sendViaDom` quando o erro for comprovadamente "chat não encontrado/não aberto".
  - Remover fallback `footer button` cego do `findSendButton`.
  - Corrigir `ensureWebpackReady()` (cancelar `setTimeout` órfão, aguardar `WPP.chat` real).
  - Adicionar teste E2E do fluxo `WPP_SEND_TEXT` em `extension/test/`.

---

### 10. "Contato não localizado na sua lista" — Import Vazio do wa-js (`import * as` → `{}`)

- **Sintoma**: envio cancelado para `554899123224` (Tentativa 3/3): `O contato "554899123224" não foi localizado na sua lista do WhatsApp Web (testado com e sem o 9º dígito). O envio foi CANCELADO para proteger suas outras conversas.` O contato existia normalmente no WhatsApp; as variantes 8/9 dígitos não influenciavam.
- **Causa Raiz**:
  - `injected.ts` usava `import * as WPP from '@wppconnect/wa-js'`, mas o pacote distribui um build webpack IIFE que define `self.WPP` e **não** preenche `module.exports` → o import resolvia `{}`.
  - Com `WPP.chat.sendTextMessage` sempre `undefined`, o fluxo `WPP_SEND_TEXT` nunca chegava a enviar → o `isolated.ts` caía no fallback DOM (`BrowserAutomator.selectContactInSidebar`), que só encontra contatos visíveis/indexados na sidebar → lançava o erro acima, mascarando a causa real.
  - Agravante: `@wppconnect/wa-js` `3.12.0` (out/2024) desatualizado para o WhatsApp Web 2.3xx.
  - Observação: este mesmo defeito é a causa raiz das entradas #1 e #9.
- **Solução Aplicada** (arquivos: `injected.ts`, `extension/package.json`):
  - `import '@wppconnect/wa-js'` (side effect — executa o boot) + `declare global { interface Window { WPP?: WppBridge } }`; todo acesso via `resolveWpp()`/`window.WPP`, sem cast inline (regra `ts-no-inline-cast-access`).
  - Upgrade `3.12.0` → `4.7.0`.
  - `getLoaderFlags()` cobre `WPP.loader` (4.x) e `WPP.webpack` (3.x); `ensureWebpackReady()` reescrito sobre essas flags (resolve via `onReady` quando disponível).
  - Guards `typeof fn === 'function'` / `Array.isArray()` nos ~12 pontos de acesso (`initWA`/eventos, `dispatchWithFallback`, `verifyLastSentStatus`, `GET_STATUS`, `OPEN_CHAT`, `SEND_TEXT`, `SIMULATE_TYPING`, `GET_CHATS`, `GET_MESSAGES`).
  - Bugfix: `WPP_GET_STATUS` reportava `isReady: true` e `isAuthenticated: true` hardcoded.
- **Verificação**: `npx tsc --noEmit` ✓; `npm run build` ✓; Regra 1 (IIFE sem `import`) ✓; no bundle, `self.WPP=` (offset 818583) **antes** da guarda `__WA_BRIDGE_MAIN_LOADED__` (818740) ✓.
- **Lição**: erros "de ambiente" (contato não encontrado) podem mascarar defeito de bootstrap do hook. Para bibliotecas que publicam globais via IIFE, `import * as` nunca funciona — ler via global tipado, sempre com guard de função, e diagnosticar o estado real (`getWppDiagnostics()`) antes de culpar o usuário/dados.

---

### 11. Mensagens Duplicadas na Exportação (Âncora Inclusiva da Paginação)

- **Sintoma**: ao exportar conversas (JSON/SQLite), parte das mensagens saía repetida — 1 cópia a cada ~100 mensagens por conversa (fronteira de páginas), com mais duplicatas quando a paginação não avançava.
- **Causa Raiz**:
  - `DatasetExporter.fetchAllData` pagina com `WPP.chat.getMessages(chatId, { count: 100, direction: 'before', id: lastMessageId })`.
  - No `@wppconnect/wa-js` 4.7.0 a mensagem âncora (o `id`/`before` passado) é **inclusa** no resultado: o `count--` (`if (!options.id && id) count--`) só ocorre quando a âncora NÃO é explícita → cada página repetia a última mensagem da anterior (250 reais → 252 brutas).
  - Agravante: com âncora vazia (última mensagem sem `id`), o provider recebia `before: undefined` e devolvia a última página de novo, repetindo-a até `maxPerChat` (500).
  - `generateJsonDataset` repassava `messages` cru → `metadata.totalMessages` e `faqTurns` também contavam duplicatas. O SQLite não era afetado (PK `id` + `INSERT OR REPLACE`).
- **Solução Aplicada** (arquivos: `extension/src/background/exporter.ts`, `extension/test/exporter.test.mjs`):
  - Dedup global em `fetchAllData`: `Set` de chaves via `buildMessageKey()` (id MsgKey serializado; fallback `chatId|timestamp|from|fromMe|body` quando id vazio).
  - Guarda de estagnação: quebra a paginação se a nova âncora vier vazia ou igual à anterior, em vez de rebuscar a mesma página.
  - `dedupeMessages()` aplicado em `generateJsonDataset` → `messages`, `metadata.totalMessages` e `faqTurns` sem repetições mesmo com entrada crua do chamador.
  - Testes 3 e 4 no `exporter.test.mjs` importando o `DatasetExporter` **real** (Node 24 importa `.ts` nativamente): âncora inclusiva (250 únicas em 3 chamadas) e provider estagnado (encerra em 2 chamadas).
- **Verificação**: `node extension/test/exporter.test.mjs` ✓; `npx tsc -p extension/tsconfig.json --noEmit` ✓; `npm --prefix extension run build` ✓ + checagem Regra 1 (IIFE sem `import`) ✓; `npm test` → exit 0 ✓.
- **Lição**: paginação sobre APIs de mensageria não tem offset estável garantido — deduplicar por id é barato e cobre âncora inclusiva, páginas repetidas e chats repetidos; sempre acrescente guarda de progresso (âncora nova) para não loopar até o limite de segurança.

---

### 12. Exportação Só Com o Histórico Recente (MsgStore Não Hidratado)

- **Sintoma**: ao exportar conversas (JSON/SQLite), vinham apenas as mensagens mais recentes — as que já estavam carregadas/roladas na aba — e o histórico de dias/anos anteriores ficava de fora, sem erro aparente.
- **Causa Raiz**:
  - `WPP.chat.getMessages(chatId, { count, direction: 'before' })` lê do **MsgStore em memória** da aba (`chat.msgs`), não do histórico completo.
  - O WhatsApp Web só carrega mensagens sob demanda: o resto vive no IndexedDB da página e só entra no store quando o usuário rola a conversa (ou o fluxo interno chama `ChatModel.loadEarlierMsgs()`).
  - O `getMessages` do `@wppconnect/wa-js` **não** dispara esse carregamento: sem hidratação, o loop de paginação recebia página vazia/parcial e encerrava com apenas o que já estava em memória.
- **Solução Aplicada** (arquivos: `extension/src/content/injected.ts`, `extension/src/content/isolated.ts`, `extension/src/background/exporter.ts`, `extension/src/background/index.ts`, `extension/test/exporter.test.mjs`):
  - Hidratação no handler `WPP_GET_MESSAGES`: enquanto a página vier vazia/parcial, chama `chat.loadEarlierMsgs()` (e `loadRecentMsgs()` quando o store está vazio — conversa nunca aberta) até completar o `count`, esgotar o histórico ou estourar o prazo (12 rodadas/8s por hidratação; 60s por chamada).
  - A resposta passa a incluir `exhausted` (derivado de `chat.msgs.msgLoadState.noEarlierMsgs`): o exporter distingue "conversa esgotada" de "hidratação falhou" e **tenta de novo** (até 3 retries com 1.5s) em vez de cortar em silêncio.
  - `batch.length < 100` deixou de encerrar a conversa — página parcial não é prova de fim de histórico.
  - Timeout do `sendToMain('WPP_GET_MESSAGES')`: 30s → 120s (a hidratação pode demorar).
  - Guarda de segurança de 100k páginas por conversa e progresso por lote (a barra não fica parada em chats gigantes).
- **Verificação**: `node extension/test/exporter.test.mjs` (5 testes; Teste 5 = 2 falhas de hidratação contornadas, 260/260) ✓; `npx tsc --noEmit -p extension/tsconfig.json` ✓; `npm run build:extension` + checagem Regra 1 (IIFE sem `import`) ✓; `npm test` → exit 0 ✓.
- **Lição**: "histórico no browser" ≠ "histórico em memória". Exportar tudo exige forçar a hidratação do store; como `loadEarlierMsgs` é uma API interna instável (wwebjs #3915 — não distingue fim de histórico de erro de rede; #201706 — `waitForChatLoading` em `undefined`), trate falha como "ainda pode haver histórico" com retry, nunca como fim.

---

### 13. `Código de erro: Out of Memory` na Exportação de Contas com Histórico Grande

- **Sintoma**: ao exportar uma conta com muito histórico, aparece `Código de erro: Out of Memory` e a aba do WhatsApp Web fica em branco/congelada; em outros casos o popup simplesmente falha ou o navegador descarta a extensão.
- **Causa Raiz** (acúmulo em 3 camadas):
  - **Service worker (`exporter.ts`)**: `fetchAllData` coletava as mensagens de TODAS as conversas num único array antes de gerar o arquivo — dezenas/histórico de anos = centenas de milhares de objetos retidos simultaneamente.
  - **Popup**: o dataset completo trafegava por `chrome.runtime.sendMessage` e era re-serializado inteiro (`JSON.stringify` / `atob` + `Uint8Array`) — picos de memória de 2 a 3x o tamanho final do arquivo.
  - **Aba do WhatsApp (`injected.ts`)**: a hidratação do item 12 carrega o histórico inteiro de cada chat no `MsgStore` (`chat.msgs`), e o WhatsApp **não descarrega** essas mensagens sozinho — exportar N conversas grandes mantém N históricos inteiros na memória do renderer até estourá-lo.
- **Solução Aplicada** (arquivos: `extension/src/background/exporter.ts`, `extension/src/background/index.ts`, `extension/src/popup/popup.ts`, `extension/src/content/injected.ts`, `extension/src/offscreen/offscreen.ts`, `extension/offscreen.html`, `extension/manifest.json`, `extension/vite.config.ts`, `extension/test/exporter.test.mjs`):
  - **Exportação fragmentada por chat**: o popup dispara `POPUP_EXPORT_START` e o loop roda no service worker (`runPerChatExport`); cada conversa vira um arquivo próprio (`whatsapp-<chat>-<timestamp>.json|.sqlite`) baixado imediatamente. Só uma conversa reside em memória por vez.
  - **Liberação do store por chat**: novo comando `WPP_RELEASE_CHAT` reseta `chat.msgs` + `msgLoadState` de cada conversa já exportada (agora `await`, com log de falha). Guardas: nunca no chat ativo/visível, nunca com carga em andamento — o WhatsApp reidrata do IndexedDB quando o chat for aberto de novo.
  - **Liberação incompleta = causa de OOM persistente**: o WhatsApp mantém as mensagens em DOIS lugares — `chat.msgs` (collection do chat) e o **`MsgStore` GLOBAL** (todas as `MsgModel` já hidratadas). A primeira versão limpava só `chat.msgs`; o `MsgStore` global continuava referenciando os modelos, então a memória nunca era devolvida e o OOM voltava. A liberação agora também varre o `MsgStore` global e remove as mensagens da conversa exportada (`messageBelongsToChat` compara `id.remote`).
  - **Rede de segurança contra chat gigante**: um único chat enorme (ex: grupo com 1M de mensagens) estoura o renderer DURANTE a hidratação, antes de podermos liberar. `DatasetExporter.MAX_MESSAGES_PER_CHAT` (250k) corta a paginação e exporta parcial com aviso, em vez de derrubar a aba.
  - **Conversão base64 em blocos** de 32KB (`uint8ToBase64`) no lugar do loop byte-a-byte com concatenação de string.
  - Falha numa conversa não aborta a exportação: registra e segue; o popup mostra o resumo das falhas na caixa de erro.
  - **Downloads via API `chrome.downloads`** (permissão `downloads`): com `a.click()` + blob URL, o Chrome disparava o prompt "Este site deseja baixar vários arquivos?" a partir do 2º arquivo; esse prompt rouba o foco do popup e o Chrome o **destrói ao perder foco**, abortando o loop (só a primeira conversa era exportada). A API de downloads não mostra prompt nem tira foco.
  - **Loop no service worker, não no popup**: mesmo com a API de downloads, manter o loop no popup era frágil (fechar a janela abortava a exportação). O loop passou a rodar no background (`POPUP_EXPORT_START` + eventos `EXPORT_PROGRESS`); o popup só dispara e mostra progresso, e readapta a UI ao reabrir (`POPUP_EXPORT_STATUS`).
  - **Prompt de permissão persistente = extensão desatualizada**: se o Chrome ainda pede confirmação para baixar ("Este site deseja baixar vários arquivos?" ou permissão de downloads), a extensão em execução é o build **antigo** (sem a permissão `downloads` no manifest ativo) — a nova permissão só vale após remover a extensão em `chrome://extensions` e carregar de novo (`extension/dist`). O popup agora verifica as permissões via `chrome.permissions.getAll()` antes de iniciar e mostra instrução clara quando a obrigatória (`downloads`) está ausente.
  - **Downloads pendurados re-estouravam a memória (data: URL)**: a versão anterior baixava via `data:` URL em base64 direto do service worker — cada arquivo era multiplicado por ~3x em strings no heap do SW e só liberado quando o download completava. Se os downloads ficavam pendurados (permissão/limite), as strings acumulavavam e o OOM voltava. Solução: **offscreen document** (`src/offscreen/offscreen.ts`, permissão `offscreen`) recebe os bytes, cria uma Blob URL (refcounted, gerenciada pelo Chrome), baixa e revoga ao final; o background aguarda a conclusão (backpressure) — no máximo 1 arquivo em voo por vez.
  - **Permissão `offscreen` ausente falhava TUDO em silêncio**: sem ela, `chrome.offscreen` é `undefined` e `hasDocument()` lança `TypeError` imediato em **todas** as conversas (sintoma: "0 arquivo(s), N falhas" sem nenhum download). O popup agora verifica `downloads` (obrigatória, bloqueia) e `offscreen` (preferencial, avisa); o background tem **fallback**: se o offscreen estiver indisponível, baixa via `data:` URL com backpressure (pior em memória, mas não falha tudo). Os motivos das falhas agora aparecem na barra de status, não só na caixa de erro.
  - **`chrome.downloads` undefined = permissão não concedida**: se a API `chrome.downloads` é `undefined`, `chrome.downloads.download` lança `Cannot read properties of undefined (reading 'download')` em todas as conversas — a permissão `downloads` **não foi concedida** à extensão em execução (manifest antigo; um simples reload NÃO concede permissões novas, é preciso remover e recarregar). Agora há **fail-fast**: `assertDownloadsAvailable()` aborta a exportação com UMA mensagem clara antes do loop, e o popup valida `typeof chrome.downloads?.download` diretamente (mais confiável que checar só a permissão).
  - **Falhas persistem no `chrome.storage.local`**: o resultado da última exportação (falhas incluídas) é salvo no storage — sobrevive ao fechamento do popup. O popup recupera ao reabrir, mostra os motivos na barra e oferece **"Copiar Erro"** (com fallback `textarea`+`execCommand`, pois `navigator.clipboard` falha em popups quando o foco muda) e **"Baixar Log"** (`.txt` com o diagnóstico completo, confiável quando o clipboard falha).
- **Verificação**: `node extension/test/exporter.test.mjs` (6 testes; Teste 6 = escopo, isolamento por chat e dataset unitário) ✓; `npx tsc --noEmit -p extension/tsconfig.json` ✓; `npm run build:extension` + checagem Regra 1 (IIFE sem `import`) ✓; `npm test` → exit 0 ✓.
- **Lição 1 (retenção)**: com histórico "ilimitado" vindo do IndexedDB, o gargalo nunca é o arquivo final — é o **pico de retenção**. Processe um chat por vez, baixe antes do próximo e devolva a memória ao WhatsApp ao terminar cada um.
- **Lição 2 (ciclo de vida de downloads no MV3)**: downloads em extensões Manifest V3 são uma armadilha em cascata, e cada tentativa de atalho trocou um problema por outro:
  1. `a.click()` + blob URL no popup → prompt "vários arquivos" → **rouba o foco → Chrome destrói o popup** → loop aborta no 1º chat.
  2. `chrome.downloads` + permissão `downloads` → sem prompt, mas o **popup ainda dirigia o loop** → fechar a janela abortava.
  3. Loop no service worker + `data:` URL → sem popup frágil, mas o SW **não tem `URL.createObjectURL`** → base64 multiplicava cada arquivo por ~3x em strings e só liberava no completion → downloads pendurados re-estouravam a memória.
  4. **Solução final**: offscreen document com Blob URL + backpressure (1 arquivo em voo). Padrão correta para downloads de arquivo grande em MV3.
- **Lição 3 (diagnóstico de permissões)**: quando uma extensão descompactada ganha permissão nova, o manifest em execução **não muda até remover e recarregar** — sintomas como "pede permissão para baixar" persistem mesmo com o código novo no disco. Verifique `chrome.permissions.contains()` em runtime para distinguir "código antigo rodando" de "código novo com problema".
### 14. Chrome Pedindo Permissão ou Janela "Salvar Como" a Cada Download na Exportação

- **Sintoma**: ao iniciar a exportação de várias conversas, o Chrome abre repetidamente a janela "Salvar como..." do sistema operacional a cada chat concluído ou bloqueia os downloads pedindo permissão de múltiplos arquivos, forçando o usuário a monitorar e aprovar manualmente.
- **Causas Raízes**:
  1. **Configuração "Perguntar onde salvar cada arquivo"**: em `chrome://settings/downloads`, se esta opção estiver ligada, o Chrome ignora `saveAs: false` da API `chrome.downloads` e força diálogo modal para cada arquivo baixado.
  2. **Bloqueio de downloads automáticos em lote**: o Chrome protege contra spam de downloads em `chrome://settings/content/automaticDownloads` se a origem não estiver autorizada a baixar múltiplos arquivos em sequência.
  3. **Conflito de nomes**: downloads sem `conflictAction: 'uniquify'` podem abrir prompt do SO se um arquivo de mesmo nome já existir no disco.
  4. **Build desatualizado no navegador**: se a extensão foi atualizada no disco mas apenas recarregada pelo botão de reload, a permissão `"downloads"` pode não ter sido concedida pelo Chrome (exige remover e recarregar a extensão descompactada).
- **Solução Aplicada**:
  - Adicionado `conflictAction: 'uniquify'` nas chamadas `chrome.downloads.download()` em `extension/src/background/index.ts` e `extension/src/offscreen/offscreen.ts`.
  - Atualizado popup (`popup.html` e `popup.ts`) com diagnóstico e guia claro apontando `chrome://settings/downloads` e `chrome://settings/content/automaticDownloads`.
- **Lição**: a flag `saveAs: false` da API `chrome.downloads` é subordinada à configuração do usuário no Chrome. Para exportações autônomas em lote sem monitoramento humano, o navegador deve estar com a confirmação de diretório desativada.

---

---

### 15. Exportação OPFS: Nenhum Arquivo Salvo (Downloads Silenciosamente Descartados)

- **Sintoma**: a exportação processa várias conversas ("já foram finalizados alguns chats"), o progresso avança, mas **nenhum arquivo aparece na pasta de Downloads** — sem erro no popup.
- **Causa Raiz** (tentativa de migrar JSON para gravação incremental via OPFS):
  1. **`chrome.offscreen.Reason.LOCAL_STORAGE`** foi adicionado junto com `BLOBS` no `createDocument`. A razão do documento offscreen define seu contexto de permissões; misturar motivos mudou o comportamento validado e nenhum erro foi propagado ao popup.
  2. **`offscreen.ts` foi reescrito** com um protocolo novo (`OPFS_START` / `OPFS_WRITE_CHUNK` / `OPFS_FINISH_AND_DOWNLOAD`). O `offscreen.ts` reescrito respondia com mensagens que o handler `OFFSCREEN_DOWNLOAD` do background não reconhecia, e os erros iam para `console.warn` do offscreen (invisível ao usuário). Com `savedCount = 0`, o fluxo chamava `OPFS_ABORT` e descartava o arquivo temporário silenciosamente.
  3. O fallback in-memory do OPFS (quando `createWritable` falha) acumula tudo em RAM no offscreen — contradiz a Regra 10 e reintroduziria o OOM que se queria resolver.
- **Solução Aplicada**:
  - **Reverter ao pipeline comprovado** (`git checkout <commit-bom> -- src/offscreen/offscreen.ts src/background/index.ts ...`): JSON e SQLite usam `downloadFile` → offscreen Blob URL + backpressure (Lição 2, item 4). Memória controlada: **uma conversa por vez** (Regra 10), não streaming dentro do arquivo.
  - O streaming por lotes (`streamChatMessages`) continua disponível no `DatasetExporter` para uso futuro, mas **não** é o caminho de download default.
- **Lição 4 (mudança de protocolo entre background ⇄ offscreen)**: o offscreen document é um componente crítico e silencioso — se o protocolo de mensagens mudar de um lado só, os downloads desaparecem **sem nenhum erro visível**. Antes de reescrever o `offscreen.ts`:
  - Os `type`s de mensagem trocados entre background e offscreen formam um **contrato**; mudar de um lado exige mudar do outro no mesmo commit, com teste.
  - Todo caminho de falha do offscreen deve propagar erro ao popup (a caixa de falhas), nunca só `console.warn`.
  - Se um experimento (OPFS, File System Access, etc.) não funcionar em 1 ciclo de debug, **reverter** para o pipeline comprovado e documentar — não acumular tentativas sobre tentativas.
- **Lição 5 (escolha da `reason` do offscreen)**: use apenas a razão estritamente necessária (`BLOBS` para Blob URLs). Adicionar razões "por precaução" altera o contexto do documento e invalida o comportamento previamente validado.

### 16. OOM Persistente: Hidratação que Consome Heap Sem Carregar Nada (+0 msgs → 4GB)

- **Sintoma**: mesmo após o fluxo fragmentado (item 13) e a trava de `loadEarlierMsgs` indisponível, a exportação estoura o heap do renderer de forma **determinística no mesmo chat N**; os chats restantes saem só com metadata (`"messages": []`) porque o store foi destruído no crash. O usuário relatava "sempre para em 524 chats".
- **Diagnóstico com telemetria** (`[WA-Bridge-Mem]` via `performance.memory` — única API viável: `measureUserAgentSpecificMemory` exige crossOriginIsolated/COOP-COEP que a aba do WA não tem; `chrome.processes` foi removida no MV3):
  - Heap estável ~230MB por dezenas de chats, depois **subida de 20–40MB por round de hidratação** em chats específicos (ex.: `170527515795556@lid`), sempre com `+0 msgs` contabilizadas, até 4GB/91% do limite → crash.
  - Causa: `loadEarlierMsgs` descomprime lotes do IndexedDB em background **sem incrementar o store contável** (`chat.msgs.length` não muda). O loop de retry (nosso, no exporter: `exhausted === false` → 3 tentativas; e o round interno de 12×8s) re-invoca a descompressão cara indefinidamente. Um round pode ficar preso em `isLoadingEarlierMsgs` para sempre.
  - "Sempre o mesmo N" não era conteúdo do chat: era a soma cumulativa de retenção (media blobs incluídos) + o chat gatilho que desestabiliza. O número muda conforme o estado da sessão.
- **Solução Aplicada** (`extension/src/content/injected.ts`):
  1. **Budget por chat** (`hydrationZeroGain`): 4 chamadas de hidratação sem nenhuma msg nova → `noEarlierMsgs = true` (o handler devolve `exhausted: true` e o exporter para de retritar) e desiste do histórico daquele chat.
  2. **Guarda de heap**: `usedJSHeapSize > 60% do jsHeapSizeLimit` → recusa toda hidratação nova (loga `Heap em N% do limite`).
  3. **Espera limitada**: load em andamento que não conclui em ~15 espera de 120ms (~1.8s) aborta a rodada, em vez de esperar a descompressão infinita.
  4. **Purga de mídia no release**: `MediaBlobCache.clear()` (best-effort) além de `MsgStore`/`chat.msgs` — blobs de mídia hidratada ficavam retidos chat a chat.
  5. **Telemetria permanente**: `heapSnapshot()` no início/fim da hidratação e no release.
- **Lição 6 (API interna sem contrato de custo)**: `loadEarlierMsgs` não dá nenhum sinal de progresso nem de falha — chamá-la de novo é grátis *aparentemente*, mas cada chamada pode custar dezenas de MB. **Toda retry de API interna do WA precisa de budget finito medido por efeito observável** (mensagens realmente carregadas), nunca por ausência de erro.
- **2ª rodada (budget não bastou)**: com o budget ativo o heap AINDA subiu — log novo mostrou saltos de **387MB→2198MB, 2.2GB→2.9GB, 2.9GB→3.5GB exatamente ENTRE o `release` de um chat e o início do próximo**. `loadEarlierMsgs` é assíncrono por fora: a descompressão do lote roda em task própria e só anexa as mensagens ao MsgStore quando termina. Limpar o store antes disso é inútil — o anexo tardio fica retido no store global (~1.8GB por chat gatilho). **Solução**: `waitForStoreQuiesce()` antes do release e após hidratação com ganho — espera loads pendentes terminarem e a contagem de msgs ficar estável (5 polls de 300ms) antes de liberar.
- **3ª rodada (stack trace revelou o culpado real)**: quiescência tampouco bastou. O log capturou o stack do salto 348MB→2277MB: **`WPP.chat.getMessages({direction:'before'})` não é read-only** — internamente o wa-js instancia e inicializa os MsgModels do lote inteiro (`$MsgImpl.initialize` → `addMsg` → `notifyMsgsAsync`, `H8VN9Xdm5l9.js:753`). Com `count=100`, UMA chamada de página num chat gatilho infla ~1.9GB, antes de qualquer hidratação/release. **Solução**: `pageSize` dinâmico no handler `WPP_GET_MESSAGES` — 25 msgs por página, caindo para 10 quando o heap passa de 30% do limite. Mais chamadas, cada uma barata; o dedupe por id do exporter cobre a paginação fina. Banner de versão (`[WA-Bridge] vX.Y.Z`) na 1ª linha do console para confirmar que a aba está rodando o build atual.
- **Lição 7 (medir antes de chutar causa)**: "sempre para no 524" parecia bug de conteúdo/mídia de um chat específico; a telemetria de heap mostrou acúmulo + chat gatilho. Uma função de 15 linhas com `performance.memory` nos marcos (início/fim de hidratação, release) separou as três hipóteses em uma execução. Instrumentar cedo, ajustar limiares com dados.
- **Verificação**: `npx tsc --noEmit` ✓; `npm run build` ✓; `node --test extension/test/exporter.test.mjs` ✓. Teste de campo pendente: exportação completa dos 524+ chats com os arquivos válidos e logs `Hidratação de X sem progresso em 4 tentativas` nos chats gatilho.
- **Nota (pós-validação)**: as correções validadas (budget por chat, guarda de heap, quiescência e `pageSize` dinâmico) **permanecem no código**, mas a telemetria temporária de diagnóstico foi **removida do runtime**: `[WA-Bridge-Mem]`, `logSample`/`traceAsync`/`traceSync`, o helper `__WA_MEM`, `countGlobalMsgs`, os probes de shape do IndexedDB e o banner de versão `[WA-Bridge] vX.Y.Z`. O código atual não emite mais essas linhas; o diagnóstico fica registrado neste item e em `docs/memory-leak-investigation.md` (reative a instrumentação de lá para reinvestigar).

### 17. `body: ""` em Todas as Mensagens Exportadas — Conteúdo Não Vive Mais no Row do IndexedDB

- **Sintoma**: arquivos JSON/SQLite gerados com todas as mensagens de `body: ""` (metadata correta: id, timestamp, fromMe, type). Acontecia tanto no fluxo stream (varredura IDB) quanto no handler `WPP_GET_MESSAGES` com caminho IDB primário.
- **Diagnóstico com probe de shape** (log `IDB row achatado (amostra)` no console da aba):
  ```
  body = (vazio)   msg = (vazio)   chatId = (vazio)
  msgRowOpaqueData = object keys=[_data, iv, _keyId, _scheme]
    ._data = {obj:}   .iv = Uint8Array(16)   ._keyId = 1   ._scheme = 1
  ```
- **Causa Raiz**: o WhatsApp Web atual **não grava mais o `body` em texto claro no row do IndexedDB**. O conteúdo vive em `msgRowOpaqueData`, blob **criptografado** (`_data` + `iv` + `_keyId` + `_scheme`) — parte da criptografia at-rest do cliente. As chaves só existem no módulo interno; o injected não tem caminho suportado para decifrar. O suposto "row tem o mesmo shape dos attrs" (comentário antigo no código) deixou de valer.
- **Implicações**:
  - Varredura IDB (`getMessagesFromRowId`) serve apenas a **metadados** (id, t, fromMe, type, from/to) — nunca a conteúdo.
  - Tipos `protocol`, `notification_template`, `call_log` são naturalmente sem corpo (receipts/notificações) — `body: ""` neles é correto, não bug.
  - A **única fonte de `body`** é o MsgStore em memória da aba (mensagens decifradas pela própria aba): `WPP.chat.getMessages` + hidratação (`loadEarlierMsgs`), com todos os cuidados de memória do item 16.
- **Solução Aplicada**:
  1. `background/index.ts`: `POPUP_EXPORT_START` voltou a chamar `runPerChatExport` (fetch por conversa via MsgStore + `WPP_RELEASE_CHAT` por chat + arquivo por conversa). `runStreamExport` mantido como referência histórica — gera arquivos com body vazio.
  2. `injected.ts`: caminho IDB removido do handler `WPP_GET_MESSAGES` (era primário e nunca teria body); caminho memória virou o único, com a evidência documentada em comentário.
  3. Probe de shape permanente no 1º row da sessão (`IDB row achatado (amostra)`) — se o WhatsApp voltar a gravar texto claro, o log mostra na hora.
- **Lição 8 (dado ausente ≠ mapeamento errado)**: antes de ajustar um mapeamento de campo, **provar onde o dado vive** com probe de shape (keys + preview recursivo). Assumir shape por documentação/expectativa custou um pipeline inteiro (stream IDB) construído sobre um campo que não existe mais. E: criptografia at-rest do host não é obstáculo contornável por engenharia — decifrar `msgRowOpaqueData` fora do módulo do WA é reversão frágil e zona cinzenta; a leitura correta é pela superfície que o host já decifra (MsgStore).

### 18. Export Perde 475 de 527 Chats Após Reload por Pressão de Memória

- **Sintoma**: exportação fluía (52 arquivos com body preenchido), disparava `Pressão de memória (25%)` → reload da aba → retomava → segundo reload → **todos os chats seguintes falhavam instantaneamente** (`runPerChatExport` registra falha por chat e segue): 52/527.
- **Causa Raiz** (log da aba pós-2º reload): `Module MsgStore was not found`, `Module ChatStore was not found`, `s.isAuthenticated is not a function` em massa. O background esperava **8s fixos** após `chrome.tabs.reload`; o `sendToWhatsAppTab` reconectava o bridge (PING ok) mas o **wa-js ainda não terminava o boot do webpack** — finders de módulo injetados cedo demais falham e `WPP.chat.getMessages` fica indisponível para toda a exportação.
- **Solução Aplicada** (`background/index.ts`, provider `getMessages`):
  1. **Readiness real pós-reload**: polling `WPP_GET_STATUS` a cada 3s até `isReady === true` (deadline 60s) no lugar do `setTimeout(8000)`; margem de 4s após ready para o store popular os chats recentes.
  2. **Guarda anti-loop**: 2+ reloads em 90s → pausa de 45s antes do próximo (reload em rajada indica heap não recuperado ou reinjeção falhando).
  3. Se não ficar pronta em 60s: loga e segue (exporter re-tenta a página; dedupe por MsgKey cobre).
- **Lição 9 (pronto ≠ conectado)**: content script respondendo PING significa que o **canal** existe, não que o **mundo** está pronto. `ensureScriptsInjected`/reconexão não substituem a espera do `WPP.webpack.onReady`. Toda retomada sobre reload precisa de polling de readiness do domínio (aqui: `WPP_GET_STATUS.isReady`), com deadline e degradação registrada.
- **Lição 10 (falha silenciosa em massa é o pior modo de falha)**: o desenho "um chat que falha não aborta a exportação" correto para resiliência transformou o bug de reinjeção em perda silenciosa de 90% do resultado. Quando o mesmo erro pode se repetir para N itens consecutivos, **abortar ou pausar após K falhas idênticas em sequência** — continuar custa mais caro (horas de exportação inútil) do que parar.

### 19. Exportação Extremamente Lenta (O(n²) de Hidratação + 4 Round-Trips por Página)

- **Sintoma**: com o fluxo per-chat funcionando (item 17), a exportação de 527 chats ficou impraticável de lenta.
- **Causas Raízes** (três multiplicadores combinados):
  1. **Página desalinhada**: handler devolvia 25 msgs/request, exporter pedia 100 → 4 round-trips IPC por página.
  2. **Hidratação por página**: página parcial re-invocava `hydrateEarlierMsgs` (até 3 rounds × 12 rodadas × esperas de 120ms) **a cada página** — o histórico cresce no store mas o custo por página não cai: **O(n²)** no total do chat.
  3. **Threshold de pressão 25%**: com o release por chat devolvendo memória, cada hidratação média cruzava 25% e disparava reload (~40s+ de readiness cada — item 18).
- **Solução Aplicada**:
  1. **pageSize alinhado** (`injected.ts`): 25→100 msgs/request (50 sob heap >50%).
  2. **Hidratação em massa por chat**: 1× `hydrateEarlierMsgs(30 rounds, 45s)` no 1º request do chat (sem âncora); páginas seguintes saem do store em memória, acabamento curto (2 rounds/8s) só se página parcial. O(n²) → **O(n)**.
  3. **Threshold 60%**: alinhada ao guarda interno do hydrate (também 60%) — hidratação para exatamente onde a pressão sinalizaria; sem corrida, sem reloads em rajada.
- **Lição 11 (alinhamento de granularidade)**: quando produtor e consumidor negociam tamanhos de lote independentes, desalinhamento multiplica round-trips. Alinhar constantes das duas pontas é otimização de 1 linha com ganho de 4×.
- **Lição 12 (trabalho caro uma vez, não a cada iteração)**: operação de setup caro (hidratar histórico) dentro do loop de consumo vira quadrático quando o loop avança pelo próprio output do setup. Carregar o máximo possível uma vez (budget/limits definidos) e consumir do cache no loop é o padrão correto para leitura de store com paginação.
- **Verificação**: `npm run build` ✓; `npx tsc --noEmit` ✓; `node --test extension/test/exporter.test.mjs` 8/8 ✓ (incl. retry de hidratação e dedupe de âncora).

### 20. `npm test` → `spawn node ENOENT` no Windows (harness do Bridge E2E)

- **Sintoma**: `node bridge/test/bridge-e2e.test.mjs` (parte do `npm test`) aborta imediatamente com `Error: spawn node ENOENT` (`errno -4058`), antes de qualquer asserção. No Linux/WSL o mesmo comando passa.
- **Causa Raiz**: o teste faz `spawn('node', ['dist/server.js', ...])` **sem `shell: true`**. No Windows o executável é `node.exe` e, a partir do shell/runner usado, o loader do Node não resolve o nome `node` no `PATH` — `spawn` sem shell não aplica a resolução de `PATHEXT`. Não é bug do bridge nem dos contratos; é do harness de teste.
- **Solução Aplicada (contorno, sem alterar o harness)**: suba o servidor manualmente e exercite os contratos (fluxo idêntico ao do teste):
  ```bash
  npm run build:bridge
  node bridge/dist/server.js --port 38099 --key test-secret-123 &   # ou serviço gerenciado
  curl http://127.0.0.1:38099/health                               # 200
  curl -X POST http://127.0.0.1:38099/api/messages/send \
    -H "X-API-Key: test-secret-123" -H "Content-Type: application/json" \
    -d '{"to":"5511999999999","message":"x"}'                      # 503 sem extensão; 400 se payload inválido
  ```
  Para o caminho completo (202 + passthrough de anexo + `/ws/events`), conecte um **mock da extensão** em `ws://127.0.0.1:38099/ws/extension?token=<key>` respondendo aos comandos com `{id, action, success, data}`.
- **Correção definitiva sugerida** (quando for tocar o harness): usar `process.execPath` em vez da string `'node'` no `spawn`, ou `spawn('node', [...], { shell: true })`. `process.execPath` é a opção portátil e preferível.
- **Lição 13 (testes cross-OS não podem assumir resolução de `PATH`)**: sempre que um teste gera um processo filho por nome de binário, use `process.execPath` (para Node) ou resolva o caminho absoluto. Validar a suíte em Windows **e** Linux evita "passa no CI, quebra no dev".

## 🩺 Checklist Rápido de Diagnóstico para o Desenvolvedor

Se algo não estiver funcionando:

1. **A aba do WhatsApp Web está aberta?**
   - Deve haver pelo menos uma aba ativa em `https://web.whatsapp.com/` com login efetuado via QR Code.
2. **A extensão foi recarregada após o build?**
   - Sempre que rodar `npm run build`, acesse `chrome://extensions/` e clique no ícone de recarregar (🔄) no card da extensão. Em seguida, dê **um F5 na aba do WhatsApp Web**.
3. **Consulte a caixa de erro do Popup**:
   - Abra o popup da extensão: se houver falha, a caixinha vermelha exibirá o erro exato acompanhado do botão **"📋 Copiar Erro"**.
3.1. **Problema de memória/OOM na aba?**
   - As guardas de heap continuam ativas (hidratação recusada acima de 60% do limite, `pageSize` reduzido acima de 30%), mas a telemetria `[WA-Bridge-Mem]` foi **removida do runtime** após a validação das correções (item 16). Para reinvestigar, reative a instrumentação descrita em `docs/memory-leak-investigation.md` ou leia `performance.memory` direto no console (F12). Heap subindo por round com `+0 msgs` = hidratação sem efeito (item 16).
4. **Verifique os testes automatizados**:
   - Execute `npm test` no terminal para garantir que os motores de exportação SQLite e a suíte E2E estão 100% íntegros.
