# Arquitetura do Sistema: WhatsApp Web Autonomous Extension

Este documento detalha a topologia técnica, fluxos de dados, isolamento de contextos de execução e responsabilidades de cada componente para desenvolvedores, harnesses e agentes de código (LLMs).

---

## 🏛️ Topologia Geral

O projeto é estruturado em um monorepo gerenciado por npm workspaces:
- `extension/`: Extensão Google Chrome / Chromium Manifest V3 autônoma.
- `bridge/`: Servidor standalone Node.js (Fastify + WebSockets) para cenários onde um daemon local em terminal é desejado.

```text
┌─────────────────────────────────────────────────────────────────────────────────────────┐
│                                NAVEGADOR (CHROME / CHROMIUM)                            │
│                                                                                         │
│  ┌─────────────────────────┐           ┌──────────────────────────────────────────────┐ │
│  │     MUNDO "MAIN"        │  postMsg  │               MUNDO "ISOLATED"               │ │
│  │ (content/injected.ts)   │ ◄───────► │            (content/isolated.ts)             │ │
│  │  - Hook no Webpack WA   │           │  - Acesso direto ao DOM da página            │ │
│  │  - @wppconnect/wa-js    │           │  - BrowserAutomator (digitação e clique)     │ │
│  │  - Eventos de chat      │           │  - Copilot Overlay (Shadow DOM isolado)      │ │
│  └─────────────────────────┘           └──────────────────────┬───────────────────────┘ │
│                                                               │                         │
│                                                   chrome.tabs │ chrome.runtime          │
│                                                   .sendMessage│ .sendMessage            │
│                                                               ▼                         │
│                                        ┌──────────────────────────────────────────────┐ │
│                                        │          BACKGROUND SERVICE WORKER           │ │
│                                        │          (src/background/index.ts)           │ │
│                                        │  - HumanizerEngine (Rate Limit e Fila)       │ │
│                                        │  - IntegrationEngine (Push / Pull)           │ │
│                                        │  - DatasetExporter (SQLite WASM e PII)       │ │
│                                        │  - BridgeClient (WebSocket persistente)      │ │
│                                        └──────────────────────┬───────────────────────┘ │
│                                                               │ chrome.runtime          │
│                                                               ▼                         │
│                                        ┌──────────────────────────────────────────────┐ │
│                                        │               POPUP INTERFACE                │ │
│                                        │          (popup.html / popup.ts)             │ │
│                                        │  - Master Switch (Liga/Desliga)              │ │
│                                        │  - Semáforo Anti-Ban & Diagnóstico de Erros  │ │
│                                        │  - Disparo Manual Imediato                   │ │
│                                        │  - Exportador SQLite / JSON                  │ │
│                                        └──────────────────────────────────────────────┘ │
└───────────────────────────────────────────────────────────────┬─────────────────────────┘
                                                                │ Webhooks HTTP (Push/Pull)
                                                                ▼
                                                 ┌───────────────────────────────┐
                                                 │   SISTEMAS EXTERNOS           │
                                                 │   (n8n, Python, CRMs, APIs)   │
                                                 └───────────────────────────────┘
```

---

## 🌐 Os Três Contextos de Execução no Chrome MV3

### 1. Mundo MAIN (`extension/src/content/injected.ts`)
- **Ambiente**: Executa no mesmo escopo JavaScript da página `https://web.whatsapp.com/*`, compartilhando `window`, Webpack (`webpackChunkwhatsapp_web_client`) e objetos nativos.
- **Função**:
  - Inicializa `@wppconnect/wa-js` com escuta via `WPP.webpack.onReady(...)`.
  - Captura eventos globais (`chat.new_message`, `conn.authenticated`, `conn.logout`).
  - Executa operações de criação de conversa (`WPP.chat.find`, `openChatBottom`) e envio direto (`sendTextMessage`).
  - **Hidrata histórico antigo na exportação** (`WPP_GET_MESSAGES`): o WhatsApp Web só mantém em memória (`MsgStore` / `chat.msgs`) as mensagens já carregadas na aba; o resto vive no IndexedDB. Enquanto a página vier vazia/parcial, chama `ChatModel.loadEarlierMsgs()` (e `loadRecentMsgs()` quando o store está vazio) até completar o `count`, esgotar (`chat.msgs.msgLoadState.noEarlierMsgs`) ou estourar o prazo, respondendo também o campo `exhausted`. Ver `TROUBLESHOOTING.md` item 12.
  - **Libera mensagens após a exportação** (`WPP_RELEASE_CHAT`): reseta `chat.msgs` + `msgLoadState` de uma conversa já exportada (pulando o chat ativo e cargas em andamento) para o renderer não reter históricos inteiros. Ver `TROUBLESHOOTING.md` item 13.
- **Comunicação**: Ouve e despacha eventos exclusivamente via `window.postMessage` com o payload tipado `MessageProtocol`.
- **Formato de Build**: **IIFE 100% autocontido** compilado via `esbuild`. **Nunca deve conter instruções `import` ou `export`** no arquivo final.

### 2. Mundo ISOLATED (`extension/src/content/isolated.ts`)
- **Ambiente**: Executa no contexto isolado padrão de extensões do Chrome na página do WhatsApp Web.
- **Função**:
  - Tem acesso direto ao DOM do WhatsApp Web (árvore de elementos HTML).
  - Executa o `BrowserAutomator` para simular digitação e cliques reais humanos.
  - Injeta o `CopilotOverlayManager` (botão ✨ Copilot junto à caixa de mensagem).
  - Atua como ponte segura de IPC entre o mundo `MAIN` e o `Background Service Worker`.
- **Comunicação**:
  - Com o mundo `MAIN`: `window.postMessage` correlacionado por IDs (`req_${timestamp}_${rand}`).
  - Com o background: `chrome.runtime.sendMessage` e `chrome.runtime.onMessage.addListener`.
- **Formato de Build**: **IIFE 100% autocontido** compilado via `esbuild`.

### 3. Background Service Worker (`extension/src/background/index.ts`)
- **Ambiente**: Service Worker Manifest V3 em módulo ES (`"type": "module"`).
- **Função**:
  - Orquestrador de mensageria e ciclo de vida.
  - Mantém a instância do `HumanizerEngine`: gerencia fila com prioridade (`normal` vs `high`), rate limit sliding window e dead-letter queue.
  - Mantém o `IntegrationEngine`: executa Webhooks HTTP de saída (Push) e polling de fila externa (Pull) quando o Master Switch estiver ligado.
  - Executa o `DatasetExporter`: extração paginada de conversas, sanitização de PII e compilação do banco SQLite via WebAssembly (`sql.js`). A exportação é **fragmentada por chat e dirigida pelo service worker** (`POPUP_EXPORT_START` + eventos `EXPORT_PROGRESS`): uma conversa é exportada por vez e baixada via um **offscreen document** (`src/offscreen/offscreen.ts`, permissões `downloads` + `offscreen`) que cria Blob URLs — o SW não tem `URL.createObjectURL` e `data:` URLs estouram a memória. O loop sobrevive ao fechamento do popup; após cada conversa o background dispara `WPP_RELEASE_CHAT` para liberar as mensagens hidratadas do `MsgStore` na aba (evita `Out of Memory` com histórico grande).
  - Keep-Alive: alarme `chrome.alarms` a cada 15 segundos para evitar suspensão prematura do worker.

---

## 📦 Árvore de Arquivos e Responsabilidades

```text
extension/
├── manifest.json              # Manifesto MV3 (permissões: storage, alarms, notifications, tabs, scripting)
├── vite.config.ts             # Configuração do Vite + plugin esbuild para IIFE de content scripts
├── popup.html                 # Interface gráfica moderna com Tailwind/CSS dark
├── vendor/
│   └── sql-wasm.wasm          # Binário WebAssembly do SQLite para geração em memória
├── icons/                     # Ícones PNG de 16, 48 e 128px
└── src/
    ├── types/
    │   └── index.ts           # Contratos, interfaces TypeScript e protocolos de mensagens
    ├── background/
    │   ├── index.ts           # Entrada do service worker e roteamento central de IPC
    │   ├── humanizer.ts       # Motor anti-ban, PriorityQueue, jitter e rate limiting
    │   ├── integration-engine.ts # Master Switch, Webhook de saída e Polling de entrada
    │   ├── exporter.ts        # Sanitizador PII (LGPD), gerador JSON e SQLite com v_faq_turnos
    │   └── bridge-client.ts   # Conector WebSocket opcional com bridge local
    ├── content/
    │   ├── injected.ts        # Script no mundo MAIN integrado ao @wppconnect/wa-js
    │   ├── isolated.ts        # Script no mundo ISOLATED, ponte IPC e orquestração DOM
    │   ├── browser-automator.ts # Manipulação DOM (digitação humana, foco, cliques e pesquisa)
    │   └── copilot-overlay.ts # Botão e modal flutuante in-chat de sugestões RAG
    └── popup/
        ├── popup.ts           # Lógica do painel de controle, semáforo, botões e listeners
        └── popup.css          # Estilização com Tailwind CSS
```

---

## 🔄 Fluxo de Envio de Mensagem (Pontapé a Ponta)

1. **Origem do Envio**:
   - Via Popup (botão manual) $\rightarrow$ despachado com `priority: 'high'`.
   - Via Polling de Integração $\rightarrow$ despachado com `priority: 'normal'`.
   - Via Bridge Local WebSocket $\rightarrow$ despachado conforme solicitação do cliente.
2. **Entrada na Fila (`humanizer.enqueue`)**:
   - Mensagens com prioridade `high` entram no início da fila e ignoram pausas inter-mensagens artificiais.
   - Mensagens `normal` respeitam os intervalos calculados com jitter gaussiano.
3. **Despacho para a Aba (`sendToWhatsAppTab`)**:
   - Background localiza a aba aberta `web.whatsapp.com` (sem jamais recarregar a página).
   - Envia `WPP_SEND_TEXT` para o content script `isolated.ts`.
4. **Resolução de Destinatário e Abertura no WhatsApp Web**:
   - `injected.ts` recebe o pedido e executa `dispatchWithFallback`:
     - Gera variações inteligentes de 8 e 9 dígitos (para números brasileiros).
     - Aguarda `WPP.webpack.onReady`.
     - Invoca `WPP.chat.find(target)` e `WPP.chat.openChatBottom(target)`: abre a conversa na tela instantaneamente sem reload.
     - Invoca `WPP.chat.sendTextMessage(target, message, { createChat: true })`: envia a mensagem oficialmente.
5. **Confirmação e Feedback**:
   - O `messageId` é retornado pela cadeia de promessas.
   - O contador de mensagens enviadas na última hora é incrementado.
   - O popup atualiza o semáforo Anti-Ban e o texto de status em tempo real.
