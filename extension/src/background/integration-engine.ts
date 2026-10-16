import type { InboundMessageEvent, OutgoingMessageRequest, IntegrationConfig } from '../types';

export interface IntegrationEngineHandlers {
  onEnqueueMessage: (request: OutgoingMessageRequest) => Promise<unknown>;
  isWhatsAppReady: () => Promise<boolean>;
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
      console.log('[IntegrationEngine] Integração Externa LIGADA.');
      this.startServices();
    } else {
      console.log('[IntegrationEngine] Integração Externa DESLIGADA.');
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
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('[IntegrationEngine] Falha ao persistir configurações:', msg);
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
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[IntegrationEngine] Erro ao enviar webhook para ${this.config.outgoingWebhookUrl}:`, msg);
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
              if (typeof rec.to === 'string' && typeof rec.message === 'string') {
                const req: OutgoingMessageRequest = {
                  to: rec.to,
                  message: rec.message,
                  priority: rec.priority === 'high' ? 'high' : 'normal',
                  simulateTyping: Boolean(rec.simulateTyping ?? true)
                };
                await this.handlers.onEnqueueMessage(req);
              }
            }
          }
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn('[IntegrationEngine] Falha ao consultar polling externo:', msg);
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
            if (typeof p.to === 'string' && typeof p.message === 'string') {
              await this.handlers.onEnqueueMessage({
                to: p.to,
                message: p.message,
                priority: p.priority === 'high' ? 'high' : 'normal',
                simulateTyping: Boolean(p.simulateTyping ?? true)
              });
            }
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          console.warn('[IntegrationEngine] Erro ao ler mensagem do WebSocket externo:', msg);
        }
      };

      ws.onclose = () => {
        this.externalSocket = null;
        if (this.config.enabled) {
          setTimeout(() => this.connectExternalWebSocket(), 10000);
        }
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('[IntegrationEngine] Erro ao abrir WebSocket externo:', msg);
    }
  }
}
