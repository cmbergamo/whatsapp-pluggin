import type { InboundMessageEvent, OutgoingMessageRequest } from '../types';
import type { HumanizerEngine, RateMetrics } from './humanizer';

export interface BridgeCommand<T = unknown> {
  id: string;
  action: string;
  payload: T;
}

export interface BridgeResponse<T = unknown> {
  id: string;
  action: string;
  success: boolean;
  data?: T;
  error?: string;
}

export interface BridgeEventPacket<T = unknown> {
  event: string;
  timestamp: number;
  data: T;
}

export interface BridgeHandlers {
  onSendMessage: (request: OutgoingMessageRequest) => Promise<{ queueId: string; messageId: string }>;
  onFetchChats: () => Promise<unknown>;
  onFetchMessages: (chatId: string, count?: number) => Promise<unknown>;
  onExportRequest: (options: Record<string, unknown>) => Promise<unknown>;
  getQueueMetrics: () => RateMetrics;
  isWhatsAppReady: () => Promise<boolean>;
}

export class BridgeClient {
  private socket: WebSocket | null = null;
  private url: string;
  private apiKey: string;
  private reconnectAttempt = 0;
  private isConnecting = false;
  private heartbeatInterval: number | null = null;
  private handlers: BridgeHandlers;
  private webhookUrl: string | null = null;

  constructor(handlers: BridgeHandlers, url = 'ws://127.0.0.1:38080/ws/extension', apiKey = '') {
    this.handlers = handlers;
    this.url = url;
    this.apiKey = apiKey;
    this.loadStoredSettings();
  }

  private async loadStoredSettings(): Promise<void> {
    try {
      const stored = await chrome.storage.local.get(['bridgeUrl', 'bridgeApiKey', 'webhookUrl']);
      if (typeof stored.bridgeUrl === 'string' && stored.bridgeUrl.length > 0) {
        this.url = stored.bridgeUrl;
      }
      if (typeof stored.bridgeApiKey === 'string') {
        this.apiKey = stored.bridgeApiKey;
      }
      if (typeof stored.webhookUrl === 'string' && stored.webhookUrl.length > 0) {
        this.webhookUrl = stored.webhookUrl;
      }
    } catch {
      // Ignora erro em ambientes de teste sem chrome.storage
    }
  }

  public updateConfig(url?: string, apiKey?: string, webhookUrl?: string): void {
    if (url) this.url = url;
    if (apiKey !== undefined) this.apiKey = apiKey;
    if (webhookUrl !== undefined) this.webhookUrl = webhookUrl;

    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      this.socket.close(); // Força reconexão com novas credenciais
    } else {
      this.connect();
    }
  }

  public isConnected(): boolean {
    return this.socket !== null && this.socket.readyState === WebSocket.OPEN;
  }

  public connect(): void {
    if (this.isConnecting || (this.socket && this.socket.readyState === WebSocket.OPEN)) {
      return;
    }

    this.isConnecting = true;
    const wsUrl = this.apiKey
      ? `${this.url}?token=${encodeURIComponent(this.apiKey)}`
      : this.url;

    try {
      console.log(`[BridgeClient] Conectando ao bridge local em ${this.url}...`);
      this.socket = new WebSocket(wsUrl);

      this.socket.onopen = () => {
        console.log('[BridgeClient] Conexão WebSocket estabelecida com sucesso.');
        this.isConnecting = false;
        this.reconnectAttempt = 0;
        this.startHeartbeat();

        // Envia handshake inicial de presença com status
        this.handlers.isWhatsAppReady().then((ready) => {
          this.sendEvent('extension.connected', {
            ready,
            timestamp: Date.now(),
            metrics: this.handlers.getQueueMetrics()
          });
        });
      };

      this.socket.onmessage = async (event: MessageEvent<string>) => {
        try {
          const raw = JSON.parse(event.data) as Record<string, unknown>;
          if (raw.type === 'pong') {
            return;
          }
          await this.handleCommand(raw as unknown as BridgeCommand);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          console.error('[BridgeClient] Erro ao processar mensagem do bridge:', msg);
        }
      };

      this.socket.onclose = () => {
        this.isConnecting = false;
        this.stopHeartbeat();
        this.socket = null;
        this.scheduleReconnect();
      };

      this.socket.onerror = () => {
        this.isConnecting = false;
      };

    } catch (err: unknown) {
      this.isConnecting = false;
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('[BridgeClient] Exceção ao abrir WebSocket:', msg);
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect(): void {
    this.reconnectAttempt += 1;
    // Backoff exponencial: 1s, 2s, 5s, 10s, máx 30s
    const delays = [1000, 2000, 5000, 10000, 20000, 30000];
    const delay = delays[Math.min(this.reconnectAttempt - 1, delays.length - 1)];

    console.log(`[BridgeClient] Tentativa de reconexão #${this.reconnectAttempt} em ${delay}ms...`);
    setTimeout(() => {
      this.connect();
    }, delay);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatInterval = window.setInterval(() => {
      if (this.socket && this.socket.readyState === WebSocket.OPEN) {
        this.socket.send(JSON.stringify({ type: 'ping', timestamp: Date.now() }));
      }
    }, 15000);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatInterval !== null) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = null;
    }
  }

  private async handleCommand(command: BridgeCommand): Promise<void> {
    const { id, action, payload } = command;

    try {
      switch (action) {
        case 'SEND_MESSAGE': {
          const req = payload as OutgoingMessageRequest;
          const result = await this.handlers.onSendMessage(req);
          this.sendResponse(id, action, true, result);
          break;
        }

        case 'FETCH_CHATS': {
          const chats = await this.handlers.onFetchChats();
          this.sendResponse(id, action, true, chats);
          break;
        }

        case 'FETCH_MESSAGES': {
          const p = payload as { chatId: string; count?: number };
          const msgs = await this.handlers.onFetchMessages(p.chatId, p.count);
          this.sendResponse(id, action, true, msgs);
          break;
        }

        case 'GET_QUEUE_STATUS': {
          const metrics = this.handlers.getQueueMetrics();
          const ready = await this.handlers.isWhatsAppReady();
          this.sendResponse(id, action, true, { metrics, ready });
          break;
        }

        case 'EXPORT_REQUEST': {
          const options = (payload && typeof payload === 'object' ? payload : {}) as Record<string, unknown>;
          const exportResult = await this.handlers.onExportRequest(options);
          this.sendResponse(id, action, true, exportResult);
          break;
        }

        default:
          this.sendResponse(id, action, false, undefined, `Ação não suportada: ${action}`);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.sendResponse(id, action, false, undefined, msg);
    }
  }

  private sendResponse(id: string, action: string, success: boolean, data?: unknown, error?: string): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) {
      return;
    }

    const res: BridgeResponse = {
      id,
      action,
      success,
      data,
      error
    };

    this.socket.send(JSON.stringify(res));
  }

  public sendEvent(eventName: string, data: unknown): void {
    if (this.socket && this.socket.readyState === WebSocket.OPEN) {
      const packet: BridgeEventPacket = {
        event: eventName,
        timestamp: Date.now(),
        data
      };
      this.socket.send(JSON.stringify(packet));
    }
  }

  public async dispatchWebhookMessage(event: InboundMessageEvent): Promise<void> {
    // 1. Envia via WebSocket para o bridge local
    this.sendEvent('message.received', event);

    // 2. Se houver Webhook HTTP externo configurado, despacha POST
    if (this.webhookUrl) {
      try {
        await fetch(this.webhookUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Source': 'WhatsApp-Web-Bridge'
          },
          body: JSON.stringify({
            event: 'message.received',
            timestamp: Date.now(),
            payload: event
          })
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[BridgeClient] Falha ao despachar webhook para ${this.webhookUrl}:`, msg);
      }
    }
  }
}
