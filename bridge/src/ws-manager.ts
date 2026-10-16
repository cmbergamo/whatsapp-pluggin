import { WebSocket, type RawData } from 'ws';
import type { ExtensionCommand, ExtensionResponse, WsEventPacket } from './types.js';

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
  timer: NodeJS.Timeout;
}

export class WebSocketManager {
  private extensionSocket: WebSocket | null = null;
  private eventClients: Set<WebSocket> = new Set();
  private pendingRequests: Map<string, PendingRequest> = new Map();
  private isWhatsAppAuthenticated = false;

  public handleExtensionConnection(ws: WebSocket): void {
    console.log('[WebSocketManager] Extensão WhatsApp conectada ao Bridge.');

    if (this.extensionSocket && this.extensionSocket !== ws) {
      try {
        this.extensionSocket.close();
      } catch {
        // Ignora
      }
    }

    this.extensionSocket = ws;

    ws.on('message', (data: RawData) => {
      try {
        const text = data.toString('utf8');
        const parsed = JSON.parse(text) as Record<string, unknown>;

        // Ping / Heartbeat
        if (parsed.type === 'ping') {
          ws.send(JSON.stringify({ type: 'pong', timestamp: Date.now() }));
          return;
        }

        // Resposta a comando pendente
        if (typeof parsed.id === 'string' && this.pendingRequests.has(parsed.id)) {
          const req = this.pendingRequests.get(parsed.id);
          if (req) {
            clearTimeout(req.timer);
            this.pendingRequests.delete(parsed.id);
            const res = parsed as unknown as ExtensionResponse;
            if (res.success) {
              req.resolve(res.data);
            } else {
              req.reject(new Error(res.error || 'Erro retornado pela extensão'));
            }
          }
          return;
        }

        // Evento despachado pela extensão (ex: nova mensagem, status de auth)
        if (typeof parsed.event === 'string') {
          const evt = parsed as unknown as WsEventPacket;
          if (evt.event === 'auth.status' && evt.data && typeof evt.data === 'object') {
            const authData = evt.data as Record<string, unknown>;
            this.isWhatsAppAuthenticated = Boolean(authData.authenticated);
          }
          this.broadcastEvent(evt.event, evt.data);
        }
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        console.error('[WebSocketManager] Erro ao analisar mensagem da extensão:', msg);
      }
    });

    ws.on('close', () => {
      console.log('[WebSocketManager] Extensão desconectada do Bridge.');
      if (this.extensionSocket === ws) {
        this.extensionSocket = null;
        this.isWhatsAppAuthenticated = false;
      }
      this.rejectAllPending('Extensão desconectada durante a operação');
    });

    ws.on('error', (err) => {
      console.warn('[WebSocketManager] Erro no socket da extensão:', err.message);
    });
  }

  public handleEventClientConnection(ws: WebSocket): void {
    console.log('[WebSocketManager] Novo cliente conectado a /ws/events.');
    this.eventClients.add(ws);

    // Envia status inicial de conexão
    ws.send(JSON.stringify({
      event: 'system.ready',
      timestamp: Date.now(),
      data: {
        extensionConnected: this.isExtensionConnected(),
        whatsappAuthenticated: this.isWhatsAppAuthenticated
      }
    }));

    ws.on('close', () => {
      this.eventClients.delete(ws);
    });

    ws.on('error', () => {
      this.eventClients.delete(ws);
    });
  }

  public broadcastEvent(eventName: string, data: unknown): void {
    const packet: WsEventPacket = {
      event: eventName,
      timestamp: Date.now(),
      data
    };
    const message = JSON.stringify(packet);

    for (const client of this.eventClients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(message);
      }
    }
  }

  public isExtensionConnected(): boolean {
    return this.extensionSocket !== null && this.extensionSocket.readyState === WebSocket.OPEN;
  }

  public getWhatsAppAuthenticated(): boolean {
    return this.isWhatsAppAuthenticated;
  }

  public sendCommand<T = unknown>(action: string, payload: unknown, timeoutMs = 60000): Promise<T> {
    const { promise, resolve, reject } = Promise.withResolvers<T>();

    if (!this.extensionSocket || this.extensionSocket.readyState !== WebSocket.OPEN) {
      reject(new Error('A extensão WhatsApp Web não está conectada ao Bridge. Certifique-se de que a extensão está instalada e ativa no navegador.'));
      return promise;
    }

    const id = `cmd_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

    const timer = setTimeout(() => {
      if (this.pendingRequests.has(id)) {
        this.pendingRequests.delete(id);
        reject(new Error(`Timeout de ${timeoutMs}ms aguardando resposta da extensão para "${action}"`));
      }
    }, timeoutMs);

    this.pendingRequests.set(id, {
      resolve: resolve as (val: unknown) => void,
      reject,
      timer
    });

    const command: ExtensionCommand = {
      id,
      action,
      payload
    };

    this.extensionSocket.send(JSON.stringify(command));
    return promise;
  }

  private rejectAllPending(reason: string): void {
    for (const [id, req] of this.pendingRequests.entries()) {
      clearTimeout(req.timer);
      req.reject(new Error(reason));
    }
    this.pendingRequests.clear();
  }
}
