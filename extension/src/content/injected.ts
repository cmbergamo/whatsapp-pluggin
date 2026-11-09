// O build do wa-js (webpack IIFE) popula `self.WPP` global e NÃO preenche
// module.exports — por isso este import é apenas de side effect (executa o boot
// do wa-js) e TODO acesso ao namespace passa por resolveWpp()/window.WPP.
import '@wppconnect/wa-js';
import type { InboundMessageEvent, ChatSummary, MessageProtocol } from '../types';

// Guarda de unicidade: evita que o background re-injete e duplique listeners
declare global {
  interface Window {
    __WA_BRIDGE_MAIN_LOADED__?: boolean;
    /** Namespace global publicado pelo wa-js (build webpack IIFE define self.WPP) */
    WPP?: WppBridge;
  }
}

// `performance.memory` é Chromium-only e não-standard (sem tipo no lib.dom):
// declaramos aqui para poder ler o heap do renderer nas guardas de memória.
interface PerfMemory {
  usedJSHeapSize: number;
  totalJSHeapSize: number;
  jsHeapSizeLimit: number;
}

declare global {
  interface Performance {
    memory?: PerfMemory;
  }
}

if (!window.__WA_BRIDGE_MAIN_LOADED__) {
  window.__WA_BRIDGE_MAIN_LOADED__ = true;
  boot();
}


interface SendTextPayload {
  to: string;
  content: string;
  options?: Record<string, unknown>;
}

interface SendMediaPayload {
  to: string;
  /** `data:` URL, URL http(s) ou base64 puro do arquivo. */
  content: string;
  /** MIME type (obrigatório quando `content` é base64 puro sem prefixo `data:`). */
  mimetype?: string;
  filename?: string;
  caption?: string;
  type?: 'auto-detect' | 'image' | 'video' | 'audio' | 'document' | 'sticker';
  isPtt?: boolean;
  options?: Record<string, unknown>;
}

interface SimulateTypingPayload {
  to: string;
  durationMs?: number;
}

interface GetMessagesPayload {
  chatId: string;
  count?: number;
  before?: string;
}

function formatDestination(to: string): string {
  let clean = to.replace(/[^\d@a-zA-Z._-]/g, '');
  if (clean.includes('@c.us') || clean.includes('@g.us') || clean.includes('@newsletter')) {
    return clean;
  }
  if ((clean.length === 10 || clean.length === 11) && !clean.startsWith('55')) {
    clean = `55${clean}`;
  }
  return `${clean}@c.us`;
}

// Gera variações inteligentes para números brasileiros com/sem nono dígito
function getDestinationVariants(to: string): string[] {
  const digits = to.replace(/[^\d]/g, '');
  const variants = new Set<string>();

  // 1. Número original
  variants.add(formatDestination(digits));

  // 2. Se começa com 55
  if (digits.startsWith('55')) {
    // 55 + DDD (2) + 9 dígitos (13 total) -> variante com 8 dígitos (12 total)
    if (digits.length === 13) {
      const ddd = digits.slice(2, 4);
      const rest = digits.slice(5); // pula o 9 inicial
      variants.add(formatDestination(`55${ddd}${rest}`));
    }
    // 55 + DDD (2) + 8 dígitos (12 total) -> variante com 9 dígitos (13 total)
    else if (digits.length === 12) {
      const ddd = digits.slice(2, 4);
      const rest = digits.slice(4);
      variants.add(formatDestination(`55${ddd}9${rest}`));
    }
  } else {
    // Sem 55: 11 dígitos (DDD + 9 dígitos) -> variante com 8 dígitos e variantes com 55
    if (digits.length === 11) {
      const ddd = digits.slice(0, 2);
      const rest = digits.slice(3);
      variants.add(formatDestination(`55${digits}`));
      variants.add(formatDestination(`55${ddd}${rest}`));
      variants.add(formatDestination(`${ddd}${rest}`));
    }
    // 10 dígitos (DDD + 8 dígitos) -> variante com 9 dígitos e com 55
    else if (digits.length === 10) {
      const ddd = digits.slice(0, 2);
      const rest = digits.slice(2);
      variants.add(formatDestination(`55${digits}`));
      variants.add(formatDestination(`55${ddd}9${rest}`));
      variants.add(formatDestination(`${ddd}9${rest}`));
    }
  }

  return Array.from(variants);
}

// Aguarda o loader (wa-js 4.x) / webpack (3.x) do WhatsApp Web estar pronto
function ensureWebpackReady(timeoutMs = 20000): Promise<boolean> {
  const { promise, resolve } = Promise.withResolvers<boolean>();

  const currentFlags = (): WppLoaderFlags | undefined => {
    const wpp = resolveWpp();
    return wpp ? getLoaderFlags(wpp) : undefined;
  };

  const initial = currentFlags();
  if (initial?.isReady) {
    resolve(true);
    return promise;
  }

  if (typeof initial?.onReady === 'function') {
    initial.onReady(() => {
      resolve(true);
    });
    setTimeout(() => {
      resolve(Boolean(currentFlags()?.isReady));
    }, timeoutMs);
    return promise;
  }

  resolve(Boolean(initial?.isReady));
  return promise;
}

// ---- Acesso ao namespace do wa-js -------------------------------------------------
// O wa-js publica tudo em `self.WPP` (build webpack IIFE sem module.exports);
// o import local ficava com `{}` vazio e por isso nunca funcionou.
type WppCallable = (...args: unknown[]) => unknown;

type WppChatModule = {
  sendTextMessage?: WppCallable;
  sendFileMessage?: WppCallable;
  find?: WppCallable;
  openChatBottom?: WppCallable;
  getMessages?: (chatId: string, opts?: Record<string, unknown>) => Promise<unknown>;
  get?: (chatId: string) => ChatModelLike | undefined;
  markIsComposing?: WppCallable;
  list?: WppCallable;
  [key: string]: unknown;
};

type WppLoaderFlags = {
  isReady?: boolean;
  isInjected?: boolean;
  isFullReady?: boolean;
  onReady?: (listener: () => void, delay?: number) => void;
};

// Tipos mínimos para acessar o ChatModel do WhatsApp Web e forçar o
// carregamento de histórico antigo (mensagens já persistidas no IndexedDB,
// mas ainda não presentes no MsgStore em memória).
type MsgLoadStateLike = {
  noEarlierMsgs?: boolean;
  isLoadingEarlierMsgs?: boolean;
  isLoadingRecentMsgs?: boolean;
  reset?: () => void;
};

type MsgLoadCollectionLike = {
  length?: number;
  msgLoadState?: MsgLoadStateLike;
  getModelsArray?: () => unknown[];
  reset?: () => void;
};

type ChatModelLike = {
  active?: boolean;
  msgs?: MsgLoadCollectionLike;
  loadEarlierMsgs?: (...args: unknown[]) => Promise<unknown>;
  loadRecentMsgs?: (...args: unknown[]) => Promise<unknown>;
};

type WppChatStoreLike = {
  get?: (chatId: string) => ChatModelLike | undefined;
};

// Modelo mínimo de uma mensagem já carregada (usado para identificar a qual
// conversa pertence quando varremos o MsgStore global).
type MsgModelLike = {
  id?: { remote?: unknown; toString?: () => string };
  chatId?: unknown;
  t?: number;
};

// MsgStore GLOBAL do WhatsApp: coleção com TODAS as MsgModel já hidratadas,
// de todos os chats. `chat.msgs.reset()` limpa só a collection do chat, mas
// este store continua referenciando os modelos — sem limpá-lo, a memória do
// renderer nunca é devolvida e o OOM volta em contas com histórico grande.
type WppMsgStoreLike = {
  getModelsArray?: () => MsgModelLike[];
  remove?: (model: MsgModelLike) => unknown;
  reset?: () => void;
};

type WppBridge = {
  chat?: WppChatModule;
  indexdb?: {
    getMessagesFromRowId?: (options: { minRowId: number; limit?: number }) => Promise<unknown[]>;
  };
  whatsapp?: {
    ChatStore?: WppChatStoreLike;
    MsgStore?: WppMsgStoreLike;
    [key: string]: unknown;
  };
  conn?: { isRegistered?: () => boolean; getMyUserId?: () => string | null };
  loader?: WppLoaderFlags;
  webpack?: WppLoaderFlags;
  isReady?: boolean;
  isInjected?: boolean;
  isFullReady?: boolean;
  version?: string;
  supportedWhatsappWeb?: string;
  on?: (event: string, listener: (...args: unknown[]) => void) => unknown;
  [key: string]: unknown;
};

function resolveWpp(): WppBridge | undefined {
  return window.WPP;
}

// wa-js 4.x: WPP.loader (no 3.x era WPP.webpack; o 4.x também re-exporta top-level)
function getLoaderFlags(wpp: WppBridge): WppLoaderFlags {
  if (wpp.loader) return wpp.loader;
  if (wpp.webpack) return wpp.webpack;
  return { isReady: wpp.isReady, isInjected: wpp.isInjected, isFullReady: wpp.isFullReady };
}

function getWppChat(): WppChatModule | undefined {
  return resolveWpp()?.chat;
}

// Espera o namespace de envio do WPP ficar disponível (até ~6s) e monta um
// diagnóstico exato do estado quando não fica (timing vs. incompatibilidade).
async function waitForSendModule(timeoutMs = 6000): Promise<boolean> {
  const start = Date.now();
  for (;;) {
    const chat = getWppChat();
    if (chat && typeof chat.sendTextMessage === 'function') return true;
    if (Date.now() - start >= timeoutMs) return false;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

// Mesma espera, porém para o envio de ARQUIVOS (`WPP.chat.sendFileMessage`),
// que é um módulo distinto de `sendTextMessage` no wa-js.
async function waitForFileModule(timeoutMs = 6000): Promise<boolean> {
  const start = Date.now();
  for (;;) {
    const chat = getWppChat();
    if (chat && typeof chat.sendFileMessage === 'function') return true;
    if (Date.now() - start >= timeoutMs) return false;
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, 500);
    await promise;
  }
}

function getWppDiagnostics(): string {
  const wpp = resolveWpp();
  if (!wpp) return 'window.WPP=undefined (wa-js não carregou)';
  const flags = getLoaderFlags(wpp);
  const chat = getWppChat();
  const chatState = chat === undefined ? 'undefined' : chat === null ? 'null' : typeof chat;
  const sendTextState = chat ? typeof chat.sendTextMessage : 'n/a';
  const sendFileState = chat ? typeof chat.sendFileMessage : 'n/a';
  const wp = `isInjected=${String(flags.isInjected)}, isReady=${String(flags.isReady)}, isFullReady=${String(flags.isFullReady)}`;
  return `window.WPP=presente, WPP.chat=${chatState}, sendTextMessage=${sendTextState}, sendFileMessage=${sendFileState}, loader(${wp}), wa-js ${wpp.version ?? '?'} (suporta WhatsApp Web ${wpp.supportedWhatsappWeb ?? '?'})`;
}


// ---------------------------------------------------------------------------
// Registro de MsgModels instanciados por getMessages (purga no release)
// ---------------------------------------------------------------------------
// `WPP.chat.getMessages` instancia MsgModels e o WhatsApp os registra no
// MsgStore GLOBAL indexado por MsgKey — sem anexá-los à collection do chat
// (chat.msgs fica só com as msgs visíveis; log: chat de 26k msgs, purge=2).
// Como os ids no store ficam em formato diferente do chatId @lid exportado,
// o match por string falha. Solução: guardar AS REFERÊNCIAS dos modelos
// retornados por página e remover por identidade no release do chat.
// (Candidato a PR no @wppconnect/wa-js: expor descarte dos modelos criados.)
const pendingMsgModels = new Map<string, Set<unknown>>();

function trackMsgModels(chatId: string, rawMsgs: unknown): void {
  if (!Array.isArray(rawMsgs)) return;
  let set = pendingMsgModels.get(chatId);
  if (!set) {
    set = new Set<unknown>();
    pendingMsgModels.set(chatId, set);
  }
  for (const m of rawMsgs) {
    if (m && typeof m === 'object') set.add(m);
  }
}

function takeTrackedMsgModels(chatId: string): Set<unknown> | undefined {
  const set = pendingMsgModels.get(chatId);
  pendingMsgModels.delete(chatId);
  return set;
}

// ---------------------------------------------------------------------------
// Leitura direta do IndexedDB (sem MsgModels)
// ---------------------------------------------------------------------------
// Causa raiz do vazamento (comprovada com telemetria): WPP.chat.getMessages →
// msgFindQuery (multidevice) instancia MsgModels (`new MsgModel(attrs)`) e o
// WhatsApp Web os retém numa estrutura interna INACESSÍVEL (store global
// estável ~750 itens com 108k modelos rastreados; purga por identidade
// remove 0–2). Nenhuma API pública devolve essa memória.
//
// Correção: ler os rows CRUS da store 'message' do IndexedDB 'model-storage'
// (é exatamente de onde os attrs do MsgModel vêm) via
// WPP.indexdb.getMessagesFromRowId — não instancia modelo nenhum, logo não
// há o que vazar. O row cru tem o mesmo shape dos attrs (id/from/to/chatId/t/
// body...), que o sanitizeMessage já sabe processar.
//
// Paginação: o índice `rowId` só permite varredura CRESCENTE, então mantemos
// cursor por chat (minRowId) e filtramos rows do chat alvo. A varredura é
// global por natureza; para não reler o banco inteiro a cada página, cada
// chat avança seu próprio cursor a partir de onde parou.
const idbChatCursor = new Map<string, number>();
/** Tamanho da varredura por página do IDB (rows de todos os chats). */
const IDB_SCAN_LIMIT = 500;
/** Guarda: nº máximo de varreduras para achar rows de um chat numa página. */
const IDB_MAX_SCANS_PER_PAGE = 40;

function idbExtractChatId(row: unknown): string {
  if (!row || typeof row !== 'object') return '';
  const r = row as Record<string, unknown>;

  // 1) Campo dedicado no row (quando o WhatsApp grava).
  const cid = r.chatId ?? r.remote ?? (r.id && typeof r.id === 'object' ? (r.id as Record<string, unknown>).remote : undefined);
  if (typeof cid === 'string') return cid;
  if (cid && typeof cid === 'object' && '_serialized' in cid) {
    return String((cid as Record<string, unknown>)._serialized);
  }

  // 2) MsgKey serializada no campo id: "true_<wid>_<msgId>" / "false_<wid>_<msgId>".
  //    No row cru do IDB, id é STRING (não objeto MsgKey) — comprovado no log:
  //    44.726 rows varridos com 0 chats porque o chatId não estava no nível do row.
  const rawId = r.id;
  if (typeof rawId === 'string') {
    const parts = rawId.split('_');
    if (parts.length >= 3 && parts[1].includes('@')) {
      return parts[1];
    }
  }

  // 3) Fallback: from/to (fromMe decide quem é o chat).
  const from = typeof r.from === 'string' ? r.from : '';
  const to = typeof r.to === 'string' ? r.to : '';
  if (from || to) {
    return r.fromMe ? (to || from) : (from || to);
  }

  return '';
}

function idbExtractRowId(row: unknown): number {
  const rid = (row as Record<string, unknown> | null)?.rowId;
  return typeof rid === 'number' ? rid : 0;
}

/** Rows do IDB pertencem ao chat? Aceita match por namespace (@lid/@c.us). */
function idbRowBelongsToChat(row: unknown, chatId: string): boolean {
  const rowChat = idbExtractChatId(row);
  if (!rowChat) return false;
  if (rowChat === chatId) return true;
  // Namespaces distintos p/ o mesmo chat (@lid vs @c.us): casa pelo sufixo
  // do destinatário (número) — suficiente para paginação; o dedupe global
  // por MsgKey do exporter cobre qualquer sobreposição.
  return rowChat.split('@')[0] === chatId.split('@')[0];
}

/**
 * Achata o row cru do IDB para o shape que sanitizeMessage espera.
 * No WhatsApp Web multidevice, parte dos campos vive no subobjeto `msg`
 * (protobuf decodificado) e parte no row. Campos do row têm precedência
 * (podem estar mais atualizados); o subobjeto preenche o resto.
 */
function idbFlattenRow(row: unknown): unknown {
  if (!row || typeof row !== 'object') return row;
  const r = row as Record<string, unknown>;
  const msg = (r.msg && typeof r.msg === 'object' ? r.msg : null) as Record<string, unknown> | null;
  if (!msg) return row;
  const flat: Record<string, unknown> = { ...msg, ...r };
  // `id` no row é a MsgKey serializada; no subobjeto pode ser objeto — row vence.
  return flat;
}

/**
 * VARRIDA GLOBAL DO IDB COM SINK (stream em 1 passada):
 * percorre o índice rowId UMA única vez. Para cada row do chat alvo,
 * chama o sink com a mensagem achatada. O sink decide onde persistir
 * (OPFS/NDJSON no background) — o injected não acumula nada em memória.
 *
 * Motivação: o índice rowId é global (chats intercalados); ler por chat
 * re-varre o banco N vezes. Com sink, a varredura serve a TODOS os chats
 * simultaneamente.
 */
async function scanIdbWithSink(
  sink: (chatId: string, flatRow: unknown) => void | Promise<void>,
  options: { scanLimit?: number; maxScans?: number; onProgress?: (rowId: number, rows: number) => void } = {}
): Promise<{ scanned: number; lastRowId: number }> {
  const wpp = resolveWpp();
  const getRows = wpp?.indexdb?.getMessagesFromRowId;
  if (typeof getRows !== 'function') {
    throw new Error('WPP.indexdb.getMessagesFromRowId indisponível');
  }

  const scanLimit = options.scanLimit ?? 500;
  const maxScans = options.maxScans ?? 20000; // 20000 × 500 = 10M rows (teto de segurança)
  let minRowId = 0;
  let scanned = 0;

  for (let scan = 0; scan < maxScans; scan++) {
    const rows = await getRows({ minRowId, limit: scanLimit });
    if (!Array.isArray(rows) || rows.length === 0) {
      break;
    }

    let matched = 0;
    for (const row of rows) {
      const chatId = idbExtractChatId(row);
      if (chatId) {
        matched += 1;
        await sink(chatId, idbFlattenRow(row));
      }
    }

    const last = rows[rows.length - 1];
    const lastRowId = idbExtractRowId(last);
    scanned += rows.length;
    options.onProgress?.(lastRowId, scanned);
    if (lastRowId <= minRowId) {
      break;
    }
    minRowId = lastRowId;
  }

  return { scanned, lastRowId: minRowId };
}

/**
 * Próxima página de mensagens do chat lida DIRETO do IndexedDB.
 * Retorna { messages, exhausted } — sem criar MsgModels.
 */
async function fetchPageFromIdb(
  chatId: string,
  limit: number
): Promise<{ messages: unknown[]; exhausted: boolean }> {
  const wpp = resolveWpp();
  const getRows = wpp?.indexdb?.getMessagesFromRowId;
  if (typeof getRows !== 'function') {
    throw new Error('WPP.indexdb.getMessagesFromRowId indisponível (wa-js antigo?)');
  }

  const chatCursor = idbChatCursor.get(chatId) ?? 0;
  const collected: unknown[] = [];
  let minRowId = chatCursor;
  let scans = 0;
  let reachedEnd = false;

  while (collected.length < limit && scans < IDB_MAX_SCANS_PER_PAGE) {
    scans += 1;
    const rows = await getRows({ minRowId, limit: IDB_SCAN_LIMIT });
    if (!Array.isArray(rows) || rows.length === 0) {
      reachedEnd = true;
      break;
    }
    for (const row of rows) {
      if (idbRowBelongsToChat(row, chatId)) {
        collected.push(idbFlattenRow(row));
        if (collected.length >= limit) {
          break;
        }
      }
    }
    // Avança o cursor global da varredura (rows vêm ordenados por rowId).
    const last = rows[rows.length - 1];
    const lastRowId = idbExtractRowId(last);
    if (lastRowId <= minRowId) {
      reachedEnd = true; // sem progresso: não loopar
      break;
    }
    minRowId = lastRowId;
  }

  // Persiste o cursor na posição da varredura global (continuação por chat).
  idbChatCursor.set(chatId, minRowId);

  return { messages: collected, exhausted: reachedEnd && collected.length < limit };
}

// ---------------------------------------------------------------------------
// Hidratação de histórico antigo
// ---------------------------------------------------------------------------
// O WhatsApp Web só mantém em memória (MsgStore) as mensagens que já foram
// carregadas na aba; o restante do histórico vive no IndexedDB da página.
// `WPP.chat.getMessages(direction:'before')` lê do store em memória e, sem
// hidratação, a paginação termina cedo (só as mensagens já visíveis).
// Replicamos aqui o que o whatsapp-web.js faz: chamar
// `loadEarlierMsgs({ chat })` do ChatModel até não haver mais o que carregar
// (chat.msgs.msgLoadState.noEarlierMsgs) ou até parar de crescer.

/** Resolve o ChatModel (modelo interno do WhatsApp Web) pelo chatId. */
function resolveChatModel(chatId: string): ChatModelLike | undefined {
  const wpp = resolveWpp();
  try {
    const fromModule = wpp?.chat?.get?.(chatId);
    if (fromModule) return fromModule;
  } catch {
    /* segue para o fallback */
  }
  try {
    return wpp?.whatsapp?.ChatStore?.get?.(chatId);
  } catch {
    return undefined;
  }
}

/** Quantas mensagens o MsgStore do chat tem em memória. */
function countLoadedMsgs(chat: ChatModelLike): number {
  const msgs = chat.msgs;
  if (!msgs) return 0;
  if (typeof msgs.getModelsArray === 'function') {
    try {
      return msgs.getModelsArray().length;
    } catch {
      /* cai para length */
    }
  }
  return typeof msgs.length === 'number' ? msgs.length : 0;
}

/**
 * Carrega lotes do IndexedDB do WhatsApp para o MsgStore do chat.
 * Retorna o total de mensagens novas carregadas nesta chamada.
 * Não lança: falhas de API/rede encerram a rodada sem derrubar a exportação.
 * Limitada por rodadas E por prazo (`deadlineMs`): chat pesado devolve o que
 * já tem e o exporter tenta de novo (retry), em vez de estourar o timeout.
 *
 * Budget de hidratação por chatId: chamadas consecutivas sem nenhuma
 * mensagem nova carregada. Zerado quando o chat traz algo.
 */
const hydrationZeroGain = new Map<string, number>();

async function hydrateEarlierMsgs(
  chatId: string,
  maxRounds = 12,
  deadlineMs = 8000
): Promise<number> {
  const chat = resolveChatModel(chatId);
  if (!chat) return 0;

  // Budget por chat: se N chamadas seguidas de hidratação não trouxerem
  // NENHUMA mensagem nova, o histórico deste chat está inacessível pela API
  // (loadEarlierMsgs aloca/decomprime lotes sem incrementar o store contável
  // — observado: heap 230MB→4GB com +0 msgs em cada round). Desiste do
  // histórico e segue a exportação; sem isso o retry do exporter repete a
  // hidratação cara até estourar o heap da aba (Out of Memory).
  let zeroGainRounds = hydrationZeroGain.get(chatId) ?? 0;

  // Guarda de heap: acima de 60% do limite do renderer, nenhuma tentativa
  // nova de hidratação. O GC já não recupera e o próximo load derruba a aba.
  const mem = performance.memory;
  if (mem && mem.usedJSHeapSize > mem.jsHeapSizeLimit * 0.6) {
    if (chat.msgs?.msgLoadState) chat.msgs.msgLoadState.noEarlierMsgs = true;
    return 0;
  }

  const startedAt = Date.now();
  let totalLoaded = 0;
  let waitingForLoad = 0;

  for (let round = 0; round < maxRounds; round++) {
    if (Date.now() - startedAt > deadlineMs) {
      break;
    }
    // Amostra por round: isola qual iteração do loop inflou o heap (o salto
    // entre round N e N+1 aponta a chamada de load responsável).
    const state = chat.msgs?.msgLoadState;
    if (state?.noEarlierMsgs) break; // não há mais histórico disponível
    if (state?.isLoadingEarlierMsgs) {
      waitingForLoad += 1;
      if (waitingForLoad > 15) {
        // ~1.8s esperando outro load: este chat está em carga contínua.
        // Desiste — o WhatsApp pode estar descomprimindo lote no background
        // e cada nova chamada só empilha memória (crash observado: +0 msgs
        // por round com heap crescendo até 4GB).
        break;
      }
      await new Promise((r) => setTimeout(r, 120));
      continue; // outro load em andamento: só espera e reavalia
    }
    waitingForLoad = 0;

    const before = countLoadedMsgs(chat);
    if (before === 0 && typeof chat.loadRecentMsgs === 'function') {
      // Conversa nunca aberta: o store está vazio e loadEarlierMsgs não
      // encontra "anteriores". Carrega primeiro as mensagens recentes.
      try {
        await chat.loadRecentMsgs();
      } catch (err) {
      }
      const nowRecent = countLoadedMsgs(chat);
      if (nowRecent > 0) {
        totalLoaded += nowRecent - before;
        continue;
      }
    }

    if (typeof chat.loadEarlierMsgs !== 'function') {
      // Marca o estado para o handler WPP_GET_MESSAGES: sem essa API não há
      // como hidratar mais, e a ausência NÃO significa histórico esgotado —
      // mas repetir a chamada só gera loop (página parcial -> retry infinito
      // no exporter -> pico de memória no renderer -> Out of Memory).
      if (chat.msgs?.msgLoadState) {
        chat.msgs.msgLoadState.noEarlierMsgs = true;
      }
      break;
    }

    try {
      await chat.loadEarlierMsgs();
    } catch (err) {
      // WA atualizou a API interna (ex.: waitForChatLoading em undefined)
      break;
    }

    const after = countLoadedMsgs(chat);
    if (after <= before) break; // sem progresso -> fim do histórico
    totalLoaded += after - before;
  }


  if (totalLoaded > 0) {
    hydrationZeroGain.delete(chatId);
    // Anexo do lote é async: espera concluir antes de responder a página,
    // senão a contagem/página sai errada e a descompressão pendente fica
    // rodando por cima da próxima página.
    await waitForStoreQuiesce(chatId, 8000);
  } else {
    zeroGainRounds += 1;
    hydrationZeroGain.set(chatId, zeroGainRounds);
    if (zeroGainRounds >= 4) {
      // 4 chamadas sem ganho nenhum: desiste do histórico deste chat.
      if (chat.msgs?.msgLoadState) chat.msgs.msgLoadState.noEarlierMsgs = true;
      hydrationZeroGain.delete(chatId);
    }
  }

  return totalLoaded;
}

/**
 * Libera as mensagens hidratadas de UMA conversa após a exportação.
 *
 * O WhatsApp Web mantém as mensagens em DOIS lugares:
 *  1. `chat.msgs` — a collection da conversa;
 *  2. `MsgStore` — a collection GLOBAL com TODAS as MsgModel já hidratadas.
 *
 * Limpar só `chat.msgs` (primeira versão) não devolve a memória: o `MsgStore`
 * global continua referenciando os modelos, então exportar várias conversas
 * grandes acumulava tudo no renderer e derrubava a aba (Out of Memory /
 * página em branco). Por isso a liberação também remove do `MsgStore` global
 * as mensagens daquela conversa.
 *
 * Pula o chat ativo (visível) para nunca afetar a UI aberta. Segurança: só
 * reseta se nenhuma carga estiver em andamento; o WhatsApp recarrega do
 * IndexedDB quando o chat for aberto de novo.
 */
function releaseChatMsgs(chatId: string): { released: boolean; reason?: string; purgedFromGlobal?: number } {
  const chat = resolveChatModel(chatId);
  if (!chat) {
    return { released: false, reason: 'chat não encontrado no store' };
  }

  // Nunca mexer na conversa que o usuário está vendo agora.
  if (chat.active) {
    return { released: false, reason: 'chat ativo/visível; liberação ignorada' };
  }

  const state = chat.msgs?.msgLoadState;
  if (state?.isLoadingEarlierMsgs || state?.isLoadingRecentMsgs) {
    return { released: false, reason: 'carga de mensagens em andamento; liberação adiada' };
  }

  let purgedFromGlobal = 0;
  try {
    const globalStore = resolveWpp()?.whatsapp?.MsgStore;
    if (globalStore?.getModelsArray && globalStore.remove) {
      try {
        // Fonte primária: as REFERÊNCIAS dos modelos que o getMessages
        // retornou página a página (registramos em trackMsgModels). O
        // MsgStore global indexa por MsgKey, e o id serializado no store
        // difere do chatId @lid exportado — o match por string nunca casa
        // (log: purge=2 em chat com ~26k msgs, 760MB retidos até OOM).
        // Identidade é à prova de formato de id.
        const tracked = takeTrackedMsgModels(chatId) ?? new Set<unknown>();

        // Fonte secundária: modelos na collection do chat (mensagens já
        // visíveis anexadas pelo próprio WhatsApp).
        const chatModels = chat.msgs?.getModelsArray?.() ?? [];
        const chatModelSet = new Set<unknown>(chatModels);
        for (const m of chatModels) tracked.add(m);

        const models = globalStore.getModelsArray();
        if (Array.isArray(models)) {
          for (const m of models) {
            // Identidade (rastreados + collection) ou predicate por id
            // para modelos órfãos que nenhum dos dois cobriu.
            if (tracked.has(m) || messageBelongsToChat(m, chatId)) {
              globalStore.remove(m);
              purgedFromGlobal += 1;
            }
          }
        }
      } catch (err: unknown) {
        // Best-effort: se o store global não expõe a API esperada, seguimos
        // com o reset da collection do chat (efeito parcial, mas sem quebrar).
      }
    }

    // 1) Limpa a collection da conversa e o estado de carga, para que o
    // WhatsApp reidrata do IndexedDB sob demanda quando o chat for aberto.
    chat.msgs?.reset?.();
    state?.reset?.();

    // 3) Cache de blobs de mídia: o WhatsApp Web retém os blobs (imagem/
    // áudio/vídeo) das mensagens hidratadas em cache próprio, separado do
    // MsgStore. Sem esta purga, exportar centenas de chats acumula blobs
    // até estourar o heap (crash determinístico sempre no mesmo chat N).
    const mediaCacheCandidate = resolveWpp()?.whatsapp?.MediaBlobCache;
    // Cast nomeado: MediaBlobCache é estrutura interna do WA sem tipos
    // públicos; só duas assinaturas de método nos interessam (clear/remove).
    const mediaCache = mediaCacheCandidate as
      | { clear?: () => void; remove?: (m: unknown) => void }
      | undefined;
    if (mediaCache && typeof mediaCache.clear === 'function') {
      try {
        mediaCache.clear();
      } catch { /* best-effort */ }
    }

    return { released: true, purgedFromGlobal };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { released: false, reason: `falha ao resetar msgs: ${msg}`, purgedFromGlobal };
  }
}

/**
 * Espera o WhatsApp concluir cargas de mensagens em background.
 *
 * loadEarlierMsgs é ASSÍNCRONO por fora: a descompressão do lote roda em
 * task própria e só ANEXA as msgs ao MsgStore (e incrementa os contadores)
 * quando termina. Observado em log: heap salta 387MB→2198MB ENTRE o release
 * de um chat e o início do próximo — o release limpou o store antes da
 * descompressão pendente anexar ~1.8GB, que ficou retido no store global.
 * Sem quiescência, liberar cedo demais é inútil e a memória vaza chat a chat.
 *
 * Condição de saída: nenhum load em andamento E contagem de msgs estável
 * por N polls consecutivos (o anexo tardio muda a contagem). Teto de prazo.
 */
async function waitForStoreQuiesce(chatId: string, deadlineMs = 20000): Promise<void> {
  const startedAt = Date.now();
  let stablePolls = 0;
  let lastCount = -1;

  while (Date.now() - startedAt < deadlineMs) {
    const chat = resolveChatModel(chatId);
    const state = chat?.msgs?.msgLoadState;
    const count = chat ? countLoadedMsgs(chat) : 0;

    if (!state?.isLoadingEarlierMsgs && !state?.isLoadingRecentMsgs && count === lastCount) {
      stablePolls += 1;
      if (stablePolls >= 5) return; // 5 × 300ms estável: quiesceu
    } else {
      stablePolls = 0;
      lastCount = count;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
}

/**
 * Verifica se uma MsgModel do MsgStore global pertence a uma conversa.
 * Compara `id.remote` (o Wid do chat no MsgKey) e o `chatId` direto — evita
 * `toString()` do id inteiro ao varrer centenas de milhares de modelos.
 */
function messageBelongsToChat(msg: MsgModelLike, chatId: string): boolean {
  if (msg.chatId !== undefined && msg.chatId !== null && String(msg.chatId) === chatId) {
    return true;
  }
  const remote = msg.id?.remote;
  if (remote !== undefined && remote !== null) {
    // Wid serializado: "5511999998888@c.us" (pode ser number/string/objeto).
    if (String(remote) === chatId) return true;
  }
  return false;
}

// Verifica, via Store interno do WhatsApp, se a mensagem de texto recém-enviada
// foi aceita pelo servidor (ack >= 1), ficou pendente (ack = 0, relógio) ou
// FALHOU (ack < 0, exibido como "!" pelo próprio WhatsApp Web).
async function verifyLastSentStatus(
  to: string,
  content: string,
  timeoutMs = 8000
): Promise<{ status: 'sent' | 'failed' | 'pending' | 'not_found'; ack: number }> {
  const chatIds = Array.from(new Set([formatDestination(to), ...getDestinationVariants(to)]));
  const startedAt = Date.now();
  let lastAck = 0;
  let found = false;

  for (;;) {
    for (const chatId of chatIds) {
      try {
        const chatFn = getWppChat();
        if (typeof chatFn?.getMessages !== 'function') {
          return { status: 'not_found', ack: 0 };
        }
        const raw: unknown = await chatFn.getMessages(chatId, { count: 5 });
        if (!Array.isArray(raw)) continue;

        type StoredMsg = { fromMe?: boolean; body?: string; t?: number; ack?: number };
        const messages = raw.filter((m): m is StoredMsg =>
          typeof m === 'object' && m !== null
        );
        // A mensagem enviada por mim com o mesmo texto nos últimos 120s
        const sentMsg = [...messages].reverse().find(
          (msg) =>
            msg.fromMe === true &&
            msg.body === content &&
            typeof msg.t === 'number' &&
            Date.now() / 1000 - msg.t < 120
        );

        if (sentMsg) {
          found = true;
          const ack = typeof sentMsg.ack === 'number' ? sentMsg.ack : 0;
          lastAck = ack;
          if (ack >= 1) return { status: 'sent', ack };
          if (ack < 0) return { status: 'failed', ack };
        }
      } catch {
        // Chat ainda não indexado no Store — tenta a próxima variante
      }
    }

    if (Date.now() - startedAt >= timeoutMs) break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  return { status: found ? 'pending' : 'not_found', ack: lastAck };
}

// Envio resiliente que testa automaticamente as variações de 8 e 9 dígitos da Meta
async function dispatchWithFallback(to: string, content: string, options?: Record<string, unknown>): Promise<string> {
  const targets = getDestinationVariants(to);

  let lastError: Error | null = null;

  for (const target of targets) {
    try {

      // 1. Cria a conversa e abre na tela
      const chat = getWppChat();
      try {
        if (typeof chat?.find === 'function') {
          await chat.find(target);
        }
        if (typeof chat?.openChatBottom === 'function') {
          await chat.openChatBottom(target);
        }
      } catch (findErr) {
      }

      // 2. Envia a mensagem com criação garantida de chat
      const result: unknown = typeof chat?.sendTextMessage === 'function'
        ? await chat.sendTextMessage(target, content, {
            createChat: true,
            ...(options ?? {})
          })
        : undefined;

      if (result === undefined) {
        throw new Error(`WPP.chat.sendTextMessage indisponível (${getWppDiagnostics()})`);
      }

      return extractMessageId(result);

    } catch (err: unknown) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  throw lastError || new Error(`Não foi possível enviar para o número ${to}. Verifique se possui WhatsApp ativo.`);
}

/**
 * Extrai o `_serialized` id do retorno de envio do wa-js (`SendMessageReturn`).
 * Aceita `{ id: { _serialized } }`, `{ id: string }` ou a própria string.
 */
function extractMessageId(result: unknown): string {
  if (typeof result === 'string') return result;
  if (result && typeof result === 'object') {
    const idValue: unknown = Object.entries(result).find(([key]) => key === 'id')?.[1];
    if (idValue && typeof idValue === 'object') {
      const serialized: unknown = Object.entries(idValue).find(([key]) => key === '_serialized')?.[1];
      if (serialized !== undefined) return String(serialized);
    } else if (typeof idValue === 'string') {
      return idValue;
    }
  }
  return 'ok';
}

/**
 * Monta o conteúdo aceito por `WPP.chat.sendFileMessage`. O wa-js aceita um
 * `data:` URL, um Blob/File ou uma URL http(s). Quando o chamador envia base64
 * PURO (sem prefixo `data:`), montamos o `data:` URL com o mimetype informado.
 */
function buildMediaContent(content: string, mimetype?: string): string {
  const trimmed = content.trim();
  if (/^(data:|https?:|blob:)/i.test(trimmed)) {
    return trimmed;
  }
  const mime = mimetype && mimetype.trim() ? mimetype.trim() : 'application/octet-stream';
  return `data:${mime};base64,${trimmed}`;
}

// Envio de ARQUIVO com o mesmo fallback automático de 8/9 dígitos do texto.
async function dispatchFileWithFallback(payload: SendMediaPayload): Promise<string> {
  const targets = getDestinationVariants(payload.to);
  const content = buildMediaContent(payload.content, payload.mimetype);

  const options: Record<string, unknown> = { createChat: true };
  if (payload.filename) options.filename = payload.filename;
  if (payload.caption) options.caption = payload.caption;
  if (payload.mimetype) options.mimetype = payload.mimetype;
  if (payload.type) options.type = payload.type;
  if (payload.isPtt !== undefined) options.isPtt = payload.isPtt;
  Object.assign(options, payload.options ?? {});

  let lastError: Error | null = null;

  for (const target of targets) {
    try {
      // 1. Cria a conversa e abre na tela (sem reload)
      const chat = getWppChat();
      try {
        if (typeof chat?.find === 'function') {
          await chat.find(target);
        }
        if (typeof chat?.openChatBottom === 'function') {
          await chat.openChatBottom(target);
        }
      } catch { /* abertura é best-effort; o envio cria o chat via createChat */ }

      // 2. Envia o arquivo
      const result: unknown = typeof chat?.sendFileMessage === 'function'
        ? await chat.sendFileMessage(target, content, options)
        : undefined;

      if (result === undefined) {
        throw new Error(`WPP.chat.sendFileMessage indisponível (${getWppDiagnostics()})`);
      }

      return extractMessageId(result);
    } catch (err: unknown) {
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  throw lastError || new Error(`Não foi possível enviar o anexo para ${payload.to}. Verifique se possui WhatsApp ativo.`);
}

function sanitizeMessage(raw: unknown): InboundMessageEvent {
  const record = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  
  const rawId = record.id;
  const id = typeof rawId === 'object' && rawId !== null && '_serialized' in rawId
    ? String((rawId as Record<string, unknown>)._serialized)
    : String(rawId ?? '');

  const rawFrom = record.from;
  const from = typeof rawFrom === 'object' && rawFrom !== null && '_serialized' in rawFrom
    ? String((rawFrom as Record<string, unknown>)._serialized)
    : String(rawFrom ?? '');

  const rawTo = record.to;
  const to = typeof rawTo === 'object' && rawTo !== null && '_serialized' in rawTo
    ? String((rawTo as Record<string, unknown>)._serialized)
    : String(rawTo ?? '');

  const rawChatId = record.chatId;
  const chatId = typeof rawChatId === 'object' && rawChatId !== null && '_serialized' in rawChatId
    ? String((rawChatId as Record<string, unknown>)._serialized)
    : String(rawChatId ?? (from.endsWith('@g.us') ? from : (record.fromMe ? to : from)));

  const timestamp = typeof record.t === 'number' ? record.t : Math.floor(Date.now() / 1000);
  const fromMe = Boolean(record.fromMe || (rawId && typeof rawId === 'object' && 'fromMe' in rawId && (rawId as Record<string, unknown>).fromMe));
  const isGroup = Boolean(record.isGroup || from.endsWith('@g.us') || chatId.endsWith('@g.us'));

  let quotedMsgId: string | undefined;
  let quotedMsgBody: string | undefined;

  if (record.quotedMsgObj && typeof record.quotedMsgObj === 'object') {
    const qObj = record.quotedMsgObj as Record<string, unknown>;
    const qId = qObj.id;
    quotedMsgId = typeof qId === 'object' && qId !== null && '_serialized' in qId
      ? String((qId as Record<string, unknown>)._serialized)
      : String(qId ?? '');
    quotedMsgBody = typeof qObj.body === 'string' ? qObj.body : undefined;
  } else if (record.quotedStanzaID) {
    quotedMsgId = String(record.quotedStanzaID);
  }

  const rawSender = record.sender && typeof record.sender === 'object' ? (record.sender as Record<string, unknown>) : null;
  const senderName = typeof record.notifyName === 'string'
    ? record.notifyName
    : (rawSender && typeof rawSender.name === 'string' ? rawSender.name : '');

  const body = typeof record.body === 'string'
    ? record.body
    : (typeof record.caption === 'string' ? record.caption : '');

  const hasMedia = Boolean(
    record.hasMedia ||
    record.mimetype ||
    record.type === 'image' ||
    record.type === 'video' ||
    record.type === 'audio' ||
    record.type === 'document'
  );

  return {
    id,
    chatId: chatId || from,
    from,
    to,
    body,
    type: typeof record.type === 'string' ? record.type : 'chat',
    timestamp,
    datetime: new Date(timestamp * 1000).toISOString(),
    fromMe,
    isGroup,
    senderName,
    hasMedia,
    quotedMsgId,
    quotedMsgBody
  };
}

function postToIsolated(type: string, payload: unknown, correlationId?: string, error?: string): void {
  const packet: MessageProtocol = {
    source: 'WA_BRIDGE_MAIN',
    type,
    correlationId,
    payload,
    error
  };
  window.postMessage(packet, '*');
}

async function initWA(): Promise<void> {
  try {
    await ensureWebpackReady();

    const wpp = resolveWpp();
    if (!wpp) {
      throw new Error('window.WPP indisponível — o wa-js não executou (incompatível ou bloqueado).');
    }
    const conn = wpp.conn;

    postToIsolated('WPP_INITIALIZED', {
      ready: true,
      authenticated: typeof conn?.isRegistered === 'function' ? conn.isRegistered() : true,
      myId: typeof conn?.getMyUserId === 'function' ? conn.getMyUserId() : null
    });

    wpp.on?.('conn.main_ready', () => {
      postToIsolated('WPP_READY', {
        authenticated: typeof conn?.isRegistered === 'function' ? conn.isRegistered() : true,
        myId: typeof conn?.getMyUserId === 'function' ? conn.getMyUserId() : null
      });
    });

    wpp.on?.('conn.authenticated', () => {
      postToIsolated('WPP_AUTH_STATE', {
        authenticated: true,
        myId: typeof conn?.getMyUserId === 'function' ? conn.getMyUserId() : null
      });
    });

    wpp.on?.('conn.logout', () => {
      postToIsolated('WPP_AUTH_STATE', { authenticated: false });
    });

    wpp.on?.('chat.new_message', (rawMsg: unknown) => {
      try {
        const sanitized = sanitizeMessage(rawMsg);
        postToIsolated('WPP_NEW_MESSAGE', sanitized);
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        console.error('[WA-Bridge-Main] Error handling new_message:', message);
      }
    });

  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('[WA-Bridge-Main] Initialization error:', message);
    postToIsolated('WPP_INIT_ERROR', { error: message });
  }
}

function boot(): void {
  window.addEventListener('message', async (event: MessageEvent<MessageProtocol>) => {
  if (!event.data || event.data.source !== 'WA_BRIDGE_ISOLATED') {
    return;
  }

  const { type, payload, correlationId } = event.data;

  // Garante prontidão do Webpack antes de comandos de chat
  await ensureWebpackReady();

  try {
    switch (type) {
      case 'WPP_GET_STATUS': {
        const wpp = resolveWpp();
        const flags = wpp ? getLoaderFlags(wpp) : undefined;
        const isReady = Boolean(flags?.isReady);
        const conn = wpp?.conn;
        const isAuthenticated = isReady && typeof conn?.isRegistered === 'function' ? conn.isRegistered() : true;
        const myId = isAuthenticated && typeof conn?.getMyUserId === 'function' ? conn.getMyUserId() : null;

        postToIsolated('WPP_STATUS_RESULT', {
          isReady,
          isAuthenticated,
          myId
        }, correlationId);
        break;
      }

      case 'WPP_OPEN_CHAT': {
        const p = payload as { to?: string } | undefined;
        if (!p || !p.to) {
          throw new Error('Parâmetro "to" é obrigatório');
        }
        const targets = getDestinationVariants(p.to);
        let opened = false;
        let activeChatId = '';

        for (const target of targets) {
          try {
            const chat = getWppChat();
            if (chat) {
              if (typeof chat.find === 'function') {
                await chat.find(target);
              }
              if (typeof chat.openChatBottom === 'function') {
                opened = Boolean(await chat.openChatBottom(target));
              }
              if (opened) {
                activeChatId = target;
                break;
              }
            }
          } catch {}
        }

        postToIsolated('WPP_OPEN_CHAT_RESULT', { success: opened, activeChatId, target: targets[0] }, correlationId);
        break;
      }

      case 'WPP_SEND_TEXT': {
        const p = payload as SendTextPayload | undefined;
        if (!p || !p.to || !p.content) {
          throw new Error('Parâmetros "to" e "content" são obrigatórios');
        }

        if (typeof getWppChat()?.sendTextMessage !== 'function') {
          const sendReady = await waitForSendModule(6000);
          if (!sendReady) {
            throw new Error(
              `Módulos de envio do WhatsApp Web indisponíveis (${getWppDiagnostics()}). ` +
              `Recarregue a extensão e a página do WhatsApp Web; se persistir, o wa-js pode estar incompatível com a versão atual do WhatsApp Web.`
            );
          }
        }

        // Despacha com fallback automático de 8/9 dígitos
        const messageId = await dispatchWithFallback(p.to, p.content, p.options);

        // Confirma que o servidor do WhatsApp aceitou o envio (detecta "!")
        const verification = await verifyLastSentStatus(p.to, p.content);
        if (verification.status === 'failed') {
          throw new Error(
            `O WhatsApp Web RECUSOU o envio para ${p.to} (ack=${verification.ack}, falha exibida como "!" na conversa). ` +
            `Isso geralmente indica: conexão instável/desconectada do WhatsApp Web, versão desatualizada ou restrição da conta. ` +
            `Verifique o WhatsApp Web na tela.`
          );
        }

        postToIsolated('WPP_SEND_TEXT_RESULT', { success: true, messageId, target: p.to }, correlationId);
        break;
      }

      case 'WPP_SEND_MEDIA': {
        const p = payload as SendMediaPayload | undefined;
        if (!p || !p.to || !p.content) {
          throw new Error('Parâmetros "to" e "content" são obrigatórios para enviar anexo');
        }

        if (typeof getWppChat()?.sendFileMessage !== 'function') {
          const fileReady = await waitForFileModule(6000);
          if (!fileReady) {
            throw new Error(
              `Módulo de envio de arquivos do WhatsApp Web indisponível (${getWppDiagnostics()}). ` +
              `Recarregue a extensão e a página do WhatsApp Web; se persistir, o wa-js pode estar incompatível com a versão atual do WhatsApp Web.`
            );
          }
        }

        // Despacha com fallback automático de 8/9 dígitos
        const messageId = await dispatchFileWithFallback(p);

        postToIsolated('WPP_SEND_MEDIA_RESULT', { success: true, messageId, target: p.to }, correlationId);
        break;
      }

      case 'WPP_VERIFY_SEND': {
        const p = payload as { to?: string; content?: string } | undefined;
        if (!p || !p.to || !p.content) {
          throw new Error('Parâmetros "to" e "content" são obrigatórios');
        }
        const verification = await verifyLastSentStatus(p.to, p.content);
        postToIsolated('WPP_VERIFY_SEND_RESULT', verification, correlationId);
        break;
      }

      case 'WPP_SIMULATE_TYPING': {
        const p = payload as SimulateTypingPayload | undefined;
        if (!p || !p.to) {
          throw new Error('Parâmetro "to" é obrigatório');
        }
        const target = formatDestination(p.to);
        const duration = Math.max(500, Number(p.durationMs) || 2000);
        const chat = getWppChat();
        if (typeof chat?.markIsComposing === 'function') {
          await chat.markIsComposing(target, duration);
        }
        postToIsolated('WPP_SIMULATE_TYPING_RESULT', { success: true, durationMs: duration }, correlationId);
        break;
      }

      case 'WPP_GET_CHATS': {
        const chat = getWppChat();
        if (typeof chat?.list !== 'function') {
          throw new Error(`WPP.chat.list indisponível (${getWppDiagnostics()})`);
        }
        const rawChats: unknown = await chat.list();
        const chats: ChatSummary[] = (Array.isArray(rawChats) ? rawChats : []).map((chatItem: unknown) => {
          const c = (chatItem && typeof chatItem === 'object' ? chatItem : {}) as Record<string, unknown>;
          const rawId = c.id;
          const id = typeof rawId === 'object' && rawId !== null && '_serialized' in rawId
            ? String((rawId as Record<string, unknown>)._serialized)
            : String(rawId ?? '');
          const isGroup = Boolean(c.isGroup || id.endsWith('@g.us'));
          
          let name = typeof c.name === 'string' ? c.name : '';
          if (!name && typeof c.formattedTitle === 'string') {
            name = c.formattedTitle;
          }
          if (!name && c.contact && typeof c.contact === 'object') {
            const contactObj = c.contact as Record<string, unknown>;
            if (typeof contactObj.name === 'string') {
              name = contactObj.name;
            }
          }
          if (!name) {
            name = id.split('@')[0] || 'Desconhecido';
          }

          const unreadCount = Number(c.unreadCount) || 0;
          const timestamp = Number(c.t) || Math.floor(Date.now() / 1000);
          
          let lastMessage = '';
          if (c.lastReceivedKey && typeof c.lastReceivedKey === 'object') {
            const lk = c.lastReceivedKey as Record<string, unknown>;
            lastMessage = typeof lk._serialized === 'string' ? lk._serialized : '';
          }

          return { id, name, isGroup, unreadCount, timestamp, lastMessage };
        });

        chats.sort((a, b) => b.timestamp - a.timestamp);
        postToIsolated('WPP_GET_CHATS_RESULT', { chats }, correlationId);
        break;
      }

      case 'WPP_GET_MESSAGES': {
        const p = payload as GetMessagesPayload | undefined;
        if (!p || !p.chatId) {
          throw new Error('chatId é obrigatório para buscar mensagens');
        }

        // NOTA (2026-10): o caminho IDB (getMessagesFromRowId) foi REMOVIDO
        // deste handler. Evidência: os rows crus não contêm o body em texto —
        // o conteúdo vive em msgRowOpaqueData, blob CRIPTOGRAFADO
        // ({_data, iv, _keyId, _scheme}) sem chave acessível ao injected.
        // Ler por aqui devolvia mensagens com body: "". O caminho memória
        // (WPP.chat.getMessages → MsgStore decifrado pela própria aba) é a
        // única fonte de conteúdo e segue com as contramedidas de memória
        // (pressão de heap, hidratação limitada, WPP_RELEASE_CHAT por chat).

        // CAMINHO ÚNICO — WPP.chat.getMessages (retém memória; ver acima).
        // Mantém o sinal de pressão para o background recarregar a aba.
        const memNow = performance.memory;
        const heapPct = memNow && memNow.jsHeapSizeLimit > 0
          ? memNow.usedJSHeapSize / memNow.jsHeapSizeLimit
          : 0;
        // C: threshold 60% (era 25%). O release por chat devolve a memória
        // no fim de cada conversa; com 25% cada hidratação média disparava
        // reload (~40s+ de readiness cada) e a exportação ficava inviável.
        // 60% mantém a proteção OOM sem reloads em rajada.
        if (heapPct > 0.6) {
          postToIsolated(
            'WPP_GET_MESSAGES_RESULT',
            { chatId: p.chatId, memoryPressure: true, heapPct },
            correlationId
          );
          break;
        }
        // A: pageSize 100 — alinhado ao pedido do exporter (era 25, forçando
        // 4 round-trips IPC por página).
        const pageSize = heapPct > 0.5 ? 50 : 100;
        const chat = getWppChat();
        const getMessagesFn = chat?.getMessages?.bind(chat);
        if (typeof getMessagesFn !== 'function') {
          throw new Error(`WPP.chat.getMessages indisponível (${getWppDiagnostics()})`);
        }

        const fetchPage = async (): Promise<unknown> =>
          getMessagesFn(p.chatId, {
            count: pageSize,
            direction: 'before',
            id: p.before
          });

        const pageLen = (v: unknown): number => (Array.isArray(v) ? v.length : 0);

        // B: HIDRATAÇÃO EM MASSA (uma vez por chat) — hydrateEarlierMsgs
        // carrega o histórico disponível em lotes; rodá-lo a cada página
        // tornava a exportação O(n²) (cada página re-invocava rounds de
        // loadEarlierMsgs + esperas). Aqui: UM hidrate longo no 1º request
        // do chat (sem âncora); páginas seguintes saem do store já em
        // memória, sem hidratação por página (só quando esgotar o store).
        if (!p.before) {
          await hydrateEarlierMsgs(p.chatId, 30, 45_000);
        }

        let rawMsgs: unknown = await fetchPage();
        trackMsgModels(p.chatId, rawMsgs);

        // Store ainda insuficiente (hidratação em massa cortada por prazo ou
        // conversa enorme): complementa com teto CURTO (2 rodadas, 8s) — o
        // hydrate em massa já fez o trabalho pesado; aqui é só acabamento.
        const hydrationDeadline = Date.now() + 8000;
        let rounds = 0;
        while (pageLen(rawMsgs) < pageSize && rounds < 2 && Date.now() < hydrationDeadline) {
          rounds += 1;
          const hydrated = await hydrateEarlierMsgs(p.chatId);
          if (hydrated <= 0) break; // sem histórico restante ou API indisponível
          rawMsgs = await fetchPage();
          trackMsgModels(p.chatId, rawMsgs);
        }

        const messages = (Array.isArray(rawMsgs) ? rawMsgs : []).map(sanitizeMessage);

        // Estado do fim de histórico: o WhatsApp marca
        // `msgLoadState.noEarlierMsgs` quando não sobra nada antigo para
        // carregar. O exporter usa isso para diferenciar "conversa esgotada"
        // de "hidratação falhou" e decidir se tenta de novo.
        const hydratedChat = resolveChatModel(p.chatId);
        const exhausted = Boolean(hydratedChat?.msgs?.msgLoadState?.noEarlierMsgs);

        postToIsolated(
          'WPP_GET_MESSAGES_RESULT',
          { chatId: p.chatId, messages, exhausted },
          correlationId
        );
        break;
      }

      // Exportação em STREAM: varre o IDB (rowId) UMA única vez e envia
      // batches por chat ao isolated → background, que faz append NDJSON no
      // OPFS. O injected NÃO acumula nada: cada batch sai imediatamente.
      // O background sinaliza cancelamento via payload.cancelCheck.
      case 'WPP_EXPORT_STREAM': {
        const sp = payload as { batchSize?: number; cancelled?: () => boolean } | undefined;
        const batchSize = sp?.batchSize ?? 500;
        let batchChatId = '';
        let batch: unknown[] = [];
        const chatsInScan = new Set<string>();

        // IMPORTANTE: batches são fire-and-forget SEM correlationId — se
        // carregassem o id do request, o listener do isolated resolveria o
        // pending do WPP_EXPORT_STREAM com o 1º batch (log SW: "1º batch
        // recebido" → "Varredura concluída: 1 batches, 0 conversas"), a run
        // acabaria cedo e os batches seguintes seriam descartados como
        // "sem run ativa". Somente o DONE carrega o correlationId.
        let batchCount = 0;
        const sendBatch = (chatId: string, messages: unknown[]): void => {
          batchCount += 1;
          postToIsolated('WPP_EXPORT_STREAM_BATCH', { chatId, messages });
        };

        const result = await scanIdbWithSink(
          (chatId, flatRow) => {
            if (sp?.cancelled?.()) throw new Error('EXPORT_CANCELLED');
            chatsInScan.add(chatId);
            if (chatId !== batchChatId) {
              // Troca de chat: descarrega o batch pendente (fire-and-forget,
              // memória O(batch)).
              if (batch.length > 0) {
                const pending = batch;
                const pendingChat = batchChatId;
                batch = [];
                sendBatch(pendingChat, pending.map(sanitizeMessage));
              }
              batchChatId = chatId;
            }
            batch.push(flatRow);
            if (batch.length >= batchSize) {
              const pending = batch;
              batch = [];
              sendBatch(batchChatId, pending.map(sanitizeMessage));
            }
          },
          { scanLimit: 500, maxScans: 40000 }
        );

        // Resto do último batch.
        if (batch.length > 0) {
          sendBatch(batchChatId, batch.map(sanitizeMessage));
          batch = [];
        }

        postToIsolated(
          'WPP_EXPORT_STREAM_DONE',
          { scanned: result.scanned, chats: chatsInScan.size, batches: batchCount },
          correlationId
        );
        break;
      }

      // Libera as mensagens hidratadas de uma conversa já exportada. Sem
      // isso, o MsgStore mantém o histórico inteiro de cada chat na memória
      // do renderer e a aba do WhatsApp estoura (Out of Memory) em contas
      // com histórico grande. Best-effort: nunca falha a exportação.
      case 'WPP_RELEASE_CHAT': {
        const p = payload as { chatId?: string } | undefined;
        if (!p || !p.chatId) {
          throw new Error('chatId é obrigatório para liberar mensagens');
        }

        // Espera cargas em background do próprio WhatsApp terminarem antes
        // de limpar: loadEarlierMsgs anexa as msgs ao store ASYNC; limpar
        // antes faz o anexo tardio (até ~1.8GB observado) ficar retido no
        // MsgStore global até o fim da exportação (salto 387MB→2198MB no
        // log entre release e o próximo chat).
        const chatId: string = p.chatId;
        await waitForStoreQuiesce(chatId);
        const result = releaseChatMsgs(chatId);

        postToIsolated('WPP_RELEASE_CHAT_RESULT', { chatId: p.chatId, ...result }, correlationId);
        break;
      }

      default:
    }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[WA-Bridge-Main] Error executing ${type}:`, message);
      postToIsolated(`${type}_ERROR`, null, correlationId, message);
    }
  });

  initWA();
}
