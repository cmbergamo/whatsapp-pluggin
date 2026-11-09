import type { InboundMessageEvent, OutgoingMessageRequest, OutgoingAttachment, IntegrationConfig } from '../types';

export interface IntegrationEngineHandlers {
  onEnqueueMessage: (request: OutgoingMessageRequest) => Promise<unknown>;
  isWhatsAppReady: () => Promise<boolean>;
}

const ATTACHMENT_TYPES: readonly string[] = ['auto-detect', 'image', 'video', 'audio', 'document', 'sticker'];

/**
 * Normaliza um anexo vindo de fontes externas (polling/WS). Retorna `undefined`
 * quando nenhuma origem de bytes/URL foi informada (`url` ou `base64`).
 */
function parseOutgoingAttachment(raw: unknown): OutgoingAttachment | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const rec = raw as Record<string, unknown>;

  const url = typeof rec.url === 'string' && rec.url.trim() ? rec.url.trim() : undefined;
  const base64 = typeof rec.base64 === 'string' && rec.base64.trim() ? rec.base64.trim() : undefined;
  if (!url && !base64) return undefined;

  const attachment: OutgoingAttachment = {};
  if (url) attachment.url = url;
  if (base64) attachment.base64 = base64;
  if (typeof rec.mimetype === 'string') attachment.mimetype = rec.mimetype;
  if (typeof rec.filename === 'string') attachment.filename = rec.filename;
  if (typeof rec.caption === 'string') attachment.caption = rec.caption;
  if (typeof rec.type === 'string' && ATTACHMENT_TYPES.includes(rec.type)) {
    attachment.type = rec.type as OutgoingAttachment['type'];
  }
  if (typeof rec.isPtt === 'boolean') attachment.isPtt = rec.isPtt;
  return attachment;
}

export class IntegrationEngine {
  private config: IntegrationConfig;
  private handlers: IntegrationEngineHandlers;
  private pollingTimer: number | null = null;
  private externalSocket: WebSocket | null = null;
  private isPollingActive = false;

  constructor(handlers: IntegrationEngineHandlers) {
    this.handlers = handlers;
    this.config = {
      enabled: false, // Inicia desligado por segurança
      outgoingWebhookUrl: '',
      pollingUrl: '',
      pollingIntervalSec: 5,
      externalWsUrl: '',
      apiKey: ''
    };
  }

  public async loadSettings(): Promise<IntegrationConfig> {
    try {
      const stored = await chrome.storage.local.get(['integrationConfig']);
      if (stored.integrationConfig && typeof stored.integrationConfig === 'object') {
        const c = stored.integrationConfig as Partial<IntegrationConfig>;
        this.config = {
          ...this.config,
          ...c,
          enabled: Boolean(c.enabled)
        };
      }
    } catch {
      // Ignora erro fora de contexto de extensão
    }

    if (this.config.enabled) {
      this.startServices();
    }

    return this.getConfig();
  }

  public getConfig(): IntegrationConfig {
    return { ...this.config };
  }

  public async setEnabled(enabled: boolean): Promise<IntegrationConfig> {
    this.config.enabled = enabled;
    await this.persistSettings();

    if (enabled) {
      this.startServices();
    } else {
      this.stopServices();
    }

    return this.getConfig();
  }

  public async updateConfig(newConfig: Partial<IntegrationConfig>): Promise<IntegrationConfig> {
    const wasEnabled = this.config.enabled;
    this.config = {
      ...this.config,
      ...newConfig
    };

    await this.persistSettings();

    // Reinicia serviços se estiver ativo
    this.stopServices();
    if (this.config.enabled) {
      this.startServices();
    }

    return this.getConfig();
  }

  private async persistSettings(): Promise<void> {
    try {
      await chrome.storage.local.set({ integrationConfig: this.config });
    } catch {
    }
  }

  private startServices(): void {
    if (!this.config.enabled) {
      return;
    }

    // 1. Inicia Polling de mensagens se URL estiver configurada
    if (this.config.pollingUrl && this.config.pollingUrl.trim().length > 0) {
      this.startPolling();
    }

    // 2. Conecta ao WebSocket externo se URL estiver configurada
    if (this.config.externalWsUrl && this.config.externalWsUrl.trim().length > 0) {
      this.connectExternalWebSocket();
    }
  }

  private stopServices(): void {
    this.stopPolling();
    if (this.externalSocket) {
      try {
        this.externalSocket.close();
      } catch {
        // Ignora
      }
      this.externalSocket = null;
    }
  }

  // Despacha webhook POST sempre que uma mensagem for recebida (se ligado)
  public async dispatchInboundMessage(event: InboundMessageEvent): Promise<void> {
    if (!this.config.enabled || !this.config.outgoingWebhookUrl) {
      return;
    }

    try {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Source': 'WhatsApp-Web-Extension'
      };

      if (this.config.apiKey) {
        headers['X-API-Key'] = this.config.apiKey;
      }

      await fetch(this.config.outgoingWebhookUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          event: 'message.received',
          timestamp: Date.now(),
          data: event
        })
      });
    } catch {
    }
  }

  private startPolling(): void {
    this.stopPolling();
    const intervalMs = Math.max(2000, (this.config.pollingIntervalSec || 5) * 1000);

    this.pollingTimer = window.setInterval(async () => {
      if (!this.config.enabled || this.isPollingActive) {
        return;
      }

      const isReady = await this.handlers.isWhatsAppReady();
      if (!isReady) {
        return;
      }

      this.isPollingActive = true;
      try {
        const headers: Record<string, string> = {
          'Accept': 'application/json'
        };
        if (this.config.apiKey) {
          headers['X-API-Key'] = this.config.apiKey;
        }

        const res = await fetch(this.config.pollingUrl, {
          method: 'GET',
          headers
        });

        if (res.ok) {
          const data = await res.json() as Record<string, unknown>;
          // Espera array de mensagens em data.messages ou diretamente no array
          const rawList = Array.isArray(data) ? data : (Array.isArray(data.messages) ? data.messages : []);

          for (const item of rawList) {
            if (item && typeof item === 'object') {
              const rec = item as Record<string, unknown>;
              const attachment = parseOutgoingAttachment(rec.attachment);
              if (typeof rec.to === 'string' && (typeof rec.message === 'string' || attachment)) {
                const req: OutgoingMessageRequest = {
                  to: rec.to,
                  message: typeof rec.message === 'string' ? rec.message : undefined,
                  attachment,
                  priority: rec.priority === 'high' ? 'high' : 'normal',
                  simulateTyping: Boolean(rec.simulateTyping ?? true)
                };
                await this.handlers.onEnqueueMessage(req);
              }
            }
          }
        }
      } catch (err: unknown) {
      } finally {
        this.isPollingActive = false;
      }
    }, intervalMs);
  }

  private stopPolling(): void {
    if (this.pollingTimer !== null) {
      clearInterval(this.pollingTimer);
      this.pollingTimer = null;
    }
  }

  private connectExternalWebSocket(): void {
    if (!this.config.enabled || !this.config.externalWsUrl) {
      return;
    }

    try {
      const wsUrl = this.config.apiKey
        ? `${this.config.externalWsUrl}?token=${encodeURIComponent(this.config.apiKey)}`
        : this.config.externalWsUrl;

      const ws = new WebSocket(wsUrl);
      this.externalSocket = ws;

      ws.onmessage = async (event: MessageEvent<string>) => {
        if (!this.config.enabled) return;

        try {
          const parsed = JSON.parse(event.data) as Record<string, unknown>;
          if (parsed.action === 'SEND_MESSAGE' && parsed.payload && typeof parsed.payload === 'object') {
            const p = parsed.payload as Record<string, unknown>;
            const attachment = parseOutgoingAttachment(p.attachment);
            if (typeof p.to === 'string' && (typeof p.message === 'string' || attachment)) {
              await this.handlers.onEnqueueMessage({
                to: p.to,
                message: typeof p.message === 'string' ? p.message : undefined,
                attachment,
                priority: p.priority === 'high' ? 'high' : 'normal',
                simulateTyping: Boolean(p.simulateTyping ?? true)
              });
            }
          }
        } catch {
        }
      };

      ws.onclose = () => {
        this.externalSocket = null;
        if (this.config.enabled) {
          setTimeout(() => this.connectExternalWebSocket(), 10000);
        }
      };
    } catch {
    }
  }
}
