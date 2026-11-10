# Especificação Completa de APIs e Contratos de Dados

Este documento define todos os contratos de dados, protocolos IPC internos, formatos de payload de Webhook/Polling e schemas do banco SQLite do projeto.

> **Integração para programas externos**: para um guia focado em **enviar/receber mensagens** a partir de outros programas (LLMs, n8n, Python, Node.js), consulte **[INTEGRATION_API.md](./INTEGRATION_API.md)**. Este `API_SPECIFICATION.md` é a referência **interna/exaustiva**; o `INTEGRATION_API.md` é a **API de consumo**.

---

## 1. Protocolo de Comunicação IPC Interno (Chrome Extension)

A comunicação entre contextos (`MAIN` $\leftrightarrow$ `ISOLATED` $\leftrightarrow$ `Background` $\leftrightarrow$ `Popup`) utiliza a estrutura padronizada `MessageProtocol<T>`:

```typescript
export interface MessageProtocol<T = unknown> {
  source: 'WA_BRIDGE_MAIN' | 'WA_BRIDGE_ISOLATED' | 'WA_BRIDGE_BG';
  type: string;
  correlationId?: string;
  payload: T;
  error?: string;
}
```

### Catálogo de Tipos de Mensagens

| Tipo | Origem | Destino | Descrição | Payload de Exemplo |
|---|---|---|---|---|
| `WPP_GET_STATUS` | Background / Popup | Content Scripts | Consulta estado de prontidão e login | `{}` |
| `WPP_OPEN_CHAT` | Isolated | Injected (MAIN) | Abre/cria a conversa na tela sem reload | `{"to": "5511999998888"}` |
| `WPP_GET_MESSAGES` | Background | Injected (MAIN) | Página de mensagens (paginação da exportação); hidrata histórico antigo do IndexedDB antes de responder | Req: `{"chatId": "5511...@c.us", "count": 100, "before": "<id âncora>"}` · Res: `{"chatId", "messages": InboundMessageEvent[], "exhausted": boolean}` (`exhausted=true` = WhatsApp confirmou fim do histórico; `false` = ainda há, mas a hidratação falhou → o exporter tenta de novo). Timeout dedicado: 120s |
| `WPP_SEND_TEXT` | Background | Isolated | Envia mensagem de texto | `{"to": "5511...", "content": "Olá", "simulateTyping": true}` |
| `WPP_SEND_MEDIA` | Background | Isolated (→ MAIN) | Envia **anexo** (imagem/vídeo/áudio/documento/sticker) via `WPP.chat.sendFileMessage` | `{"to": "5511...", "content": "<data: URL \| URL http(s) \| base64 puro>", "mimetype": "application/pdf", "filename": "contrato.pdf", "caption": "Segue o contrato", "type": "document", "isPtt": false}` · Res: `{"success": true, "messageId", "target"}`. Timeout dedicado: 120s |
| `WPP_NEW_MESSAGE` | Injected (MAIN) | Background | Notificação de nova mensagem recebida | `InboundMessageEvent` (ver abaixo) |
| `POPUP_DIRECT_SEND` | Popup | Background | Disparo manual imediato | `{"to": "55...", "message": "Texto", "priority": "high"}` |
| `POPUP_RETRY_QUEUE` | Popup | Background | Força reprocessamento da fila | `{}` |
| `POPUP_CLEAR_QUEUE` | Popup | Background | Esvazia a fila pendente e zera erros | `{}` |
| `POPUP_EXPORT_START` | Popup | Background | Inicia a exportação fragmentada no service worker (uma conversa por vez, um arquivo por conversa); o loop roda em segundo plano e sobrevive ao fechamento do popup | Req: `{"format": "sqlite" \| "json", "scope": "contacts", "sanitizePii": true, "includeQuotedFaq": true}` · Res: `{success, data: {totalChats}}` |
| `POPUP_EXPORT_STATUS` | Popup | Background | Estado atual da exportação em andamento (para o popup readaptar a UI ao reabrir no meio) | Res: `{success, data: {running, format, totalChats, processedChats, exportedFiles, failures, currentChatName, percent}}` |
| `EXPORT_PROGRESS` | Background | Popup | Evento de progresso emitido durante o loop de exportação | `{"running", "processedChats", "exportedFiles", "failures": string[], "currentChatName", "percent", "done"}` |
| `WPP_RELEASE_CHAT` | Background | Injected (MAIN) | Libera as mensagens hidratadas de uma conversa já exportada do MsgStore (evita Out of Memory na aba com histórico grande; pula o chat ativo) | Req: `{"chatId": "5511...@c.us"}` · Res: `{"chatId", "released": boolean, "reason"}` (best-effort, nunca falha a exportação) |

---

## 2. Webhook de Saída (Push Direto da Extensão)

Quando uma nova mensagem chega no WhatsApp Web e a **Integração Externa estiver LIGADA**, a extensão realiza um `POST` HTTP para a URL configurada no campo **Webhook de Saída**.

### Cabeçalhos HTTP Enviados
```http
POST /seu-endpoint-webhook HTTP/1.1
Host: seu-servidor.com
Content-Type: application/json
X-Source: WhatsApp-Web-Extension
X-API-Key: sua-chave-configurada (se preenchida no popup)
```

### Payload do Evento (`message.received`)
```json
{
  "event": "message.received",
  "timestamp": 1710000000000,
  "data": {
    "id": "false_5511999998888@c.us_3EB0...",
    "chatId": "5511999998888@c.us",
    "from": "5511999998888@c.us",
    "to": "5511900000000@c.us",
    "body": "Qual é o prazo de entrega para São Paulo?",
    "type": "chat",
    "timestamp": 1710000000,
    "datetime": "2025-01-01T12:00:00.000Z",
    "fromMe": false,
    "isGroup": false,
    "senderName": "Carlos Silva",
    "hasMedia": false,
    "quotedMsgId": "3EB0123...",
    "quotedMsgBody": "Mensagem citada anteriormente (se houver)"
  }
}
```

---

## 3. Polling de Entrada (Pull para Envio Automático)

Quando configurada uma URL no campo **Polling de Entrada** (ex: `http://localhost:5000/api/fila`), a extensão consulta esse endpoint a cada $N$ segundos (configurável, padrão: 5s).

### Requisição Feita pela Extensão
```http
GET /api/fila HTTP/1.1
Host: seu-servidor-local:5000
Accept: application/json
X-API-Key: sua-chave-configurada (se preenchida no popup)
```

### Resposta Esperada da Sua Aplicação
O seu backend (Python Flask/FastAPI, n8n, Node.js) deve responder com HTTP 200 e um JSON contendo uma lista de mensagens a despachar:

```json
{
  "messages": [
    {
      "to": "5511999998888",
      "message": "Olá Carlos! Seu pedido #1042 já saiu para entrega.",
      "priority": "normal",
      "simulateTyping": true
    },
    {
      "to": "5511999998888",
      "attachment": {
        "url": "https://meusite.com/nota-fiscal-1042.pdf",
        "mimetype": "application/pdf",
        "filename": "nota-fiscal-1042.pdf",
        "caption": "Segue a nota fiscal do pedido #1042.",
        "type": "document"
      }
    }
  ]
}
```
*(Também é aceito responder diretamente com um array JSON: `[{"to": "...", "message": "..."}]`).*

**Envio de anexos** — no lugar de (ou junto com) `message`, envie um objeto `attachment`:

| Campo | Obrigatório | Descrição |
|---|---|---|
| `url` | um dos dois | URL http(s) que a aba do WhatsApp Web consiga baixar. |
| `base64` | um dos dois | Conteúdo binário em base64 (com ou sem prefixo `data:`). Sem prefixo, `mimetype` monta o `data:` URL. |
| `mimetype` | recomendado | MIME type (ex.: `application/pdf`, `image/png`). |
| `filename` | opcional | Nome exibido no WhatsApp (ex.: `contrato.pdf`). |
| `caption` | opcional | Legenda da mídia. |
| `type` | opcional | `auto-detect` (padrão), `image`, `video`, `audio`, `document` ou `sticker`. |
| `isPtt` | opcional | Somente áudio: envia como mensagem de voz. |

O envio segue a mesma fila anti-ban e o mesmo fallback de 8/9 dígitos do texto.

---

## 4. Banco de Dados SQLite WASM & Schema

O arquivo `.sqlite` gerado pelo exportador da extensão é um banco SQLite 3 padrão criado em memória via WebAssembly (`sql.js`).

> **Nota (exportação fragmentada)**: a exportação via popup gera **um arquivo por conversa** (`whatsapp-<chat>-<timestamp>.sqlite|.json`), um por vez, dirigida pelo service worker (sobrevive ao fechamento do popup) e baixado por um **offscreen document** com Blob URLs (backpressure: 1 download em voo por vez) — para nunca acumular o histórico inteiro em memória (causa raiz de "Código de erro: Out of Memory"). O endpoint da bridge `POST /api/export` ainda entrega um banco único agregado.

### Schema das Tabelas

```sql
CREATE TABLE chats (
  id TEXT PRIMARY KEY,
  name TEXT,
  is_group INTEGER,
  last_activity INTEGER
);

CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  chat_id TEXT,
  sender TEXT,
  from_me INTEGER,
  body TEXT,
  type TEXT,
  timestamp INTEGER,
  datetime TEXT,
  quoted_msg_id TEXT,
  quoted_msg_body TEXT,
  FOREIGN KEY(chat_id) REFERENCES chats(id)
);

CREATE INDEX idx_messages_chat_id ON messages(chat_id);
CREATE INDEX idx_messages_timestamp ON messages(timestamp);
CREATE INDEX idx_messages_quoted ON messages(quoted_msg_id);
```

### View de Auto-Geração de FAQ para RAG / LLMs (`v_faq_turnos`)

Esta view correlaciona automaticamente perguntas de clientes com respostas de atendentes baseadas em mensagens citadas (`quoted_msg_id`), pronta para ingestão em bases vetoriais:

```sql
CREATE VIEW v_faq_turnos AS
SELECT
  m_user.body AS pergunta_cliente,
  m_bot.body AS resposta_atendente,
  m_user.chat_id,
  m_bot.datetime
FROM messages m_user
JOIN messages m_bot ON m_bot.quoted_msg_id = m_user.id
WHERE m_user.from_me = 0 AND m_bot.from_me = 1;
```

---

## 5. Endpoints REST do Bridge Standalone (`bridge/`)

Disponível quando o servidor opcional Node.js for executado (`npm run bridge:start` na porta `38080`):

| Método | Endpoint | Autenticação | Descrição |
|---|---|---|---|
| `GET` | `/health` | Pública | Retorna estado do bridge e da extensão |
| `POST` | `/api/messages/send` | `X-API-Key` | Enfileira mensagem de **texto ou anexo** para envio (envie `message` e/ou `attachment` com `url`/`base64`) |
| `GET` | `/api/chats` | `X-API-Key` | Retorna lista de conversas ativas |
| `GET` | `/api/chats/:chatId/messages` | `X-API-Key` | Retorna mensagens do chat com paginação |
| `GET` | `/api/queue/status` | `X-API-Key` | Métricas em tempo real da fila anti-ban |
| `POST` | `/api/export` | `X-API-Key` | Dispara extração e entrega arquivo `.sqlite` ou JSON |
| `WS` | `/ws/events` | `token` na query | Streaming WebSocket em tempo real de mensagens |
| `WS` | `/ws/extension` | `token` na query | Canal bidirecional persistente com a extensão |
