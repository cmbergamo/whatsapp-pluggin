export interface BridgeConfig {
  port: number;
  host: string;
  apiKey: string;
}

export interface SendAttachmentPayload {
  /** URL http(s) acessível pela aba do WhatsApp Web. */
  url?: string;
  /** Conteúdo binário em base64 (com ou sem prefixo `data:`). */
  base64?: string;
  mimetype?: string;
  filename?: string;
  caption?: string;
  type?: 'auto-detect' | 'image' | 'video' | 'audio' | 'document' | 'sticker';
  isPtt?: boolean;
}

export interface SendMessagePayload {
  to: string;
  message?: string;
  attachment?: SendAttachmentPayload;
  priority?: 'normal' | 'high';
  simulateTyping?: boolean;
}

export interface ExportPayload {
  format?: 'json' | 'sqlite';
  scope?: 'all' | 'contacts' | 'groups';
  sanitizePii?: boolean;
  includeQuotedFaq?: boolean;
}

export interface ExtensionCommand<T = unknown> {
  id: string;
  action: string;
  payload: T;
}

export interface ExtensionResponse<T = unknown> {
  id: string;
  action: string;
  success: boolean;
  data?: T;
  error?: string;
}

export interface WsEventPacket<T = unknown> {
  event: string;
  timestamp: number;
  data: T;
}
