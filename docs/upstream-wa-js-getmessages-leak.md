# Issue upsteam: retenção de MsgModels em `WPP.chat.getMessages`

**Alvo:** `@wppconnect/wa-js` 4.7.0 (`WPP.chat.getMessages`)
**Observado em:** extensão Chromium que pagina histórico de chats `@lid` (exportação em lote)

## Sintoma

Chamar `WPP.chat.getMessages(chatId, { count: 25, direction: 'before', id })` repetidamente
(paginação de histórico grande, ~26k mensagens num chat) retém **todas** as MsgModels
instanciadas no `MsgStore` global do WhatsApp Web. Medição com `performance.memory`:

- Heap cresce **+0.55MB por página** (≈22KB/msg), monotonicamente, mesmo após GC.
- Release do chat (nosso `chat.msgs.reset()` + `MsgStore.remove(model)`) devolve **~0MB**.
- Sessão de exportação: 246MB → 1.879MB com OOM em contas grandes.

## Causa raiz

1. `getMessages` instancia e inicializa MsgModels do lote inteiro
   (`$MsgImpl.initialize` → `addMsg` → `notifyMsgsAsync`, confirmado em stack trace),
   mas **não os anexa à collection do chat** (`chat.msgs` só contém as mensagens visíveis).
2. Os modelos ficam registrados no `MsgStore` **global**, indexado por MsgKey.
3. O id serializado dos modelos no store **difere do chatId `@lid`** usado pela API
   (`msg.id.remote`/`msg.chatId` em outro namespace — `@c.us` vs `@lid`), então:
   - match por string (`msg.chatId === chatId`) falha;
   - match por identidade dos modelos de `chat.msgs.getModelsArray()` falha (collection quase vazia).

Resultado: não há caminho público para descartar os modelos criados por `getMessages`.

## Reprodução resumida

```js
// pagina 25 msgs por vez num chat @lid grande; heap sobe e nunca volta
for (let anchor = undefined; ; ) {
  const msgs = await WPP.chat.getMessages(chatId, { count: 25, direction: 'before', id: anchor });
  if (!msgs.length) break;
  anchor = msgs[0].id._serialized;
}
```

## Propostas (o que pedir no PR)

1. **API de descarte** — `WPP.chat.disposeMessages(chatId)` ou opção
   `{ transient: true }` em `getMessages` que não registre os modelos no store global
   (ou os desregistre após serializar).
2. **Retornar os modelos instanciados** — que o retorno exponha as referências reais
   (hoje serializa; quem quiser limpar por identidade precisa capturar antes).
3. **Normalizar ids `@lid`** — expor em cada mensagem o id nos dois namespaces
   (`@lid` e `@c.us`), permitindo predicates de limpeza confiáveis.

## Workaround atual (no plugin, enquanto o PR não existe)

- Capturamos as referências retornadas por página (`trackMsgModels`) e removemos
  por identidade: `MsgStore.remove(model)` para cada modelo rastreado no release do chat.
- Fallback: predicate por id + modelos de `chat.msgs.getModelsArray()`.
- Validado por telemetria: `release: fim (global=N)` deve ter N ≈ nº de msgs do chat.

## Evidência (logs de telemetria)

| Métrica | Antes da mitigação |
|---|---|
| Purga por chat `@lid` (`global=N`) | 1–2 (de ~26k) |
| Heap após release do chat de 26k msgs | 782MB (não devolve) |
| Δ por página | +0.55MB (≈22KB/msg retida) |
| Retenções confirmadas pós-GC (5s) | 103 (6.0GB acumulado apontado) |

## Descoberta definitiva (instrumentação `purga detalhe`)

Contagem do `MsgStore.getModelsArray()` antes/depois da purga, com as referências
retornadas por `getMessages` rastreadas por identidade:

```
purga detalhe [122458594140405@lid]: rastreados=107982, store global 745→743 (removidos=2)
purga detalhe [8203555360961@lid]:   rastreados=30679,  store global 737→736 (removidos=1)
```

- O store global **não cresce** (753 → 734 durante toda a sessão) mesmo com
  108k MsgModels rastreados e ~1.100 páginas processadas.
- A purga por identidade remove **0–2 modelos**: os modelos rastreados
  **não estão no `MsgStore` global**.
- Conclusão: `msgFindQuery` (multidevice) retém os modelos/resultados numa
  **estrutura interna do WhatsApp Web** inacessível via API pública
  (cache de query, fila de inicialização async ou índice próprio). O
  `releaseChatMsgs`/`chat.msgs.reset()` não alcança; **não há workaround
  por purga**.

## Mitigação adotada no plugin (enquanto o PR não existe)

Reload da aba quando o heap passa de 25% do limite (`jsHeapSizeLimit`):

1. injected responde `WPP_GET_MESSAGES_RESULT { memoryPressure: true, heapPct }`
   em vez de prosseguir até o OOM;
2. background recarrega a aba, espera o boot e responde página vazia com
   `exhausted: false` → o exporter re-tenta a página (o `msgFindQuery`
   funciona na aba recém-carregada — comprovado: as páginas chegam mesmo
   com hidratação `+0 msgs`);
3. o dedupe global por MsgKey no exporter impede duplicação pela sobreposição
   de paginação pós-reload.

Custo: um reload a cada ~40k mensagens exportadas de chats gigantes
(folga de ~800MB ÷ 18KB/msg retida).
