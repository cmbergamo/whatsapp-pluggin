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

if (window.__WA_BRIDGE_MAIN_LOADED__) {
  console.warn('[WA-Bridge-Main] Já inicializado; abortando re-injeção.');
} else {
  window.__WA_BRIDGE_MAIN_LOADED__ = true;
  // Banner de versão na PRIMEIRA linha: garante que o build carregado na aba
  // é o mais recente (vs. dist stale após reload parcial da extensão).
  console.info('[WA-Bridge] v1.0.1 (build ' + new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC)');
  boot();
}

console.log('[WA-Bridge-Main] Content script injected in MAIN world.');

interface SendTextPayload {
  to: string;
  content: string;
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

function getWppDiagnostics(): string {
  const wpp = resolveWpp();
  if (!wpp) return 'window.WPP=undefined (wa-js não carregou)';
  const flags = getLoaderFlags(wpp);
  const chat = getWppChat();
  const chatState = chat === undefined ? 'undefined' : chat === null ? 'null' : typeof chat;
  const fnState = chat ? typeof chat.sendTextMessage : 'n/a';
  const wp = `isInjected=${String(flags.isInjected)}, isReady=${String(flags.isReady)}, isFullReady=${String(flags.isFullReady)}`;
  return `window.WPP=presente, WPP.chat=${chatState}, sendTextMessage=${fnState}, loader(${wp}), wa-js ${wpp.version ?? '?'} (suporta WhatsApp Web ${wpp.supportedWhatsappWeb ?? '?'})`;
}

// ---------------------------------------------------------------------------
// Telemetria de memória do renderer (diagnóstico de Out of Memory)
// ---------------------------------------------------------------------------
// `performance.memory` é Chromium-only e não-standard, mas é a única forma de
// observar o heap JS da aba (COOP/COEP impede medir de fora).
//
// Estratégia em 3 camadas (em vez de snapshots soltos):
//   1. `logSample`   — snapshot em um marco qualquer, com Δ vs. o marco
//                      anterior. Revela ONDE a memória deu salto entre fases
//                      (ex.: entre o release de um chat e o início do outro).
//   2. `traceAsync`  — envolve um método inteiro: loga amostra na ENTRADA,
//                      na SAÍDA e o Δ do escopo. Se o Δ é positivo acima do
//                      limiar, agenda uma checagem 5s depois: se o heap não
//                      caiu (GC já teve chance de rodar), os recursos
//                      alocados pelo método ficaram RETIDOS — o método que
//                      não encerrou o que alocou é exatamente o label logado.
//   3. Round-by-round — dentro dos loops caros (hidratação), amostra por
//                      iteração para isolar a chamada exata que inflou.
//
// Interpretação do log [WA-Bridge-Mem]:
//   Δ positivo grande na saída + aviso de RETENÇÃO 5s depois → vazamento
//   localizado no método do label. Δ positivo que volta ao normal nos 5s →
//   apenas lixo pendente de GC (benigno). Δ entre marcos → salto entre fases.

interface PerfMemory {
  usedJSHeapSize: number;
  totalJSHeapSize: number;
  jsHeapSizeLimit: number;
}

// Chromium-only, não-standard (sem tipo no lib.dom): declaramos aqui.
declare global {
  interface Performance {
    memory?: PerfMemory;
  }
}

/** Salto entre marcos consecutivos que merece destaque no log (MB). */
const HEAP_JUMP_WARN_MB = 15;
/** Δ de saída de escopo acima do qual é tratado como suspeito (MB). */
const HEAP_SCOPE_WARN_MB = 10;
/** Espera pós-saída para confirmar retenção (dá tempo de um GC rodar). */
const HEAP_RETENTION_CHECK_MS = 5000;

interface HeapSample {
  /** epoch ms da amostra */
  t: number;
  /** heap usado (MB) */
  used: number;
  /** heap alocado (MB) */
  total: number;
  /** limite do renderer (MB) */
  limit: number;
}

let lastSample: HeapSample | undefined;

function sampleHeap(): HeapSample | undefined {
  const mem = performance.memory;
  if (!mem) return undefined; // Firefox/Safari: sem telemetria
  return {
    t: Date.now(),
    used: mem.usedJSHeapSize / 1048576,
    total: mem.totalJSHeapSize / 1048576,
    limit: mem.jsHeapSizeLimit / 1048576
  };
}

function fmtSample(s: HeapSample): string {
  const pct = s.limit > 0 ? Math.round((s.used / s.limit) * 100) : 0;
  return `usado=${s.used.toFixed(1)}MB, alocado=${s.total.toFixed(1)}MB, limite=${s.limit.toFixed(1)}MB (${pct}%)`;
}

function fmtDelta(delta: number): string {
  return `${delta >= 0 ? '+' : ''}${delta.toFixed(1)}MB`;
}

/**
 * Loga um snapshot de heap como marco, comparando com o marco anterior.
 * Um Δ positivo grande aqui = a fase entre os dois marcos alocou e manteve.
 *
 * Modo silencioso: marcos com Δ trivial (investigação anterior provou
 * hidratação/quiescência limpos) não geram linha — só amostras com Δ acima
 * de HEAP_QUIET_DELTA_MB ou o primeiro marco da sessão são impressas. Assim
 * o log da exportação fica restrito a onde há movimento de memória real.
 * Para forçar a impressão (marcos de fase importantes), use logSampleForce.
 */
const HEAP_QUIET_DELTA_MB = 3;

function logSample(label: string, chatId?: string, sample?: HeapSample): HeapSample | undefined {
  return logSampleImpl(label, chatId, false, sample);
}

function logSampleForce(label: string, chatId?: string, sample?: HeapSample): HeapSample | undefined {
  return logSampleImpl(label, chatId, true, sample);
}

function logSampleImpl(
  label: string,
  chatId: string | undefined,
  force: boolean,
  sample?: HeapSample
): HeapSample | undefined {
  const s = sample ?? sampleHeap();
  if (!s) return undefined;

  const scope = chatId ? ` [${chatId.slice(0, 20)}]` : '';
  const prev = lastSample;
  const delta = prev ? s.used - prev.used : Number.POSITIVE_INFINITY;
  lastSample = s;

  if (!force && prev && Math.abs(delta) <= HEAP_QUIET_DELTA_MB) {
    return s; // Δ trivial: não polui o log (mantém lastSample atualizado)
  }

  if (prev) {
    const gap = ((s.t - prev.t) / 1000).toFixed(1);
    const flag = delta > HEAP_JUMP_WARN_MB ? '  ⚠ SALTO' : '';
    console.info(
      `[WA-Bridge-Mem] ${label}${scope}: ${fmtSample(s)} | Δ desde "${gap}s atrás"=${fmtDelta(delta)}${flag}`
    );
    if (delta > HEAP_JUMP_WARN_MB) {
      console.warn(
        `[WA-Bridge-Mem] ⚠ Salto de ${fmtDelta(delta)} entre "${label}" e o marco anterior — ` +
          'a fase intermediária alocou e não devolveu.'
      );
    }
  } else {
    console.info(`[WA-Bridge-Mem] ${label}${scope}: ${fmtSample(s)}`);
  }
  return s;
}

/**
 * Envolve um método assíncrono com medição de memória na entrada e na saída.
 * Na saída, calcula o Δ do escopo; se ficou memória presa, agenda checagem
 * de retenção: passado o prazo (com chance de GC), se o heap segue acima da
 * ENTRADA, o método é denunciado como detentor dos recursos alocados.
 */
async function traceAsync<T>(
  label: string,
  chatId: string | undefined,
  fn: () => Promise<T>
): Promise<T> {
  const enter = sampleHeap();
  const startedAt = Date.now();
  try {
    return await fn();
  } finally {
    const exit = sampleHeap();
    if (enter && exit) {
      const delta = exit.used - enter.used;
      const ms = Date.now() - startedAt;
      // Modo silencioso: investigação anterior mostrou que a esmagadora
      // maioria das chamadas é Δ≈0; imprimir cada ENTRADA/SAÍDA gera dezenas
      // de milhares de linhas sem sinal. Só imprimimos escopos com Δ
      // suspeito (acima do limiar) ou que devolveram memória relevante.
      if (Math.abs(delta) > HEAP_SCOPE_WARN_MB) {
        const verdict = delta > HEAP_SCOPE_WARN_MB ? '⚠ memória PRESA no escopo' : '✓ liberou memória';
        console.info(
          `[WA-Bridge-Mem] ${label}${chatId ? ` [${chatId.slice(0, 20)}]` : ''}: ` +
            `Δ escopo=${fmtDelta(delta)} em ${(ms / 1000).toFixed(1)}s → ${verdict}` +
            ` (entrada=${fmtSample(enter)}; saída=${fmtSample(exit)})`
        );
        lastSample = exit;
      }
      if (delta > HEAP_SCOPE_WARN_MB) {
        // Checagem diferida: usadoJSHeapSize inclui lixo ainda não coletado.
        // Se após o prazo o heap segue acima da entrada, não é lixo — é
        // referência viva: o método não encerrou o que alocou.
        window.setTimeout(() => {
          const later = sampleHeap();
          if (!later) return;
          const retained = later.used - enter.used;
          if (retained > HEAP_SCOPE_WARN_MB) {
            console.warn(
              `[WA-Bridge-Mem] ⚠ RETENÇÃO confirmada em "${label}"` +
                `${chatId ? ` [${chatId.slice(0, 20)}]` : ''}: ` +
                `${fmtDelta(retained)} acima da entrada mesmo ${Math.round(HEAP_RETENTION_CHECK_MS / 1000)}s após o fim ` +
                '(GC já teve chance de rodar). Método que não liberou os recursos alocados.'
            );
            logSample('checagem de retenção', chatId, later);
          }
        }, HEAP_RETENTION_CHECK_MS);
      }
    }
  }
}

/** Variante síncrona de traceAsync (mesma política silenciosa). */
function traceSync<T>(label: string, chatId: string | undefined, fn: () => T): T {
  const enter = sampleHeap();
  try {
    return fn();
  } finally {
    const exit = sampleHeap();
    if (enter && exit) {
      const delta = exit.used - enter.used;
      if (Math.abs(delta) > HEAP_SCOPE_WARN_MB) {
        console.info(
          `[WA-Bridge-Mem] ${label}${chatId ? ` [${chatId.slice(0, 20)}]` : ''}: ` +
            `Δ escopo=${fmtDelta(delta)} (entrada=${fmtSample(enter)}; saída=${fmtSample(exit)})`
        );
        lastSample = exit;
      }
    }
  }
}

// Console helper para medições manuais durante a investigação:
// __WA_MEM.agora()  → snapshot imediato
// __WA_MEM.marco("label") → loga marco com Δ vs. anterior
declare global {
  interface Window {
    __WA_MEM?: {
      agora: () => HeapSample | undefined;
      marco: (label: string) => void;
    };
  }
}
window.__WA_MEM = {
  agora: sampleHeap,
  marco: (label: string) => void logSample(label)
};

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
/** Amostra do shape do row cru já logada nesta sessão. */
let idbShapeLogged = false;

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
      console.info(`[WA-Bridge-Stream] scan ${scan}: fim (0 rows em minRowId=${minRowId})`);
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
    if (scan < 5 || scan % 100 === 0) {
      console.info(
        `[WA-Bridge-Stream] scan ${scan}: ${rows.length} rows lidos, ${matched} com chatId, ` +
          `minRowId=${minRowId}→${lastRowId}, total=${scanned}`
      );
    }
    options.onProgress?.(lastRowId, scanned);
    if (lastRowId <= minRowId) {
      console.info(`[WA-Bridge-Stream] scan ${scan}: sem progresso (lastRowId=${lastRowId} ≤ minRowId=${minRowId}), encerrando`);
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
  // Diagnóstico de shape: o row cru do IDB deve ter os campos que
  // sanitizeMessage lê (body, t, fromMe...). Na primeira row da sessão,
  // logamos as keys e uma amostra dos valores — se `body` vier vazio nos
  // arquivos exportados, o dado real vive em outro campo (ex.: row.msg
  // protobuf) e o mapeamento precisa ser ajustado com evidência.
  if (!idbShapeLogged) {
    idbShapeLogged = true;
    // Preview recursivo (2 níveis) para revelar texto em subobjetos protobuf
    // ex.: msg.textMessage.conversation = "olá".
    const previewVal = (v: unknown, depth = 0): string => {
      if (v === null || v === undefined) return String(v);
      if (typeof v === 'object') {
        if (depth >= 2) return '{…}';
        const o = v as Record<string, unknown>;
        const entries = Object.keys(o).slice(0, 12)
          .map((k) => `${k}: ${previewVal(o[k], depth + 1)}`);
        return `{${entries.join(', ')}}`;
      }
      const str = String(v);
      return JSON.stringify(str.length > 80 ? `${str.slice(0, 80)}…` : str);
    };
    const dumpRow = (label: string, row: Record<string, unknown>): void => {
      console.info(`[WA-Bridge-Main] IDB ${label}: keys=`, Object.keys(row).join(','));
      for (const k of ['id', 'chatId', 'remote', 't', 'body', 'caption', 'type', 'subtype',
        'fromMe', 'from', 'to', 'notifyName', 'msg', 'quotedMsgObj', 'isVcardOverMmsDocument']) {
        if (k in row) console.info(`[WA-Bridge-Main]   row.${k} =`, previewVal(row[k]));
      }
      const msg = row.msg;
      if (msg && typeof msg === 'object') {
        const m = msg as Record<string, unknown>;
        console.info(`[WA-Bridge-Main]   msg.keys=`, Object.keys(m).join(','));
        for (const k of Object.keys(m).slice(0, 40)) {
          console.info(`[WA-Bridge-Main]   msg.${k} =`, previewVal(m[k]));
        }
      } else {
        console.info('[WA-Bridge-Main]   (row sem subobjeto msg)');
      }
    };
    try {
      // 1) Primeira row do banco: dump completo (row nível + msg 1 nível).
      const probe = await getRows({ minRowId: 0, limit: 1 });
      const sample = Array.isArray(probe) ? probe[0] : undefined;
      if (sample && typeof sample === 'object') {
        dumpRow('row cru (amostra #1)', sample as Record<string, unknown>);
      }

      // 2) Contraprova + prova do override: varre até 200 rows procurando
      //    (a) primeira row com row.body preenchido e
      //    (b) primeira row com row.body vazio MAS msg.body preenchido —
      //    se (b) existir, idbFlattenRow ({...msg, ...row}) está descartando
      //    o texto, porque o row.body vazio sobrescreve o msg.body.
      let foundFilled = false;
      let foundOverride = false;
      let minRowId = 0;
      for (let scan = 0; scan < 4 && (!foundFilled || !foundOverride); scan++) {
        const rows = await getRows({ minRowId, limit: 50 });
        if (!Array.isArray(rows) || rows.length === 0) break;
        for (const r0 of rows) {
          const row = (r0 && typeof r0 === 'object' ? r0 : {}) as Record<string, unknown>;
          const rowBody = typeof row.body === 'string' ? row.body : undefined;
          const msgObj = row.msg && typeof row.msg === 'object'
            ? (row.msg as Record<string, unknown>)
            : undefined;
          const msgBody = msgObj && typeof msgObj.body === 'string' ? msgObj.body : undefined;
          if (!foundFilled && rowBody && rowBody.length > 0) {
            dumpRow('row com body preenchido (contraprova)', row);
            foundFilled = true;
          }
          if (!foundOverride && (!rowBody || rowBody === '') && msgBody && msgBody.length > 0) {
            dumpRow('row.body vazio mas msg.body preenchido (PROVA do override no idbFlattenRow)', row);
            foundOverride = true;
          }
          if (foundFilled && foundOverride) break;
        }
        const last = rows[rows.length - 1];
        const lastRowId = idbExtractRowId(last);
        if (typeof lastRowId !== 'number' || lastRowId <= minRowId) break;
        minRowId = lastRowId;
      }
      console.info(
        `[WA-Bridge-Main] Probe shape: row.body preenchido=${foundFilled}, ` +
        `override msg.body→row.body vazio=${foundOverride}`
      );
    } catch (err: unknown) {
      console.warn('[WA-Bridge-Main] Amostra do row IDB falhou:', err);
    }
  }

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
 * Tamanho do MsgStore GLOBAL (todos os chats). Diagnóstico de retenção:
 * se cresce página a página, os MsgModels criados por getMessages estão
 * sendo registrados no store global (mesmo sem anexar ao chat) e a purga
 * por identidade deveria derrubar no release. Se NÃO cresce, a retenção
 * está em outra estrutura (cache do msgFindQuery, fila de inicialização).
 */
function countGlobalMsgs(): number {
  try {
    const models = resolveWpp()?.whatsapp?.MsgStore?.getModelsArray?.();
    return Array.isArray(models) ? models.length : -1;
  } catch {
    return -1;
  }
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
    console.warn(
      `[WA-Bridge-Main] Heap em ${Math.round((mem.usedJSHeapSize / mem.jsHeapSizeLimit) * 100)}% do limite; ` +
        `hidratação suspensa para ${chatId}.`
    );
    if (chat.msgs?.msgLoadState) chat.msgs.msgLoadState.noEarlierMsgs = true;
    return 0;
  }

  logSampleForce('hidratação: início', chatId);
  const startedAt = Date.now();
  let totalLoaded = 0;
  let waitingForLoad = 0;

  for (let round = 0; round < maxRounds; round++) {
    if (Date.now() - startedAt > deadlineMs) {
      console.info(
        `[WA-Bridge-Main] Hidratação de ${chatId} encerrada por prazo após ${totalLoaded} mensagens.`
      );
      break;
    }
    // Amostra por round: isola qual iteração do loop inflou o heap (o salto
    // entre round N e N+1 aponta a chamada de load responsável).
    if (round > 0) logSample(`hidratação: round ${round}`, chatId);
    const state = chat.msgs?.msgLoadState;
    if (state?.noEarlierMsgs) break; // não há mais histórico disponível
    if (state?.isLoadingEarlierMsgs) {
      waitingForLoad += 1;
      if (waitingForLoad > 15) {
        // ~1.8s esperando outro load: este chat está em carga contínua.
        // Desiste — o WhatsApp pode estar descomprimindo lote no background
        // e cada nova chamada só empilha memória (crash observado: +0 msgs
        // por round com heap crescendo até 4GB).
        console.warn(`[WA-Bridge-Main] ${chatId}: load em andamento não conclui; hidratação abortada.`);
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
        console.warn('[WA-Bridge-Main] loadRecentMsgs falhou:', err);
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
      console.warn('[WA-Bridge-Main] ChatModel.loadEarlierMsgs indisponível; export segue com o store local');
      break;
    }

    try {
      await chat.loadEarlierMsgs();
    } catch (err) {
      // WA atualizou a API interna (ex.: waitForChatLoading em undefined)
      console.warn('[WA-Bridge-Main] loadEarlierMsgs falhou:', err);
      break;
    }

    const after = countLoadedMsgs(chat);
    if (after <= before) break; // sem progresso -> fim do histórico
    totalLoaded += after - before;
  }

  logSampleForce(`hidratação: fim (+${totalLoaded} msgs)`, chatId);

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
      console.warn(
        `[WA-Bridge-Main] Hidratação de ${chatId} sem progresso em 4 tentativas; ` +
          'histórico marcado como inacessível para esta sessão.'
      );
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
        const globalBefore = Array.isArray(models) ? models.length : -1;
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
        const globalAfter = countGlobalMsgs();
        console.info(
          `[WA-Bridge-Mem] purga detalhe [${chatId.slice(0, 20)}]: rastreados=${tracked.size}, ` +
            `store global ${globalBefore}→${globalAfter} (removidos=${purgedFromGlobal})`
        );
      } catch (err: unknown) {
        // Best-effort: se o store global não expõe a API esperada, seguimos
        // com o reset da collection do chat (efeito parcial, mas sem quebrar).
        console.warn('[WA-Bridge-Main] Falha ao limpar MsgStore global:', err);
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
    let mediaPurged = false;
    const mediaCacheCandidate = resolveWpp()?.whatsapp?.MediaBlobCache;
    // Cast nomeado: MediaBlobCache é estrutura interna do WA sem tipos
    // públicos; só duas assinaturas de método nos interessam (clear/remove).
    const mediaCache = mediaCacheCandidate as
      | { clear?: () => void; remove?: (m: unknown) => void }
      | undefined;
    if (mediaCache && typeof mediaCache.clear === 'function') {
      try {
        mediaCache.clear();
        mediaPurged = true;
      } catch (err: unknown) {
        console.warn('[WA-Bridge-Main] Falha ao limpar MediaBlobCache:', err);
      }
    }

    logSampleForce(
      `releaseChatMsgs: purga feita (global=${purgedFromGlobal}, mídia=${mediaPurged ? 'ok' : 'n/d'})`,
      chatId
    );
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
  console.warn(`[WA-Bridge-Main] ${chatId}: store não quiesceu em ${deadlineMs}ms; seguindo mesmo assim.`);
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
  console.log(`[WA-Bridge-Main] Despachando com busca inteligente nas variantes:`, targets);

  let lastError: Error | null = null;

  for (const target of targets) {
    try {
      console.log(`[WA-Bridge-Main] Tentando enviar para: ${target}...`);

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
        console.warn(`[WA-Bridge-Main] Aviso em find para ${target}:`, findErr);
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

      let messageId = 'ok';
      if (result && typeof result === 'object') {
        const idValue: unknown = Object.entries(result).find(([key]) => key === 'id')?.[1];
        if (idValue && typeof idValue === 'object') {
          const serialized: unknown = Object.entries(idValue).find(([key]) => key === '_serialized')?.[1];
          if (serialized !== undefined) {
            messageId = String(serialized);
          }
        } else if (typeof idValue === 'string') {
          messageId = idValue;
        }
      } else if (typeof result === 'string') {
        messageId = result;
      }

      console.log(`[WA-Bridge-Main] Mensagem despachada com sucesso para ${target}! ID: ${messageId}`);
      return messageId;

    } catch (err: unknown) {
      lastError = err instanceof Error ? err : new Error(String(err));
      console.warn(`[WA-Bridge-Main] Falha na variante ${target}: ${lastError.message}`);
    }
  }

  throw lastError || new Error(`Não foi possível enviar para o número ${to}. Verifique se possui WhatsApp ativo.`);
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
    console.log('[WA-Bridge-Main] Waiting for WhatsApp Webpack onReady...');
    await ensureWebpackReady();
    console.log('[WA-Bridge-Main] WPP loader ready. Initializing events...');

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
      console.log('[WA-Bridge-Main] WPP event: conn.main_ready');
      postToIsolated('WPP_READY', {
        authenticated: typeof conn?.isRegistered === 'function' ? conn.isRegistered() : true,
        myId: typeof conn?.getMyUserId === 'function' ? conn.getMyUserId() : null
      });
    });

    wpp.on?.('conn.authenticated', () => {
      console.log('[WA-Bridge-Main] WPP event: authenticated');
      postToIsolated('WPP_AUTH_STATE', {
        authenticated: true,
        myId: typeof conn?.getMyUserId === 'function' ? conn.getMyUserId() : null
      });
    });

    wpp.on?.('conn.logout', () => {
      console.log('[WA-Bridge-Main] WPP event: logout');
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
        if (verification.status === 'pending') {
          console.warn('[WA-Bridge-Main] Envio ainda pendente (relógio) após 8s — conexão instável com o WhatsApp Web.');
        }

        postToIsolated('WPP_SEND_TEXT_RESULT', { success: true, messageId, target: p.to }, correlationId);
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
          console.warn(
            `[WA-Bridge-Main] Heap em ${(heapPct * 100).toFixed(0)}% do limite — ` +
              'sinalizando pressão de memória (vazamento interno do WhatsApp Web em getMessages).'
          );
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
          traceAsync(
            `getMessages(count=${pageSize})`,
            p.chatId,
            () => getMessagesFn(p.chatId, {
              count: pageSize,
              direction: 'before',
              id: p.before
            })
          );

        const pageLen = (v: unknown): number => (Array.isArray(v) ? v.length : 0);

        // B: HIDRATAÇÃO EM MASSA (uma vez por chat) — hydrateEarlierMsgs
        // carrega o histórico disponível em lotes; rodá-lo a cada página
        // tornava a exportação O(n²) (cada página re-invocava rounds de
        // loadEarlierMsgs + esperas). Aqui: UM hidrate longo no 1º request
        // do chat (sem âncora); páginas seguintes saem do store já em
        // memória, sem hidratação por página (só quando esgotar o store).
        if (!p.before) {
          const hydrated = await hydrateEarlierMsgs(p.chatId, 30, 45_000);
          logSampleForce(`hidratação em massa: ${hydrated} msgs`, p.chatId);
        }

        let rawMsgs: unknown = await fetchPage();
        trackMsgModels(p.chatId, rawMsgs);
        logSample(`página: pós-fetch (${pageLen(rawMsgs)} msgs)`, p.chatId);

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
          logSampleForce(`página retry ${rounds} (${pageLen(rawMsgs)} msgs)`, p.chatId);
        }

        logSample(`página: pré-sanitize (${pageLen(rawMsgs)} msgs)`, p.chatId);
        const messages = (Array.isArray(rawMsgs) ? rawMsgs : []).map(sanitizeMessage);
        logSample('página: pós-sanitize', p.chatId);

        // Estado do fim de histórico: o WhatsApp marca
        // `msgLoadState.noEarlierMsgs` quando não sobra nada antigo para
        // carregar. O exporter usa isso para diferenciar "conversa esgotada"
        // de "hidratação falhou" e decidir se tenta de novo.
        const hydratedChat = resolveChatModel(p.chatId);
        const exhausted = Boolean(hydratedChat?.msgs?.msgLoadState?.noEarlierMsgs);

        logSample(`página: pré-resposta (${messages.length} msgs serializadas)`, p.chatId);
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
        let sampleLogged = false;

        // IMPORTANTE: batches são fire-and-forget SEM correlationId — se
        // carregassem o id do request, o listener do isolated resolveria o
        // pending do WPP_EXPORT_STREAM com o 1º batch (log SW: "1º batch
        // recebido" → "Varredura concluída: 1 batches, 0 conversas"), a run
        // acabaria cedo e os batches seguintes seriam descartados como
        // "sem run ativa". Somente o DONE carrega o correlationId.
        let batchCount = 0;
        const sendBatch = (chatId: string, messages: unknown[]): void => {
          batchCount += 1;
          if (batchCount <= 3 || batchCount % 1000 === 0) {
            console.info(
              `[WA-Bridge-Stream] batch ${batchCount}: chat=${chatId.slice(0, 20)}, ` +
                `msgs=${messages.length}`
            );
          }
          postToIsolated('WPP_EXPORT_STREAM_BATCH', { chatId, messages });
        };

        const result = await scanIdbWithSink(
          (chatId, flatRow) => {
            if (sp?.cancelled?.()) throw new Error('EXPORT_CANCELLED');
            chatsInScan.add(chatId);
            if (!sampleLogged) {
              sampleLogged = true;
              // Amostra do row crus (shape real): keys + preview dos campos
              // que o sanitize lê — evidência p/ ajustar o mapeamento.
              try {
                const keys = Object.keys(flatRow as Record<string, unknown>);
                console.info('[WA-Bridge-Main] IDB row achatado (amostra): keys=', keys.join(','));
                const fr = flatRow as Record<string, unknown>;
                for (const k of ['id', 'chatId', 't', 'body', 'msg', 'type', 'fromMe', 'from', 'to']) {
                  const v = fr[k];
                  const preview = v !== null && typeof v === 'object'
                    ? `{obj: ${Object.keys(v as Record<string, unknown>).slice(0, 8).join(',')}}`
                    : String(v ?? '').slice(0, 60);
                  console.info(`[WA-Bridge-Main]   ${k} = ${preview}`);
                }
                // O conteúdo textual não está no row (body='', msg='') —
                // candidato: msgRowOpaqueData (blob do WA Web). Logar tipo,
                // keys e preview p/ identificar o formato.
                const opaque = fr.msgRowOpaqueData;
                if (opaque === null || opaque === undefined) {
                  console.info('[WA-Bridge-Main]   msgRowOpaqueData = (ausente)');
                } else if (opaque instanceof Uint8Array) {
                  const head = Array.from(opaque.slice(0, 24))
                    .map((b) => b.toString(16).padStart(2, '0'))
                    .join(' ');
                  console.info(
                    `[WA-Bridge-Main]   msgRowOpaqueData = Uint8Array(${opaque.length}) head=[${head}]`
                  );
                } else if (typeof opaque === 'object') {
                  const okeys = Object.keys(opaque as Record<string, unknown>);
                  console.info(
                    `[WA-Bridge-Main]   msgRowOpaqueData = object keys=[${okeys.join(',')}]`
                  );
                  const o = opaque as Record<string, unknown>;
                  for (const k of okeys.slice(0, 8)) {
                    const v = o[k];
                    const preview = v instanceof Uint8Array
                      ? `Uint8Array(${v.length}) [${Array.from(v.slice(0, 12)).map((b) => b.toString(16).padStart(2, '0')).join(' ')}]`
                      : v !== null && typeof v === 'object'
                        ? `{obj: ${Object.keys(v as Record<string, unknown>).slice(0, 8).join(',')}}`
                        : String(v ?? '').slice(0, 80);
                    console.info(`[WA-Bridge-Main]     .${k} = ${preview}`);
                  }
                } else {
                  console.info(`[WA-Bridge-Main]   msgRowOpaqueData = ${typeof opaque}: ${String(opaque).slice(0, 80)}`);
                }
              } catch { /* amostra é best-effort */ }
            }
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

        logSampleForce(
          `IDB stream: varredura completa (${result.scanned} rows, chats=${chatsInScan.size}, lastRowId=${result.lastRowId})`
        );
        console.info(
          `[WA-Bridge-Stream] DONE: ${result.scanned} rows, ${chatsInScan.size} chats, ` +
            `${batchCount} batches enviados`
        );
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
        logSampleForce('release: antes da quiescência', p.chatId);
        const chatId: string = p.chatId;
        await traceAsync('waitForStoreQuiesce', chatId, () => waitForStoreQuiesce(chatId));
        const result = traceSync('releaseChatMsgs', chatId, () => releaseChatMsgs(chatId));
        logSampleForce(`release: fim (global=${result.purgedFromGlobal ?? 'n/d'})`, chatId);
        if (!result.released) {
          console.info(`[WA-Bridge-Main] Liberação de ${p.chatId} ignorada: ${result.reason}`);
        }

        postToIsolated('WPP_RELEASE_CHAT_RESULT', { chatId: p.chatId, ...result }, correlationId);
        break;
      }

      default:
        console.warn('[WA-Bridge-Main] Unhandled message type:', type);
    }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[WA-Bridge-Main] Error executing ${type}:`, message);
      postToIsolated(`${type}_ERROR`, null, correlationId, message);
    }
  });

  initWA();
}
