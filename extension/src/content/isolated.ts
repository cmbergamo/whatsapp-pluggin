import type { MessageProtocol } from '../types';
import { CopilotOverlayManager } from './copilot-overlay';
import { BrowserAutomator } from './browser-automator';

console.log('[WA-Bridge-Isolated] Content script injetado no mundo ISOLATED.');

type BrowserTimeoutHandle = number;

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: BrowserTimeoutHandle;
}

const pendingRequests = new Map<string, PendingRequest>();

// Guarda de unicidade: imports avaliam o módulo do Copilot (que define a flag
// __WA_COPILOT_LOADED__); aqui só instanciamos/registramos se ainda não rodamos.
declare global {
  interface Window { __WA_BRIDGE_ISOLATED_LOADED__?: boolean }
}

const alreadyLoaded = Boolean(window.__WA_BRIDGE_ISOLATED_LOADED__);
window.__WA_BRIDGE_ISOLATED_LOADED__ = true;

// Inicializa automador DOM e Copilot Overlay apenas na primeira carga
const automator = new BrowserAutomator();
if (!alreadyLoaded) {
  const copilot = new CopilotOverlayManager();
  copilot.init();
}

// Ouve mensagens vindas do mundo MAIN (injected.ts) — só na primeira carga
if (!alreadyLoaded) {
  window.addEventListener('message', (event: MessageEvent<MessageProtocol>) => {
    if (!event.data || event.data.source !== 'WA_BRIDGE_MAIN') {
      return;
    }

    const { type, payload, correlationId, error } = event.data;

    if (correlationId && pendingRequests.has(correlationId)) {
      const pending = pendingRequests.get(correlationId);
      if (pending) {
        clearTimeout(pending.timer);
        pendingRequests.delete(correlationId);
        if (error || type.endsWith('_ERROR')) {
          pending.reject(new Error(error || `Falha na operação: ${type}`));
        } else {
          pending.resolve(payload);
        }
      }
    }

    try {
      chrome.runtime.sendMessage({
        source: 'WA_BRIDGE_ISOLATED',
        type,
        payload,
        error
      }).catch(() => {
        // Ignora se worker estiver adormecido
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('[WA-Bridge-Isolated] Falha ao enviar para background worker:', msg);
    }
  });
}

function sendToMain(type: string, payload: unknown, timeoutMs = 30000): Promise<unknown> {
  const { promise, resolve, reject } = Promise.withResolvers<unknown>();
  const correlationId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

  const timer = window.setTimeout(() => {
    if (pendingRequests.has(correlationId)) {
      pendingRequests.delete(correlationId);
      reject(new Error(`Timeout de ${timeoutMs}ms aguardando resposta de ${type} do WhatsApp`));
    }
  }, timeoutMs);

  pendingRequests.set(correlationId, { resolve, reject, timer });

  const message: MessageProtocol = {
    source: 'WA_BRIDGE_ISOLATED',
    type,
    correlationId,
    payload
  };

  window.postMessage(message, '*');
  return promise;
}

if (!alreadyLoaded) {
  chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
  if (!message || typeof message !== 'object') {
    return false;
  }

  const req = message as Record<string, unknown>;
  const type = typeof req.type === 'string' ? req.type : '';
  const payload = req.payload;

  if (!type) {
    return false;
  }

  // Ping / Health check
  if (type === 'PING') {
    sendResponse({ success: true, timestamp: Date.now(), isReady: automator.isReady() });
    return false;
  }

  // Status de Conexão com o WhatsApp Web
  if (type === 'WPP_GET_STATUS') {
    sendResponse({
      success: true,
      data: {
        isReady: automator.isReady(),
        isAuthenticated: automator.isReady(),
        myId: null
      }
    });
    return false;
  }

  // Envio de Mensagem com Fluxo Híbrido Resiliente
  if (type === 'WPP_SEND_TEXT') {
    const p = (payload && typeof payload === 'object' ? payload : {}) as { to?: string; content?: string; simulateTyping?: boolean };
    const to = typeof p.to === 'string' ? p.to : '';
    const content = typeof p.content === 'string' ? p.content : '';

    if (!to || !content) {
      sendResponse({ success: false, error: 'Campos "to" e "content" são obrigatórios.' });
      return false;
    }

    (async () => {
      try {
        console.log(`[WA-Bridge-Isolated] Despachando mensagem para ${to}...`);

        // 1. Tenta envio direto e abertura oficial da conversa
        let mainError = '';
        try {
          const mainRes = await sendToMain('WPP_SEND_TEXT', payload);
          sendResponse({
            success: true,
            data: mainRes
          });
          return;
        } catch (mainErr: unknown) {
          mainError = mainErr instanceof Error ? mainErr.message : String(mainErr);
          console.warn(`[WA-Bridge-Isolated] Envio direto via WPP falhou (${mainError}), tentando via interface DOM:`, mainErr);
        }

        // 2. Fallback via interface visual DOM
        try {
          await automator.sendViaDom(to, content, p.simulateTyping ?? true);
        } catch (domErr: unknown) {
          const domMsg = domErr instanceof Error ? domErr.message : String(domErr);
          // Anexa a causa original do caminho WPP para diagnóstico
          throw new Error(mainError ? `${domMsg} [Causa original via WPP: ${mainError}]` : domMsg);
        }

        // 3. Confirma, via Store, se o WhatsApp aceitou o envio (detecta "!")
        try {
          const verification = await sendToMain('WPP_VERIFY_SEND', { to, content }, 15000) as
            { status?: string; ack?: number } | undefined;
          if (verification?.status === 'failed') {
            throw new Error(
              `O WhatsApp Web RECUSOU o envio para ${to} (ack=${verification.ack}, falha exibida como "!" na conversa). ` +
              `Isso geralmente indica: conexão instável/desconectada do WhatsApp Web, versão desatualizada ou restrição da conta.`
            );
          }
          if (verification?.status === 'pending') {
            console.warn('[WA-Bridge-Isolated] Envio via DOM ainda pendente (relógio) — conexão instável com o WhatsApp Web.');
          }
        } catch (verifyErr: unknown) {
          // Repassa apenas a recusa do WhatsApp; falha do verificador (ex.:
          // WPP indisponível) não invalida o envio feito via DOM.
          if (verifyErr instanceof Error && verifyErr.message.includes('RECUSOU')) {
            throw verifyErr;
          }
          console.warn('[WA-Bridge-Isolated] Verificação de status indisponível:', verifyErr);
        }

        sendResponse({
          success: true,
          data: { messageId: `dom_sent_${Date.now()}` }
        });

      } catch (err: unknown) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        console.error('[WA-Bridge-Isolated] Falha no envio:', errorMsg);
        sendResponse({ success: false, error: errorMsg });
      }
    })();

    return true;
  }

  // Simulação de Digitação Prévia
  if (type === 'WPP_SIMULATE_TYPING') {
    sendResponse({ success: true, durationMs: 0 });
    return false;
  }

  // Comandos de Leitura (chats e mensagens para exportação)
  if (type.startsWith('WPP_')) {
    // Busca de mensagens pode hidratar histórico antigo (vários lotes do
    // IndexedDB) antes de responder; a varredura de stream (10M+ rows)
    // pode levar muitos minutos.
    const timeoutMs =
      type === 'WPP_GET_MESSAGES' ? 120000 : type === 'WPP_EXPORT_STREAM' ? 3600000 : 30000;
    sendToMain(type, payload, timeoutMs)
      .then((data) => sendResponse({ success: true, data }))
      .catch((err: unknown) => {
        const errorMsg = err instanceof Error ? err.message : String(err);
        sendResponse({ success: false, error: errorMsg });
      });
    return true;
  }

  return false;
});
}
