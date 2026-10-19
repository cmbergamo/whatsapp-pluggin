import { HumanizerEngine, type HumanizerSender, type DispatchSuccess } from './humanizer';
import { BridgeClient, type BridgeHandlers } from './bridge-client';
import { IntegrationEngine } from './integration-engine';
import { DatasetExporter } from './exporter';
import type {
  InboundMessageEvent,
  OutgoingMessageRequest,
  ChatSummary,
  ExportFilterOptions,
  RateLimitConfig,
  IntegrationConfig
} from '../types';

console.log('[Background] Service Worker iniciando...');

let activeWhatsAppTabId: number | null = null;
let isWhatsAppAuthenticated = false;

// Localiza a aba do WhatsApp Web aberta sem recarregar nada
async function findWhatsAppTab(): Promise<chrome.tabs.Tab | null> {
  try {
    const tabs = await chrome.tabs.query({ url: '*://web.whatsapp.com/*' });
    if (tabs.length > 0 && tabs[0].id !== undefined) {
      activeWhatsAppTabId = tabs[0].id;
      return tabs[0];
    }

    const allTabs = await chrome.tabs.query({});
    const waTab = allTabs.find(t => typeof t.url === 'string' && t.url.includes('web.whatsapp.com'));
    if (waTab && waTab.id !== undefined) {
      activeWhatsAppTabId = waTab.id;
      return waTab;
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.warn('[Background] Falha ao consultar abas:', msg);
  }

  activeWhatsAppTabId = null;
  return null;
}

// Garante que os scripts estão injetados na aba
async function ensureScriptsInjected(tabId: number): Promise<void> {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'PING' });
  } catch {
    console.log(`[Background] Injetando content scripts na aba ${tabId}...`);
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['content/isolated.js']
      });

      await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        files: ['content/injected.js']
      });
    } catch (injErr: unknown) {
      const msg = injErr instanceof Error ? injErr.message : String(injErr);
      console.warn('[Background] Falha na injeção de scripts:', msg);
    }
  }
}

// Converte binário em base64 em blocos de 32KB: o loop byte-a-byte com
// concatenação de string gera um pico de memória proporcional ao tamanho do
// arquivo (o SQLite de uma conversa grande facilmente passa de 100MB).
function uint8ToBase64(bytes: Uint8Array): string {
  const CHUNK_SIZE = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK_SIZE) {
    binary += String.fromCharCode.apply(
      null,
      bytes.subarray(i, Math.min(i + CHUNK_SIZE, bytes.length)) as unknown as number[]
    );
  }
  return btoa(binary);
}

// ---------------------------------------------------------------------------
// Downloads via offscreen document (Blob URLs)
// ---------------------------------------------------------------------------

// O service worker do MV3 não tem `URL.createObjectURL`. A alternativa seria
// `data:` URL em base64, que multiplica o arquivo por ~3x em strings no heap
// do SW e só é liberada quando o download completa — com downloads pendurados
// (permissão/limite), as strings acumulam e estouram a memória (Out of
// Memory). O offscreen document tem heap próprio e usa Blob URLs
// (refcounted), então a memória é devolvida ao final de cada download.
interface OffscreenDownloadResult {
  success: boolean;
  error?: string;
}

const pendingOffscreenDownloads = new Map<string, (result: OffscreenDownloadResult) => void>();

chrome.runtime.onMessage.addListener((message: unknown) => {
  const msg = message as { source?: string; correlationId?: string; success?: boolean; error?: string } | undefined;
  if (!msg || msg.source !== 'WA_BRIDGE_OFFSCREEN' || !msg.correlationId) {
    return;
  }
  const resolve = pendingOffscreenDownloads.get(msg.correlationId);
  if (resolve) {
    pendingOffscreenDownloads.delete(msg.correlationId);
    resolve({ success: Boolean(msg.success), error: msg.error });
  }
});

async function ensureOffscreenDocument(): Promise<void> {
  const hasDoc = await chrome.offscreen.hasDocument();
  if (hasDoc) return;
  await chrome.offscreen.createDocument({
    url: 'offscreen.html',
    // "BLOBS" é a razão correta para criar Blob URLs fora do SW.
    reasons: [chrome.offscreen.Reason.BLOBS],
    justification: 'Criar Blob URLs para baixar os arquivos da exportação sem estourar a memória do service worker.'
  });
}

// Cacheia que o offscreen document está indisponível (permissão ausente ou
// erro de criação) para não tentar recriá-lo a cada conversa.
let offscreenUnavailable = false;

/**
 * Garante que a API `chrome.downloads` está disponível. Ela só existe quando
 * a permissão `downloads` foi CONCEDIDA à extensão em execução — se o
 * manifest ativo é o antigo (sem a permissão), `chrome.downloads` é
 * `undefined` e `chrome.downloads.download` lança "Cannot read properties of
 * undefined (reading 'download')". Lança erro instrutivo em vez de TypeError
 * obscura.
 */
function assertDownloadsAvailable(): void {
  if (!chrome.downloads || typeof chrome.downloads.download !== 'function') {
    throw new Error(
      'API de downloads indisponível (permissão "downloads" não concedida à extensão em execução). ' +
        'Abra chrome://extensions, REMOVA a extensão e carregue de novo (extension/dist) — ' +
        'um simples reload NÃO concede permissões novas.'
    );
  }
}

/**
 * Fallback quando o offscreen document não existe: `data:` URL direto do SW
 * com BACKPRESSURE — espera o download CONCLUIR antes de retornar, então só
 * 1 arquivo em voo por vez e a string não acumula. Pior que o offscreen
 * (pico de ~3x o tamanho do arquivo em memória), mas evita falhar tudo.
 */
async function downloadViaDataUrl(bytes: Uint8Array, mime: string, filename: string): Promise<void> {
  assertDownloadsAvailable();
  const base64 = uint8ToBase64(bytes);
  const url = `data:${mime};base64,${base64}`;

  const downloadId = await chrome.downloads.download({ url, filename, saveAs: false, conflictAction: 'uniquify' });

  await new Promise<void>((resolveDownload, rejectDownload) => {
    const timeout = setTimeout(() => {
      chrome.downloads.onChanged.removeListener(listener);
      // Não falha o chat por timeout do completion: o download já foi
      // iniciado; só avisamos no log.
      console.warn(`[Background] Timeout aguardando completion de ${filename}; seguindo.`);
      resolveDownload();
    }, 5 * 60 * 1000);

    const listener = (delta: chrome.downloads.DownloadDelta): void => {
      if (delta.id !== downloadId) return;
      const state = delta.state?.current;
      if (state === 'complete' || state === 'interrupted') {
        clearTimeout(timeout);
        chrome.downloads.onChanged.removeListener(listener);
        if (state === 'interrupted') {
          rejectDownload(new Error(`Download de ${filename} interrompido pelo navegador`));
        } else {
          resolveDownload();
        }
      }
    };
    chrome.downloads.onChanged.addListener(listener);
  });
}

/**
 * Baixa um arquivo da exportação garantindo backpressure (1 arquivo em voo).
 * Prefere o offscreen document (Blob URL, sem pico de memória); se o
 * offscreen estiver indisponível (permissão ausente/erro de criação), cai
 * para `data:` URL com backpressure em vez de falhar todas as conversas.
 */
async function downloadFile(bytes: Uint8Array, mime: string, filename: string): Promise<void> {
  if (offscreenUnavailable) {
    return downloadViaDataUrl(bytes, mime, filename);
  }
  try {
    await downloadViaOffscreen(bytes, mime, filename);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    // Erros de offscreen/downloads indisponível → marca e usa fallback;
    // erros do download em si (ex: interrompido) → propaga para o catch do chat.
    if (/offscreen|createDocument|hasDocument|permissão|downloads?\s|reading 'download'/i.test(msg)) {
      console.warn(`[Background] Offscreen indisponível (${msg}); usando data: URL como fallback.`);
      offscreenUnavailable = true;
      return downloadViaDataUrl(bytes, mime, filename);
    }
    throw err;
  }
}

/**
 * Envia os bytes ao offscreen document e aguarda o download CONCLUIR antes de
 * retornar (backpressure): no máximo 1 arquivo em voo por vez, e a memória do
 * Blob é liberada antes de processar o próximo chat.
 */
async function downloadViaOffscreen(bytes: Uint8Array, mime: string, filename: string): Promise<void> {
  await ensureOffscreenDocument();

  const correlationId = `dl_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  const { promise, resolve, reject } = Promise.withResolvers<OffscreenDownloadResult>();

  pendingOffscreenDownloads.set(correlationId, resolve);

  // Timeout de segurança: se o offscreen não responder (documento descartado,
  // download pendurado), não deixa o loop travado para sempre.
  const timeout = setTimeout(() => {
    if (pendingOffscreenDownloads.delete(correlationId)) {
      reject(new Error(`Timeout aguardando download de ${filename}`));
    }
  }, 5 * 60 * 1000);

  try {
    await chrome.runtime.sendMessage({
      type: 'OFFSCREEN_DOWNLOAD',
      payload: { bytes, mime, filename, correlationId }
    });

    const result = await promise;
    if (!result.success) {
      throw new Error(result.error || `Download de ${filename} falhou`);
    }
  } finally {
    clearTimeout(timeout);
    pendingOffscreenDownloads.delete(correlationId);
  }
}

// Envia comando para a aba do WhatsApp Web (sem nunca recarregar a página)
async function sendToWhatsAppTab<T = unknown>(type: string, payload?: unknown): Promise<T> {
  let tabId = activeWhatsAppTabId;
  if (!tabId) {
    const tab = await findWhatsAppTab();
    tabId = tab?.id ?? null;
  }

  if (!tabId) {
    throw new Error('Nenhuma aba do WhatsApp Web (web.whatsapp.com) aberta. Abra o WhatsApp Web no navegador.');
  }

  await ensureScriptsInjected(tabId);

  try {
    const response = await chrome.tabs.sendMessage(tabId, { type, payload }) as { success: boolean; data?: T; error?: string };
    if (!response || !response.success) {
      throw new Error(response?.error || `Falha ao executar ${type} no WhatsApp Web`);
    }
    return response.data as T;
  } catch (err: unknown) {
    activeWhatsAppTabId = null;
    const tab = await findWhatsAppTab();
    if (tab && tab.id) {
      await ensureScriptsInjected(tab.id);
      const retryResponse = await chrome.tabs.sendMessage(tab.id, { type, payload }) as { success: boolean; data?: T; error?: string };
      if (!retryResponse || !retryResponse.success) {
        throw new Error(retryResponse?.error || `Falha ao executar ${type} após reconexão`);
      }
      return retryResponse.data as T;
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Comunicação com a aba do WhatsApp falhou: ${msg}`);
  }
}

// Implementação do Sender para o Humanizer (Sem Reload!)
const senderImpl: HumanizerSender = {
  simulateTyping: async (_to: string, _durationMs: number) => {
    // A simulação de digitação ocorre nativamente durante o envio
  },
  sendText: async (to: string, text: string) => {
    const result = await sendToWhatsAppTab<{ messageId: string }>('WPP_SEND_TEXT', {
      to,
      content: text,
      simulateTyping: true
    });
    return result.messageId || 'ok';
  },
  isWhatsAppReady: async () => {
    try {
      const res = await sendToWhatsAppTab<{ isReady: boolean; isAuthenticated: boolean }>('WPP_GET_STATUS');
      isWhatsAppAuthenticated = Boolean(res.isAuthenticated);
      return Boolean(res.isReady);
    } catch {
      return false;
    }
  }
};

const humanizer = new HumanizerEngine();
humanizer.setSender(senderImpl);

// Provedor de dados para o exportador
const exporter = new DatasetExporter({
  getChats: async () => {
    const res = await sendToWhatsAppTab<{ chats: ChatSummary[] }>('WPP_GET_CHATS');
    return res.chats || [];
  },
  getMessages: async (chatId: string, count: number, before?: string) => {
    const res = await sendToWhatsAppTab<{
      messages: InboundMessageEvent[];
      exhausted?: boolean;
    }>('WPP_GET_MESSAGES', { chatId, count, before });
    // `exhausted` preservado (undefined/false/true): o exporter só tenta
    // repetir a página quando o WhatsApp afirma que ainda há histórico.
    return { messages: res.messages || [], exhausted: res.exhausted };
  }
});

// Motor de Integração Autônomo Embutido na Extensão (Master Switch)
const integrationEngine = new IntegrationEngine({
  onEnqueueMessage: async (req: OutgoingMessageRequest) => {
    return humanizer.enqueue(req);
  },
  isWhatsAppReady: async () => senderImpl.isWhatsAppReady()
});
void integrationEngine.loadSettings();

// Handlers para comandos vindos do Bridge Local (opcional)
const bridgeHandlers: BridgeHandlers = {
  onSendMessage: async (req: OutgoingMessageRequest) => {
    const result: DispatchSuccess = await humanizer.enqueue(req);
    return { queueId: result.queueId, messageId: result.messageId };
  },
  onFetchChats: async () => {
    const res = await sendToWhatsAppTab<{ chats: ChatSummary[] }>('WPP_GET_CHATS');
    return res.chats;
  },
  onFetchMessages: async (chatId: string, count?: number) => {
    const res = await sendToWhatsAppTab<{ messages: InboundMessageEvent[] }>('WPP_GET_MESSAGES', { chatId, count });
    return res.messages;
  },
  onExportRequest: async (optionsRaw: Record<string, unknown>) => {
    const filter: ExportFilterOptions = {
      scope: (optionsRaw.scope as 'all' | 'contacts' | 'groups') || 'all',
      sanitizePii: Boolean(optionsRaw.sanitizePii ?? true),
      includeQuotedFaq: Boolean(optionsRaw.includeQuotedFaq ?? true)
    };

    const dataset = await exporter.fetchAllData(filter);
    if (optionsRaw.format === 'sqlite') {
      const binary = await exporter.generateSqliteDatabase(dataset.chats, dataset.messages);
      return {
        format: 'sqlite',
        base64: uint8ToBase64(binary),
        totalChats: dataset.chats.length,
        totalMessages: dataset.messages.length
      };
    }

    return exporter.generateJsonDataset(dataset.chats, dataset.messages, filter);
  },
  getQueueMetrics: () => humanizer.getMetrics(),
  isWhatsAppReady: async () => senderImpl.isWhatsAppReady()
};

const bridgeClient = new BridgeClient(bridgeHandlers);

// Conecta ao bridge local APENAS se o usuário tiver ativado explicitamente
chrome.storage.local.get(['bridgeEnabled']).then((st) => {
  if (st.bridgeEnabled === true) {
    bridgeClient.connect();
  }
}).catch(() => {});

// Configura callback de alerta do Humanizer para avisar o Bridge
humanizer.setWarningListener((warning, metrics) => {
  bridgeClient.sendEvent('rate_limit.warning', { warning, metrics });
});

// Mantém o service worker ativo a cada 15 segundos (MV3 keep-alive)
chrome.alarms.create('keepAlive', { periodInMinutes: 0.25 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'keepAlive') {
    chrome.storage.local.get(['bridgeEnabled']).then((st) => {
      if (st.bridgeEnabled === true && !bridgeClient.isConnected()) {
        bridgeClient.connect();
      }
    });
  }
});

// Listener para eventos vindos do Content Script e requisições do Popup
chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') {
    return false;
  }

  const req = message as Record<string, unknown>;
  const type = typeof req.type === 'string' ? req.type : '';
  const payload = req.payload;

  switch (type) {
    case 'WPP_NEW_MESSAGE': {
      const msgEvent = payload as InboundMessageEvent;
      void integrationEngine.dispatchInboundMessage(msgEvent);
      void bridgeClient.dispatchWebhookMessage(msgEvent);
      break;
    }

    case 'WPP_AUTH_STATE': {
      const p = payload as { authenticated: boolean };
      isWhatsAppAuthenticated = Boolean(p.authenticated);
      bridgeClient.sendEvent('auth.status', { authenticated: isWhatsAppAuthenticated });
      break;
    }

    case 'POPUP_GET_STATUS': {
      senderImpl.isWhatsAppReady().then((ready) => {
        sendResponse({
          success: true,
          data: {
            whatsappReady: ready,
            whatsappAuthenticated: isWhatsAppAuthenticated,
            bridgeConnected: bridgeClient.isConnected(),
            metrics: humanizer.getMetrics(),
            integrationConfig: integrationEngine.getConfig()
          }
        });
      });
      return true;
    }

    case 'POPUP_SET_INTEGRATION_STATE': {
      const p = (payload && typeof payload === 'object' ? payload : {}) as { enabled: boolean };
      integrationEngine.setEnabled(Boolean(p.enabled)).then((updated) => {
        sendResponse({ success: true, data: updated });
      });
      return true;
    }

    case 'POPUP_UPDATE_INTEGRATION_CONFIG': {
      const newCfg = (payload && typeof payload === 'object' ? payload : {}) as Partial<IntegrationConfig>;
      integrationEngine.updateConfig(newCfg).then((updated) => {
        sendResponse({ success: true, data: updated });
      });
      return true;
    }

    case 'POPUP_DIRECT_SEND': {
      const p = (payload && typeof payload === 'object' ? payload : {}) as OutgoingMessageRequest;
      if (!p.to || !p.message) {
        sendResponse({ success: false, error: 'Campos "to" e "message" são obrigatórios' });
        return false;
      }

      humanizer.enqueue(p).catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn('[Background] Envio de mensagem na fila falhou:', msg);
      });

      sendResponse({
        success: true,
        data: {
          status: 'queued',
          message: 'Mensagem enfileirada para envio imediato.'
        }
      });
      return false;
    }

    case 'POPUP_RETRY_QUEUE': {
      humanizer.retryNow();
      sendResponse({ success: true, metrics: humanizer.getMetrics() });
      return false;
    }

    case 'POPUP_CLEAR_QUEUE': {
      humanizer.clearQueue();
      sendResponse({ success: true, metrics: humanizer.getMetrics() });
      return false;
    }

    case 'POPUP_TOGGLE_PAUSE': {
      const paused = humanizer.toggleEmergencyPause();
      sendResponse({ success: true, paused });
      return false;
    }

    case 'POPUP_UPDATE_SETTINGS': {
      const settings = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
      if (settings.rateLimits) {
        humanizer.updateConfig(settings.rateLimits as Partial<RateLimitConfig>);
      }
      sendResponse({ success: true });
      return false;
    }

    // Exportação fragmentada dirigida pelo SERVICE WORKER: o popup apenas
    // dispara (POPUP_EXPORT_START) e acompanha o progresso. O loop inteiro
    // roda no background com downloads via chrome.downloads (permissão
    // "downloads"), então: (a) não há prompt de "múltiplos downloads" que
    // roube o foco, e (b) fechar o popup não aborta a exportação.
    case 'POPUP_EXPORT_START': {
      const req = (payload && typeof payload === 'object' ? payload : {}) as
        ExportFilterOptions & { format: 'json' | 'sqlite' };

      if (exportRunState.running) {
        sendResponse({ success: false, error: 'Uma exportação já está em andamento.' });
        return false;
      }

      const format: 'json' | 'sqlite' = req.format === 'sqlite' ? 'sqlite' : 'json';
      const filter: ExportFilterOptions = {
        scope: req.scope || 'all',
        sanitizePii: req.sanitizePii ?? true,
        includeQuotedFaq: req.includeQuotedFaq ?? true,
        startDate: req.startDate,
        endDate: req.endDate
      };

      (async () => {
        try {
          const chats = await exporter.listTargetChats(filter);
          if (chats.length === 0) {
            sendResponse({ success: false, error: 'Nenhuma conversa encontrada para o escopo selecionado.' });
            return;
          }

          exportRunState = {
            running: true,
            format,
            totalChats: chats.length,
            processedChats: 0,
            exportedFiles: 0,
            failures: [],
            currentChatName: 'Iniciando exportação...',
            percent: 0
          };
          sendResponse({ success: true, data: { totalChats: chats.length } });

          void runPerChatExport(chats, format, filter);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          sendResponse({ success: false, error: msg });
        }
      })();

      return true;
    }

    // Estado atual da exportação em andamento (popup pode reabrir no meio
    // e readaptar a UI sem reiniciar o loop).
    case 'POPUP_EXPORT_STATUS': {
      sendResponse({ success: true, data: exportRunState });
      return false;
    }

    default:
      break;
  }

  return false;
});

// ---------------------------------------------------------------------------
// Exportação fragmentada por chat (service worker)
// ---------------------------------------------------------------------------

interface ExportRunState {
  running: boolean;
  format: 'json' | 'sqlite';
  totalChats: number;
  processedChats: number;
  exportedFiles: number;
  failures: string[];
  currentChatName: string;
  percent: number;
}

let exportRunState: ExportRunState = {
  running: false,
  format: 'json',
  totalChats: 0,
  processedChats: 0,
  exportedFiles: 0,
  failures: [],
  currentChatName: '',
  percent: 0
};

// Remove caracteres inválidos para nome de arquivo (Windows incluído)
function sanitizeExportFileName(name: string): string {
  const cleaned = name
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return cleaned || 'conversa';
}

function broadcastExportProgress(done = false): void {
  chrome.runtime.sendMessage({
    type: 'EXPORT_PROGRESS',
    payload: { ...exportRunState, done }
  }).catch(() => {
    // Popup fechado: exportação segue mesmo assim.
  });

  // Persiste o resultado no storage: se o popup fechar (ou o clipboard
  // falhar), o log sobrevive e pode ser recuperado/baixado ao reabrir.
  if (done) {
    void chrome.storage.local.set({
      lastExport: { ...exportRunState, finishedAt: new Date().toISOString() }
    });
  }
}

/**
 * Exporta UMA conversa por vez: busca o histórico paginado, gera o arquivo,
 * baixa imediatamente via chrome.downloads e descarta tudo antes da próxima.
 * Só uma conversa reside em memória por vez (evita Out of Memory) e o loop
 * sobrevive ao fechamento do popup.
 */
async function runPerChatExport(
  chats: ChatSummary[],
  format: 'json' | 'sqlite',
  filter: ExportFilterOptions
): Promise<void> {
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const totalChats = chats.length;

  // Fail-fast: se a API de downloads não existe, não tem como entregar os
  // arquivos — aborta com UMA mensagem clara em vez de 522 falhas idênticas.
  try {
    assertDownloadsAvailable();
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    exportRunState.running = false;
    exportRunState.failures = [msg];
    exportRunState.percent = 100;
    exportRunState.currentChatName = `Exportação abortada: ${msg}`;
    broadcastExportProgress(true);
    return;
  }

  try {
    for (let i = 0; i < totalChats; i++) {
      const chat = chats[i];
      const chatLabel = chat.name || chat.id;

      exportRunState.processedChats = i + 1;
      exportRunState.currentChatName = `Exportando ${i + 1}/${totalChats}: ${chatLabel}`;
      exportRunState.percent = Math.floor((i / totalChats) * 95);
      broadcastExportProgress();

      try {
        const messages = await exporter.fetchChatMessages(chat, filter);

        // Libera as mensagens hidratadas desta conversa no renderer do
        // WhatsApp ANTES do próximo chat (backpressure de memória): sem
        // isso, o histórico de cada chat exportado fica retido no MsgStore
        // e a aba estoura memória. await + log — não fire-and-forget, para
        // garantir que a memória é devolvida antes de continuar.
        try {
          await sendToWhatsAppTab('WPP_RELEASE_CHAT', { chatId: chat.id });
        } catch (relErr: unknown) {
          const relMsg = relErr instanceof Error ? relErr.message : String(relErr);
          console.warn(`[Background] WPP_RELEASE_CHAT falhou para ${chatLabel}: ${relMsg}`);
        }

        const fileBase = `whatsapp-${sanitizeExportFileName(chatLabel)}-${timestamp}`;

        if (format === 'sqlite') {
          const binary = await exporter.generateSqliteDatabase([chat], messages);
          await downloadFile(binary, 'application/x-sqlite3', `${fileBase}.sqlite`);
        } else {
          const json = exporter.generateJsonDataset([chat], messages, filter);
          const bytes = new TextEncoder().encode(JSON.stringify(json, null, 2));
          await downloadFile(bytes, 'application/json', `${fileBase}.json`);
        }

        exportRunState.exportedFiles += 1;
      } catch (err: unknown) {
        // Uma conversa que falha não aborta a exportação: registra e segue.
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[Background] Exportação falhou para ${chatLabel}:`, msg);
        exportRunState.failures.push(`${chatLabel}: ${msg}`);
      }
    }

    exportRunState.running = false;
    exportRunState.percent = 100;
    exportRunState.currentChatName =
      exportRunState.failures.length > 0
        ? `Concluído com falhas: ${exportRunState.exportedFiles} arquivo(s), ${exportRunState.failures.length} conversa(s) com erro.`
        : `Concluído! ${exportRunState.exportedFiles} arquivo(s) baixado(s) (um por conversa).`;
    broadcastExportProgress(true);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[Background] Exportação abortada:', msg);
    exportRunState.running = false;
    exportRunState.failures.push(`Erro inesperado: ${msg}`);
    exportRunState.percent = 100;
    exportRunState.currentChatName = `Exportação abortada: ${msg}`;
    broadcastExportProgress(true);
  }
}
