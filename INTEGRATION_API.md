# Integration API — Enviar Mensagens no WhatsApp via Extensão

> **Público-alvo**: LLMs, agentes de código e programas externos (n8n, Python, Node.js, CRMs) que precisam **enviar/receber mensagens no WhatsApp Web** usando este plugin.
> **Escopo**: contratos de entrada/saída dos canais de integração **consumidos por programas externos**. Para IPC interno e schema SQLite consulte `API_SPECIFICATION.md`.
> **Pré-requisito humano**: no popup da extensão, o interruptor **"Integração com Outros Programas"** deve estar **LIGADO** e o usuário **logado** no `https://web.whatsapp.com`. Sem isso, nenhum canal externo responde.

---

## 0. Resumo executivo (ler primeiro)

O plugin expõe **4 canais** para programas externos. Todos compartilham o **mesmo objeto de mensagem** (Seção 2.1).

| Canal | Direção | Quem hospeda o servidor | Requer Node.js extra? | Melhor para |
|---|---|---|---|---|
| **A. Polling Pull** | você → extensão | **você** (HTTP GET) | Não (extensão faz o GET) | Envio assíncrono simples, n8n, scripts locais |
| **B. Bridge REST** | você → bridge → extensão | bridge Node (opcional) | Sim (`bridge/`) | API REST completa (enviar, ler, exportar, métricas) |
| **C. Bridge WebSocket `/ws/events`** | bridge → você | bridge Node (opcional) | Sim | Receber mensagens/status em tempo real via WS |
| **D. Webhook Push** | extensão → você | **você** (recebe POST) | Não | Notificar seu sistema de mensagens recebidas |
| **E. WebSocket externo** *(avançado)* | extensão → você | **você** (WS server) | Não (extensão conecta) | Controle bidirecional por WS sem o bridge |

**Regra de ouro do envio**: enviar é **assíncrono e enfileirado**. Aceitar a mensagem (HTTP 202) ≠ entregue. A fila anti-ban impõe atrasos humanos e pode adiar/bloquear temporariamente (Seção 7).

---

## 1. Início rápido (Bridge REST)

```bash
# 1) Compilar e subir o bridge (opcional; só se usar o canal B/C)
npm run build:bridge
API_KEY="minha-chave" npm run bridge:start          # porta padrão 38080

# 2) Checar saúde (público, sem chave)
curl http://127.0.0.1:38080/health
# → {"status":"ok","extensionConnected":true,"whatsappAuthenticated":true,"uptime":12}

# 3) Enviar texto
curl -X POST http://127.0.0.1:38080/api/messages/send \
  -H "Content-Type: application/json" \
  -H "X-API-Key: minha-chave" \
  -d '{"to":"5511999998888","message":"Olá! Seu pedido saiu para entrega."}'
# → 202 {"status":"queued","queueId":"msg_...","messageId":"...","estimatedDelayMs":2500}
```

---

## 2. Contratos canônicos (compartilhados por todos os canais)

### 2.1 `SendMessageRequest` — objeto usado para **enviar**

```jsonc
{
  "to": "5511999998888",          // OBRIGATÓRIO. Número em formato internacional (só dígitos, com DDI/DDD).
                                  //   Também aceita chatId completo: "5511999998888@c.us" ou grupo "…@g.us".
                                  //   Números BR são testados automaticamente nas variantes de 8 e 9 dígitos.
  "message": "Texto da mensagem", // Texto. Obrigatório se não houver "attachment".
  "attachment": { /* ver 2.2 */ },// Anexo. Obrigatório se não houver "message". Pode coexistir com "message"
                                  //   (nesse caso "message" é enviado junto/caption quando faz sentido).
  "priority": "normal",           // "normal" (padrão) | "high". "high" fura a fila e ignora pausas inter-mensagens.
  "simulateTyping": true          // Padrão true. Digitação humana simulada antes de enviar.
}
```

**Validação mínima**: `to` presente **e** (`message` não vazio **ou** `attachment` com `url`/`base64`). Caso contrário → erro (bridge: HTTP 400; polling/WS: item ignorado silenciosamente).

### 2.2 `Attachment` — anexos (imagem, vídeo, áudio, documento, sticker)

```jsonc
{
  "url": "https://meusite.com/nota-fiscal.pdf", // OU origem por URL http(s) acessível pela aba do WhatsApp Web
  "base64": "JVBERi0xLjQK...",                  // OU origem por bytes em base64 (aceita prefixo "data:" — com ou sem)
  "mimetype": "application/pdf",                // Recomendado. Sem prefixo data: no base64, é usado para montar o data: URL.
  "filename": "nota-fiscal-1042.pdf",           // Opcional. Nome exibido no WhatsApp.
  "caption": "Segue a nota fiscal.",            // Opcional. Legenda da mídia.
  "type": "auto-detect",                        // Opcional. "auto-detect"(padrão)|"image"|"video"|"audio"|"document"|"sticker"
  "isPtt": false                                 // Opcional. Só p/ áudio: true = mensagem de voz (PTT).
}
```

**Restrição**: informar **`url` OU `base64`** (pelo menos um). Sem ambos, o anexo é descartado.

### 2.3 `InboundMessageEvent` — objeto recebido (webhook / WS / leitura de chat)

```jsonc
{
  "id": "false_5511999998888@c.us_3EB0...", // ID único da mensagem
  "chatId": "5511999998888@c.us",           // Conversa (…@c.us direto | …@g.us grupo)
  "from": "5511999998888@c.us",             // Remetente
  "to": "5511900000000@c.us",               // Destinatário
  "body": "Qual o prazo de entrega?",       // Texto
  "type": "chat",                           // chat | image | video | audio | document | sticker | ...
  "timestamp": 1710000000,                  // Unix em SEGUNDOS
  "datetime": "2025-01-01T12:00:00.000Z",   // ISO 8601
  "fromMe": false,                          // true = enviada por você
  "isGroup": false,
  "senderName": "Carlos Silva",             // Opcional (nome do contato/grupo)
  "hasMedia": false,
  "quotedMsgId": "3EB0123...",              // Opcional (mensagem citada)
  "quotedMsgBody": "Mensagem citada..."     // Opcional
}
```

### 2.4 `RateMetrics` — estado da fila anti-ban (`GET /api/queue/status`)

```jsonc
{
  "sentLast5Minutes": 3,
  "sentLastHour": 27,
  "totalSent": 27,
  "isWarning": false,        // true = ≥80% da cota horária (pausas dobradas)
  "isBlocked": false,        // true = cota horária atingida (envios seguram 60s)
  "isPaused": false,         // true = pausa de emergência ativa
  "queueLength": 2,
  "deadLetterCount": 0,      // mensagens que falharam 3x (DLQ)
  "statusMessage": "Fila pronta",
  "lastErrorDetails": ""
}
```

---

## 3. Canal A — Polling Pull (a extensão busca mensagens para enviar)

A extensão faz `GET` periódico na **"Polling de Entrada"** e despacha cada item da resposta. **Você hospeda esse endpoint.**

**Config popup**: `Polling de Entrada` (URL), intervalo (mín. 2s, padrão 5s), `API Key` de integração (opcional).

### Requisição que a extensão faz
```http
GET /api/fila HTTP/1.1
Host: seu-servidor:5000
Accept: application/json
X-API-Key: <apiKey de integração>   # só se preenchido no popup
```

### Resposta esperada (200)
Aceita **array direto** ou objeto com chave `messages`:

```json
{
  "messages": [
    { "to": "5511999998888", "message": "Olá Carlos! Pedido #1042 saiu para entrega.", "simulateTyping": true },
    { "to": "5511999998888", "attachment": { "url": "https://meusite.com/nf.pdf", "mimetype": "application/pdf", "filename": "nf.pdf", "caption": "Nota fiscal" } }
  ]
}
```
```json
[ { "to": "5511999998888", "message": "Formato array também é aceito." } ]
```

### Semântica e armadilhas
- O gate `priority: "high"` e `simulateTyping` funcionam igual ao bridge.
- **Sem idempotência**: cada item retornado é reenfileirado a cada poll. **Remova/marque os itens servidos** para não reenviar em loop.
- Itens malformados (sem `to`, sem `message` e sem `attachment` válido) são **ignorados em silêncio** (não geram erro HTTP).
- O poll só ocorre se a integração estiver ligada, o WhatsApp pronto e nenhum poll anterior em andamento.
- Erros de rede na sua URL são silenciados (a extensão tenta de novo no próximo ciclo).

---

## 4. Canal B — Bridge REST (servidor Node.js opcional)

`bridge/` é um servidor Fastify (default `127.0.0.1:38080`) que faz *proxy* de comandos para a extensão via WebSocket persistente.

**Config**: `PORT`, `HOST`, `API_KEY` (env) ou flags `--port`, `--host`, `--key`/`--api-key`.

### Autenticação
- Rotas **`/health`** e upgrades **`/ws/*`**: ver Seção 5.
- Demais rotas: cabeçalho **`X-API-Key: <API_KEY>`** (ou query `?key=` / `?token=`). Se `API_KEY` estiver vazio, a autenticação é desativada.
- Falha → `401 {statusCode:401,error:"Unauthorized",message:"..."}`.

### Endpoints

#### `GET /health` — pública
```json
{ "status": "ok", "extensionConnected": true, "whatsappAuthenticated": true, "uptime": 42 }
```

#### `POST /api/messages/send` — enfileira envio (texto e/ou anexo)
Corpo: `SendMessageRequest` (Seção 2.1).
```http
POST /api/messages/send
X-API-Key: <key>
Content-Type: application/json

{"to":"5511988887777","message":"Teste","priority":"high"}
```
Resposta `202`:
```json
{ "status": "queued", "queueId": "msg_...", "messageId": "...", "estimatedDelayMs": 2500 }
```
- `estimatedDelayMs` é **apenas um chute fixo (2500ms)**; o atraso real depende da fila anti-ban.
- Só `attachment` (sem texto) é válido:
  ```json
  {"to":"5511988887777","attachment":{"url":"https://ex.com/c.pdf","mimetype":"application/pdf","filename":"c.pdf","caption":"Segue"}}
  ```
- `base64` puro também é aceito: `{"attachment":{"base64":"aGVsbG8=","mimetype":"image/png"}}`.

#### `GET /api/chats` — lista conversas ativas
`200` → array de `ChatSummary`:
```json
[{ "id":"5511...@c.us", "name":"Carlos", "isGroup":false, "unreadCount":0, "timestamp":1710000000, "lastMessage":"ok" }]
```

#### `GET /api/chats/:chatId/messages?count=50` — mensagens de um chat
`count` opcional (padrão `50`). `200` → array de `InboundMessageEvent`.

#### `GET /api/queue/status` — métricas da fila
`200` → `{ "metrics": RateMetrics, "ready": true }`. Se a extensão estiver desconectada, retorna `200 {extensionConnected:false, whatsappAuthenticated:false, metrics:null}`.

#### `POST /api/export` — exportação de dataset
Corpo: `{ "format":"json"|"sqlite", "scope":"all"|"contacts"|"groups", "sanitizePii":true, "includeQuotedFaq":true }`.
- `format:"sqlite"` → `200` binário: `Content-Type: application/x-sqlite3`, `Content-Disposition: attachment; filename="whatsapp-dataset.sqlite"`.
- `format:"json"` (ou ausente) → `200` JSON com o dataset.
- Timeout interno dedicado: **180s** (dumps grandes).

### Erros do Bridge

| Código | Quando | `message` |
|---|---|---|
| `400` | `to` ausente **ou** sem `message`/`attachment` válido | `Informe "to" e ("message" ou "attachment" ...)` |
| `401` | `X-API-Key` inválido/ausente (quando `API_KEY` setada) | `Chave de API inválida ou ausente ...` |
| `503` | Extensão não conectada ao bridge | `Extensão do WhatsApp Web não conectada ao Bridge` |
| `500` | Erro/timeout na execução do comando | mensagem de erro da extensão |

**Timeout padrão por comando**: 60s (comandos REST); export: 180s.

---

## 5. Canal C — Bridge WebSocket `/ws/events` (tempo real)

Assine eventos (mensagens recebidas, status). Requer `?token=<API_KEY>` **na query** (ou `?key=`). Se `API_KEY` vazia, conexão livre.

```js
// Node.js
import { WebSocket } from 'ws';
const ws = new WebSocket('ws://127.0.0.1:38080/ws/events?token=minha-chave');
ws.on('message', (raw) => {
  const pkt = JSON.parse(raw.toString());       // { event, timestamp, data }
  if (pkt.event === 'message.received') console.log(pkt.data.body);
});
```

### Envelope de evento
```jsonc
{ "event": "<nome>", "timestamp": 1710000000000, "data": { /* … */ } }
```

| `event` | `data` | Observação |
|---|---|---|
| `system.ready` | `{extensionConnected, whatsappAuthenticated}` | Enviado ao conectar (snapshot inicial). |
| `extension.connected` | `{ready, timestamp, metrics}` | Extensão acabou de se conectar ao bridge. |
| `auth.status` | `{authenticated}` | Mudança de login no WhatsApp. |
| `message.received` | `InboundMessageEvent` | Nova mensagem recebida no WhatsApp. |

`/ws/extension` é o canal **interno** usado pela extensão — não consuma diretamente.

---

## 6. Canal D — Webhook Push (a extensão notifica seu sistema)

**Config popup**: `Webhook de Saída` (URL). A cada mensagem **recebida**, a extensão faz:

```http
POST /seu-endpoint HTTP/1.1
Content-Type: application/json
X-Source: WhatsApp-Web-Extension
X-API-Key: <apiKey>            # só se preenchido no popup
```
```json
{
  "event": "message.received",
  "timestamp": 1710000000000,
  "data": { /* InboundMessageEvent — ver 2.3 */ }
}
```
Aguarde responder rapidamente (`2xx`); falhas são silenciadas (sem retry).

> **Nota**: o `BridgeClient` da extensão usa um envelope ligeiramente diferente quando há webhook do bridge (`X-Source: WhatsApp-Web-Bridge`, chave `payload` em vez de `data`). Para integração direta com a extensão, use o formato acima.

---

## 7. Canal E — WebSocket externo (avançado)

Quando `externalWsUrl` está definido em `chrome.storage.local` (chave `integrationConfig` — **não exposto no popup**), a extensão **conecta como cliente** no seu servidor WS e fica ouvindo comandos:

```jsonc
// sua aplicação ENVIA para a extensão conectada:
{ "action": "SEND_MESSAGE", "payload": { "to": "5511...", "message": "Olá", "priority": "normal" } }
```
- Aceita `attachment` igual aos outros canais (`url`/`base64`).
- Se `apiKey` estiver setado, a extensão conecta em `<externalWsUrl>?token=<apiKey>`.
- Reconexão automática a cada 10s após queda.
- `action` diferente de `SEND_MESSAGE` é ignorado.

---

## 8. Semântica de envio (crítico para LLMs)

1. **Assíncrono**: aceito (`202`/enfileirado) ≠ entregue. Não há callback de entrega por mensagem; monitore `message.received` e `RateMetrics`.
2. **Fila anti-ban**: prioridade `high` fura a fila e ignora o intervalo; `normal` respeita 4–12s (mesmo destinatário) / 8–22s (destinatários diferentes), com jitter; intervalo **dobra** em alerta (≥80% da cota) e **triplica** em modo noturno (22h–7h). Cotas padrão: **120/h, 15/min**.
3. **Retries**: 3 tentativas por mensagem (com backoff); após 3 falhas vai para **DLQ** (`deadLetterCount`) e a mensagem não é reenviada automaticamente.
4. **8/9 dígitos (Brasil)**: o número é testado automaticamente em ambas as variantes, com criação de conversa (`createChat:true`) — não é preciso formatar manualmente.
5. **Sem recarga**: a conversa é aberta no SPA do WhatsApp Web sem reload; existe trava de segurança que bloqueia digitar em conversa errada.
6. **Idempotência é sua responsabilidade**: nos canais Pull/WS não há deduplicação; garanta entrega única no seu lado.
7. **Reset**: no popup, `Pausa de Emergência` congela a fila; `Limpar Fila` esvazia pendentes e marca-os como rejeitados.

---

## 9. Referência rápida por linguagem

**Python (enviar texto)**
```python
import requests
requests.post("http://127.0.0.1:38080/api/messages/send",
    headers={"Content-Type": "application/json", "X-API-Key": "minha-chave"},
    json={"to": "5511999998888", "message": "Olá!", "priority": "normal"},
    timeout=10)
```

**Python (servidor de polling — responde ao GET da extensão)**
```python
from flask import Flask, jsonify
app = Flask(__name__)
_fila = []  # sua fila real

@app.get("/api/fila")
def fila():
    itens, _fila[:] = list(_fila), []          # esvazia ao servir (evita reenvio)
    return jsonify({"messages": itens})
```

**JavaScript (assinar mensagens recebidas)**
```js
const ws = new WebSocket("ws://127.0.0.1:38080/ws/events?token=minha-chave");
ws.onmessage = (e) => {
  const { event, data } = JSON.parse(e.data);
  if (event === "message.received") console.log(`[${data.from}] ${data.body}`);
};
```

---

## 10. Matriz de decisão rápida

| Preciso… | Use | Endpoint/Config |
|---|---|---|
| Enviar texto/anexo de um backend/script | **A** Polling ou **B** REST | `POST /api/messages/send` ou responder ao poll |
| Receber mensagens em tempo real | **C** WS ou **D** Webhook | `/ws/events` ou `Webhook de Saída` |
| Ler histórico/listar chats | **B** REST | `GET /api/chats`, `/api/chats/:id/messages` |
| Exportar dataset (RAG/SQLite) | **B** REST ou popup | `POST /api/export` |
| Métricas/anti-ban em tempo real | **B** REST | `GET /api/queue/status` |
| Sem servidor Node nenhum | **A** + **D** | Polling de Entrada + Webhook de Saída |
