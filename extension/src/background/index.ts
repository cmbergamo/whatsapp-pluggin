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
      let binaryStr = '';
      const len = binary.byteLength;
      for (let i = 0; i < len; i++) {
        binaryStr += String.fromCharCode(binary[i]);
      }
      return {
        format: 'sqlite',
        base64: btoa(binaryStr),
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

    case 'POPUP_TRIGGER_EXPORT': {
      const filter = (payload && typeof payload === 'object' ? payload : {}) as ExportFilterOptions & { format: 'json' | 'sqlite' };
      
      (async () => {
        try {
          const dataset = await exporter.fetchAllData(filter, (progress) => {
            chrome.runtime.sendMessage({ type: 'EXPORT_PROGRESS', payload: progress }).catch(() => {});
          });

          if (filter.format === 'sqlite') {
            const binary = await exporter.generateSqliteDatabase(dataset.chats, dataset.messages);
            let binaryStr = '';
            const len = binary.byteLength;
            for (let i = 0; i < len; i++) {
              binaryStr += String.fromCharCode(binary[i]);
            }
            sendResponse({
              success: true,
              data: {
                format: 'sqlite',
                base64: btoa(binaryStr),
                totalChats: dataset.chats.length,
                totalMessages: dataset.messages.length
              }
            });
          } else {
            const jsonData = exporter.generateJsonDataset(dataset.chats, dataset.messages, filter);
            sendResponse({ success: true, data: { format: 'json', json: jsonData } });
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          sendResponse({ success: false, error: msg });
        }
      })();

      return true;
    }

    default:
      break;
  }

  return false;
});
