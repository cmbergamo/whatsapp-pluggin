# Instruções para Code Agents, Harnesses e LLMs

Este guia contém as **regras inegociáveis, convenções arquiteturais e armadilhas críticas** deste projeto. Qualquer agente autônomo ou desenvolvedor que for evoluir ou manter este repositório **DEVE** seguir estas diretrizes para evitar regressões e quebras no WhatsApp Web.

---

## ⚠️ As 10 Regras Inegociáveis do Projeto

### Regra 1: Content Scripts Devem Ser IIFE Puro (Sem Imports)
- **Problema**: O Chrome Manifest V3 **não suporta** instruções `import` ou `export` em arquivos declarados na seção `content_scripts` do `manifest.json`. Se o bundler emitir um `import { ... } from "chunks/..."`, o Chrome abortará a injeção com `Uncaught SyntaxError: Cannot use import statement outside a module`.
- **Diretriz**: `src/content/injected.ts` e `src/content/isolated.ts` **devem sempre** ser compilados como pacotes IIFE (`format: 'iife'`) auto-contidos pelo plugin de `esbuild` no `vite.config.ts`.
- **Verificação**: Antes de concluir qualquer alteração de build, execute:
  ```bash
  node -e "const f = fs.readFileSync('extension/dist/content/injected.js', 'utf8'); if (f.startsWith('import')) throw new Error('Build quebrado com import em content script!');"
  ```

### Regra 2: NUNCA Recarregar a Página do WhatsApp Web
- **Problema**: Chamar `chrome.tabs.update(tabId, { url: 'https://web.whatsapp.com/send?...' })` recarrega a aplicação inteira do WhatsApp Web, destruindo o estado do React, desconectando o usuário e violando a experiência de uso fluido do navegador.
- **Diretriz**: Todas as aberturas de conversas e envios devem ser realizadas **dentro do SPA do WhatsApp Web**, utilizando `WPP.chat.openChatBottom(target)` ou a barra de pesquisa lateral sem reload de página.

### Regra 3: Trava de Segurança Obrigatória (Anti-Envio em Chat Alheio)
- **Problema**: Se a busca de um contato falhar e o script tentar digitar no `composer` visível na tela, ele digitará na conversa que já estava aberta com outra pessoa, causando vazamento de dados gravíssimo!
- **Diretriz**: No `BrowserAutomator` ou no `isolated.ts`, **SEMPRE** confirme se o chat ativo na tela corresponde ao destinatário solicitado antes de digitar ou enviar:
  ```typescript
  if (!this.isChatOpen(to)) {
    throw new Error(`Contato "${to}" não foi aberto na tela. Envio bloqueado para segurança.`);
  }
  ```

### Regra 4: Tratamento Obrigatório de 8 e 9 Dígitos (Brasil)
- **Problema**: No Brasil, alguns números foram registrados na Meta com 8 dígitos (`551188889999`) e outros com 9 dígitos (`5511988889999`). Tentar apenas a versão digitada pode gerar erro de `Chat not found`.
- **Diretriz**: Utilize sempre a função `getDestinationVariants(to)` implementada no `injected.ts` e `generateNumberVariants` no `browser-automator.ts`, testando automaticamente ambas as variantes de 8 e 9 dígitos com criação automática de conversa (`createChat: true`).

### Regra 5: Flags de Prontidão são Boolean, NÃO Promise (e mudaram de nome na 4.x)
- **Problema**: No `@wppconnect/wa-js`, as flags `isReady`/`isInjected`/`isFullReady` são booleanas (`boolean`). Fazer `await flags.isReady` resolve imediatamente com `false` se o loader ainda estiver carregando, fazendo com que `WPP.chat` seja `undefined` e gerando o erro: `Cannot read properties of undefined (reading 'sendTextMessage')`. Alem disso, o nome mudou entre versões: wa-js **4.x** expõe `WPP.loader` (e re-exporta top-level), **3.x** expunha `WPP.webpack`.
- **Diretriz**: Utilize sempre `getLoaderFlags(wpp)` (compatível com ambas as versões) e a função `ensureWebpackReady()`, que aguarda o callback oficial `onReady(() => ...)` antes de executar comandos de chat. Nunca leia `WPP.webpack` diretamente.

### Regra 6: TypeScript Estrito Sem `any` e Sem `ReturnType`
- **Diretriz**: O projeto segue TypeScript estrito (`strict: true`).
  - Proibido o uso de `: any` ou `as any`. Utilize `unknown`, type guards (`in`, `typeof`) ou interfaces explícitas.
  - Proibido `ReturnType<typeof fn>`. Declare interfaces ou tipos nomeados concretos.
  - Utilize `Promise.withResolvers<T>()` para controle linear de promessas.
  - Não use guards redundantes em `clearTimeout` (ex: `clearTimeout(this.timer ?? undefined)`).

### Regra 7: NUNCA Injetar Elementos na Árvore React/Lexical do WhatsApp
- **Problema**: O WhatsApp Web usa React + editor Lexical. Qualquer nó inserido via `appendChild`/`prepend` dentro de `#main`, `footer`, ou nós gerenciados pelo React causa reconciliação que dessincroniza o composer, roubando foco e quebrando o envio manual (Enter / botão Enviar).
- **Diretriz**: Todo overlay/UI injetada pela extensão **deve usar Shadow DOM** hospedado em `document.body`, com `attachShadow({ mode: 'closed' })`. Nunca use `footer.prepend(...)`, `footer.appendChild(...)`, ou injete em qualquer elemento dentro de `#main`.
- **Exemplo correto** (já implementado no `CopilotOverlayManager`):
  ```ts
  const host = document.createElement('div');
  host.id = 'wa-bridge-copilot-host';
  host.setAttribute('style', 'position: fixed; ...');
  const shadow = host.attachShadow({ mode: 'closed' });
  shadow.appendChild(botao);
  document.body.appendChild(host);
  ```
- **Observer**: Se usar `MutationObserver`, restrinja a um seletor pequeno (ex: `#main`) e **desconecte após a primeira injeção**. Nunca observe `document.body` com `subtree: true` permanentemente.

### Regra 8: Guardas de Unicidade Obrigatórias em Todos os Content Scripts
- **Problema**: O `background/index.ts` usa `chrome.scripting.executeScript` para reinjetar `isolated.js` e `injected.js` quando o `PING` falha. Sem guarda, cada re-execução registra novos listeners (`window.addEventListener('message')`, `chrome.runtime.onMessage`, `WPP.on(...)`) sem remover os anteriores, causando handlers duplicados e envios em duplicidade.
- **Diretriz**: Todo content script deve checar e setar uma flag global antes de registrar qualquer listener ou instanciar qualquer singleton:
  ```ts
  // injected.ts (mundo MAIN)
  declare global { interface Window { __WA_BRIDGE_MAIN_LOADED__?: boolean } }
  if (window.__WA_BRIDGE_MAIN_LOADED__) { /* aborta */ } else { window.__WA_BRIDGE_MAIN_LOADED__ = true; boot(); }

  // isolated.ts (mundo ISOLATED)
  declare global { interface Window { __WA_BRIDGE_ISOLATED_LOADED__?: boolean } }
  const alreadyLoaded = Boolean(window.__WA_BRIDGE_ISOLATED_LOADED__);
  window.__WA_BRIDGE_ISOLATED_LOADED__ = true;
  if (!alreadyLoaded) { /* registra listeners e instancia Copilot */ }
  ```
- **Cuidado com imports**: Módulos importados avaliam **antes** do corpo do entrypoint. Se um módulo filho (ex: `copilot-overlay.ts`) setar sua própria flag no topo, o entrypoint pode lê-la para decidir se instancia. Nunca use `throw` no topo de um módulo importado — abortaria o bundle inteiro.

### Regra 9: Nunca `import * as` no wa-js — Acessar Sempre via `window.WPP`
- **Problema**: `@wppconnect/wa-js` publica o namespace em `self.WPP` (build webpack IIFE) e **não** preenche `module.exports`. Um `import * as WPP from '@wppconnect/wa-js'` resolve para `{}` silenciosamente: `WPP.chat.sendTextMessage` fica `undefined`, todo envio cai no fallback DOM (`selectContactInSidebar`) e o usuário vê o enganoso erro "contato não localizado" (ver TROUBLESHOOTING #10 — mesma causa raiz de #1 e #9).
- **Diretriz**: em `injected.ts` usar apenas `import '@wppconnect/wa-js'` (side effect — executa o boot do pacote) e acessar o namespace exclusivamente via `resolveWpp()` / `window.WPP` (tipado por `declare global { interface Window { WPP?: WppBridge } }`, sem cast inline). Toda função exposta deve ser checada com `typeof fn === 'function'` antes do uso; resultados dinâmicos, com `Array.isArray()`. As flags de prontidão mudaram entre versões: wa-js 4.x = `WPP.loader`, 3.x = `WPP.webpack` — usar `getLoaderFlags()` para compatibilidade.
- **Verificação**:
  ```bash
  # Fonte não regrediu para o padrão quebrado:
  grep -nE "import \* as WPP|await WPP\.|typeof WPP " extension/src/content/injected.ts && echo "REGREDIU" || echo "OK: acesso via resolveWpp()"
  # Bundle popula self.WPP antes do boot (Regra 1 + ordem de execução):
  node -e 'const f=require("fs").readFileSync("extension/dist/content/injected.js","utf8"); const a=f.search(/self\.WPP\s*=/), b=f.indexOf("__WA_BRIDGE_MAIN_LOADED__"); if(a<0||b<0||a>b) throw new Error("wa-js não populou self.WPP antes da guarda"); console.log("OK")'
  ```

### Regra 10: Exportação Sempre Fragmentada por Chat e Dirigida pelo Service Worker
- **Problema**: exportar o histórico inteiro acumulando todas as conversas em memória (um `collectedMessages` global + `JSON.stringify`/`base64` do dataset completo) estoura o heap em contas com histórico grande — sintoma clássico: `Código de erro: Out of Memory` e a aba do WhatsApp em branco. O WhatsApp Web **não descarrega** as mensagens hidratadas no `MsgStore` (`chat.msgs`): exportar N conversas grandes mantém N históricos inteiros no renderer até derrubá-lo. E o loop de exportação **não pode viver no popup**: popup de extensão é destruído ao perder foco (prompt de download, clique fora) e o loop morre no meio.
- **Diretriz**:
  - **Um chat por vez, um arquivo por conversa**: usar `DatasetExporter.listTargetChats()` + `fetchChatMessages()` (nunca `fetchAllData` no fluxo do popup — ele é só compatibilidade da bridge). Cada conversa vira `whatsapp-<chat>-<ts>.json|.sqlite`, baixada antes de processar a próxima.
  - **Loop no service worker**: `POPUP_EXPORT_START` dispara `runPerChatExport()` no background; progresso via eventos `EXPORT_PROGRESS`; estado consultável com `POPUP_EXPORT_STATUS`. Fechar o popup não aborta a exportação.
  - **Downloads via offscreen document** (permissões `downloads` + `offscreen`): `a.click()` com blob URL dispara o prompt "Este site deseja baixar vários arquivos?" que rouba o foco e destrói o popup; `data:` URL no SW multiplica o arquivo por ~3x em strings e acumula se o download fica pendurado. O service worker não tem `URL.createObjectURL` — enviar os bytes ao offscreen document (`src/offscreen/offscreen.ts`), que cria Blob URL, baixa via `chrome.downloads` e revoga ao final. O background aguarda a conclusão (backpressure: 1 arquivo em voo por vez).
  - **Liberar o store após cada chat**: chamar `WPP_RELEASE_CHAT` (await, com log) após exportar cada conversa; o handler pula o chat ativo/visível e cargas em andamento. **Limpar só `chat.msgs` não basta**: o WhatsApp mantém um `MsgStore` GLOBAL com todas as `MsgModel` hidratadas — sem removê-lo de lá, a memória nunca é devolvida e o OOM volta. Ver `TROUBLESHOOTING.md` itens 12 e 13.
- **Verificação**:
  ```bash
  # Fluxo do popup não regrediu para dataset único:
  grep -n "POPUP_TRIGGER_EXPORT\|fetchAllData" extension/src/popup/popup.ts && echo "REGREDIU" || echo "OK"
  # Loop no SW e permissão de downloads presente:
  grep -q '"downloads"' extension/manifest.json && grep -q "runPerChatExport" extension/src/background/index.ts && echo "OK" || echo "REGREDIU"
  ```

---

## 🛠️ Comandos de Verificação e Build

Ao realizar qualquer alteração, execute em sequência:

1. **Checagem de Tipagem**:
   ```bash
   npx tsc -p extension/tsconfig.json --noEmit
   npx tsc -p bridge/tsconfig.json --noEmit
   ```
2. **Build Completo**:
   ```bash
   npm run build
   ```
3. **Suíte de Testes Automatizados**:
   ```bash
   npm test
   ```

---

## 📁 Guia Rápido dos Arquivos Principais

| Arquivo | Função Crítica | Cuidado Especial |
|---|---|---|
| `extension/src/content/injected.ts` | Executa no mundo `MAIN`, hook com `@wppconnect/wa-js` | Acessar WPP só via `resolveWpp()` (Regra 9), nunca `import * as`. Aguardar `ensureWebpackReady()`. Empacotar como IIFE. |
| `extension/src/content/isolated.ts` | Executa no mundo `ISOLATED`, orquestrador IPC e DOM | Não vazar para o mundo `MAIN`. Controlar timeouts de resposta. |
| `extension/src/content/browser-automator.ts` | Manipulação DOM de cliques e digitação humana | Nunca digitar sem confirmar o destinatário com `isChatOpen`. |
| `extension/src/background/humanizer.ts` | Fila com prioridade e rate limiting anti-ban | Mensagens `priority: 'high'` devem ter envio imediato sem `sleep` duplicado. |
| `extension/src/background/exporter.ts` | Exportação de histórico para JSON e SQLite WASM | Manter o schema das tabelas e a View `v_faq_turnos`. |
| `extension/src/background/index.ts` | Service worker: orquestração, fila e loop de exportação (`runPerChatExport`) | Nunca acumular dataset global; um chat por vez com `WPP_RELEASE_CHAT` (Regra 10). |
| `extension/src/offscreen/offscreen.ts` | Offscreen document: downloads via Blob URL (Regra 10) | Não usar `data:` URL no SW; sempre revogar a Blob URL após o download e aguardar conclusão (backpressure). |
| `extension/src/popup/popup.ts` | Interface gráfica do usuário | Sempre expor botões de ação e diagnósticos com texto copiável. |
| `extension/vite.config.ts` | Bundler do projeto | Manter o plugin `buildContentScriptsPlugin` com `esbuild` em formato `iife`. |
