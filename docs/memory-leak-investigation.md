# Investigação de Vazamento de Memória — WhatsApp Web Plugin

## Resumo

Investigação completa que partiu de logs de memória insuficientes e culminou na
descoberta de um vazamento interno do `@wppconnect/wa-js` (retenção de MsgModels
fora do MsgStore), na migração para leitura direta do IndexedDB (sem MsgModels),
e na construção de um pipeline de exportação em stream com persistência OPFS
(abortada por limitação de plataforma) → acumulação em memória no SW.

> **Status (2026-11)**: a instrumentação temporária descrita neste documento
> (`logSample`, `traceAsync`/`traceSync`, helper `__WA_MEM` e os logs
> `[WA-Bridge-Mem]`) foi **removida do runtime** após a validação das correções.
> Este documento permanece como registro histórico da investigação; reative a
> instrumentação aqui descrita caso precise reinvestigar.

## Descobertas por camada

### 1. Vazamento de memória em `WPP.chat.getMessages` (wa-js 4.7.0)

**Sintoma:** heap cresce +0.55MB por página de 25 mensagens, monotonicamente,
mesmo após GC e `releaseChatMsgs`. Sessão de exportação: 246MB → 1.879MB → OOM.

**Causa raiz (comprovada com telemetria):**
- `WPP.chat.getMessages` chama `msgFindQuery` (multidevice) que instancia
  `new MsgModel(attrs)` para cada mensagem retornada.
- O WhatsApp Web registra esses MsgModels numa **estrutura interna inacessível**
  (não no `MsgStore.getModelsArray()` — comprovado: store global estável em ~750
  itens com 108.982 modelos rastreados; purga por identidade remove 0–2).
- Os ids no store ficam em formato diferente do `chatId` `@lid` exportado →
  match por string falha → `MsgStore.remove()` quase nunca é chamado.
- Não há API pública para descartar os modelos criados. O conteúdo das mensagens
  está **cifrado** no IDB (`msgRowOpaqueData = { _data, iv, _keyId, _scheme }` —
  AES-GCM), inacessível sem o runtime do WhatsApp.

**Mitigação no plugin:**
- `memoryPressure` (heap > 25% do limite) → recarrega a aba (retomável por dedupe).
- `trackMsgModels` + purga por identidade (eficácia limitada — modelos não estão
  no store global, mas reduz resíduo das mensagens visíveis).

**PR upstream documentado:** `docs/upstream-wa-js-getmessages-leak.md` — propõe
`{ transient: true }` em `getMessages`, retorno dos modelos instanciados, e
normalização de ids `@lid`/`@c.us`.

### 2. Leitura direta do IndexedDB (sem MsgModels)

**API:** `WPP.indexdb.getMessagesFromRowId({ minRowId, limit })` — lê rows crus
da store `message` do `model-storage`, **sem instanciar MsgModels** → zero vazamento.

**Estrutura do IDB:**
```
model-storage/
└── message (objectStore)
    ├── keyPath: 'id'     → MsgKey serializada: "true_<sender>_<msgId>"
    └── index: 'rowId'    → number, crescente (global, chats intercalados)
Row: { id, rowId, type, t, from, to, msgRowOpaqueData, ... }
```

**Limitações:**
- Índice `rowId` é **global** (não há índice por chatId) → leitura por chat
  revarre o banco N vezes.
- `msgRowOpaqueData` é **cifrado** (AES-GCM) → o texto da mensagem não está
  acessível no row cru. Só metadados (id, t, from, to, type).
- `chatId` não está no nível do row → extraído da MsgKey serializada
  (`"true_<wid>_<msgId>"` → `parts[1]`).

### 3. Pipeline de exportação em stream

**Arquitetura:** uma varredura do IDB → batches por chat → acumulação em
memória no SW → conversão + download por chat.

```
injected: scanIdbWithSink (1 passada rowId→fim)
  → sendBatch (fire-and-forget, sem correlationId)
  → DONE (com correlationId)

background: StreamExporter
  → appendBatch (Map<chatId, unknown[]>, ~200B/msg)
  → drain (instantâneo)
  → readBack (gera arquivo por chat, libera após download)
```

**Por que acumular em memória (não OPFS):**
- OPFS (`navigator.storage.getDirectory()`) **pendura no service worker** —
  `getDirectory()` nunca resolve (comprovado: log "append 1: obtendo diretório
  OPFS..." e silêncio eterno; `completados=0/6070` no heartbeat).
- `createWritable()` também pendura no SW (não suportado; só
  `createSyncAccessHandle()` existe, mas após `getDirectory` pendurar).
- Os dados sanitizados são ~200 bytes/msg (vs ~22KB dos MsgModels) → 100k msgs
  = ~20MB, dentro do heap do SW.

### 4. Download via offscreen document

**Bug do `[object Object]`:**
- `chrome.runtime.sendMessage` (MV3) serializa com **JSON, não structured clone**.
- `Uint8Array` de 130KB vira `{"0":123,"1":10,...}` ao chegar no offscreen.
- `new Blob([objeto])` → `String(objeto)` → **`[object Object]** (16 bytes).
- **Correção:** bytes viajam como **base64** (JSON-safe); offscreen decodifica
  com `atob()` antes de criar o Blob.

**Bug do offscreen antigo em cache:**
- `ensureOffscreenDocument` reusava documento em cache entre reloads da extensão.
- Documento antigo (com handlers de versão anterior) não respondia aos tipos
  novos de mensagem → timeout.
- **Correção:** fechar e recriar o offscreen a cada run; timeout 10s (não 60s).

**Arquitetura final do offscreen:**
- Offscreen: cria Blob URL (tem `URL.createObjectURL`, não tem
  `chrome.downloads`).
- SW: baixa com `chrome.downloads.download` (tem a API, não tem
  `createObjectURL`).
- SW: revoga a URL no offscreen após o download completar.

## Telemetria de memória

Implementada em 3 camadas no `injected.ts`:

1. **`logSample`** — snapshot em marco, com Δ vs. marco anterior. Silencioso
   (só imprime se |Δ| > 3MB) para não poluir o log.
2. **`traceAsync`/`traceSync`** — envolve método: mede entrada/saída, Δ do
   escopo. Se Δ > 10MB, agenda checagem de retenção 5s depois (pós-GC).
3. **Marcos finos por página** — `pós-fetch`, `pré-sanitize`, `pós-sanitize`,
   `pré-resposta` para isolar a fase que retém.

Helper de console: `__WA_MEM.agora()` (snapshot) e `__WA_MEM.marco("label")`.

## Arquivos modificados

| Arquivo | Mudança |
|---|---|
| `extension/src/content/injected.ts` | Telemetria, leitura IDB, streaming, sanitize |
| `extension/src/content/isolated.ts` | Timeout para WPP_EXPORT_STREAM (1h) |
| `extension/src/background/index.ts` | runStreamExport, download offscreen, handler de batches |
| `extension/src/background/stream-exporter.ts` | StreamExporter (acumulação em memória) |
| `extension/src/offscreen/offscreen.ts` | Blob URL via base64 (JSON-safe) |
| `docs/upstream-wa-js-getmessages-leak.md` | Documentação para PR no wa-js |
| `docs/memory-leak-investigation.md` | Este arquivo |

## Próximos passos

1. **Conteúdo das mensagens:** o `body` está vazio porque o texto está cifrado
   no IDB. Para tê-lo, ativar o híbrido `getMessages`+streaming OPFS (getMessages
   descriptografa; streaming evita acumular dataset; memoryPressure+reload
   controla o vazamento residual).
2. **PR no wa-js:** abrir issue com `docs/upstream-wa-js-getmessages-leak.md`
   propondo `transient: true` ou API de descarte dos MsgModels criados.
3. **Otimização da varredura IDB:** ordenar chats por rowId da última mensagem
   para que o cursor global avance monotonicamente (elimina releitura parcial).
