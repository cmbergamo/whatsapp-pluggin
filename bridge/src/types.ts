export interface BridgeConfig {
  port: number;
  host: string;
  apiKey: string;
}

export interface SendMessagePayload {
  to: string;
  message: string;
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
