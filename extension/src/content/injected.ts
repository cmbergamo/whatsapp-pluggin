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
// observar o heap JS da aba (COOP/COEP impede medir de fora). Logamos nos
// marcos da exportação: hidratação e liberação. Se `usedJSHeapSize` cresce
// página após página sem cair no release, temos retenção confirmada — em vez
// de chutar causa.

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

function heapSnapshot(label: string, chatId?: string): void {
  const mem = performance.memory;
  if (!mem) return; // Firefox/Safari: sem telemetria

  const mb = Math.round(mem.usedJSHeapSize / 1048576);
  const totalMb = Math.round(mem.totalJSHeapSize / 1048576);
  const limitMb = Math.round(mem.jsHeapSizeLimit / 1048576);
  const pct = limitMb > 0 ? Math.round((mem.usedJSHeapSize / mem.jsHeapSizeLimit) * 100) : 0;
  const scope = chatId ? ` [${chatId.slice(0, 20)}]` : '';
  console.info(
    `[WA-Bridge-Mem] ${label}${scope}: heap usado=${mb}MB, alocado=${totalMb}MB, ` +
      `limite=${limitMb}MB (${pct}% do limite)`
  );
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
    console.warn(
      `[WA-Bridge-Main] Heap em ${Math.round((mem.usedJSHeapSize / mem.jsHeapSizeLimit) * 100)}% do limite; ` +
        `hidratação suspensa para ${chatId}.`
    );
    if (chat.msgs?.msgLoadState) chat.msgs.msgLoadState.noEarlierMsgs = true;
    return 0;
  }

  heapSnapshot('hidratação: início', chatId);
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

  heapSnapshot(`hidratação: fim (+${totalLoaded} msgs)`, chatId);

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
    // 2) Remove primeiro do MsgStore GLOBAL (só as mensagens deste chat),
    // enquanto `chat.msgs` ainda tem os modelos como referência segura.
    const globalStore = resolveWpp()?.whatsapp?.MsgStore;
    if (globalStore?.getModelsArray && globalStore.remove) {
      try {
        const models = globalStore.getModelsArray();
        if (Array.isArray(models)) {
          for (const m of models) {
            if (messageBelongsToChat(m, chatId)) {
              globalStore.remove(m);
              purgedFromGlobal += 1;
            }
          }
        }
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

    heapSnapshot(
      `release ${chatId.slice(0, 20)} (global=${purgedFromGlobal}, mídia=${mediaPurged ? 'ok' : 'n/d'})`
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
        // WPP.chat.getMessages NÃO é read-only: internamente instancia e
        // inicializa MsgModels do lote inteiro ($MsgImpl.initialize -> addMsg
        // -> notifyMsgsAsync, confirmado em stack trace). Com count=100 num
        // chat gatilho, UMA chamada inflou 1.9GB de heap. Reduz o lote
        // conforme a pressão de memória do renderer: mais chamadas, cada
        // uma barata; o dedupe por id do exporter cobre a repetição.
        const memNow = performance.memory;
        const heapPct = memNow && memNow.jsHeapSizeLimit > 0
          ? memNow.usedJSHeapSize / memNow.jsHeapSizeLimit
          : 0;
        const pageSize = heapPct > 0.3 ? 10 : 25;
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

        let rawMsgs: unknown = await fetchPage();

        // A página veiu vazia/parcial porque o MsgStore não tem mensagens
        // suficientes antes da âncora. Força o WhatsApp a carregar mais do
        // IndexedDB (histórico antigo) e tenta de novo — mas com teto
        // CURTO (3 rodadas, 12s): cada hydrateEarlierMsgs carrega rodadas
        // inteiras de histórico no renderer. Esperar 60s por página esvazia
        // a quota de memória da aba antes do releaseChatMsgs rodar (fim do
        // chat) e derruba a aba com "Out of Memory" em histórico grande.
        // O exporter repagina com a nova âncora, o que repete o processo
        // com incrementalmente menos dados por round.
        const hydrationDeadline = Date.now() + 12000;
        let rounds = 0;
        while (pageLen(rawMsgs) < pageSize && rounds < 3 && Date.now() < hydrationDeadline) {
          rounds += 1;
          const hydrated = await hydrateEarlierMsgs(p.chatId);
          if (hydrated <= 0) break; // sem histórico restante ou API indisponível
          rawMsgs = await fetchPage();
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
        await waitForStoreQuiesce(p.chatId);
        const result = releaseChatMsgs(p.chatId);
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
