export type MessagePriority = 'normal' | 'high';

export interface OutgoingMessageRequest {
  id?: string;
  to: string;
  message: string;
  priority?: MessagePriority;
  simulateTyping?: boolean;
  scheduledTime?: number;
}

export interface InboundMessageEvent {
  id: string;
  chatId: string;
  from: string;
  to: string;
  body: string;
  type: string;
  timestamp: number;
  datetime: string;
  fromMe: boolean;
  isGroup: boolean;
  senderName?: string;
  hasMedia: boolean;
  quotedMsgId?: string;
  quotedMsgBody?: string;
}

export interface ChatSummary {
  id: string;
  name: string;
  isGroup: boolean;
  unreadCount: number;
  timestamp: number;
  lastMessage?: string;
}

export interface RateMetrics {
  sentLast5Minutes: number;
  sentLastHour: number;
  totalSent: number;
  isWarning: boolean;
  isBlocked: boolean;
  isPaused: boolean;
  queueLength: number;
  deadLetterCount: number;
  statusMessage?: string;
  lastErrorDetails?: string;
}

export interface RateLimitConfig {
  maxPerMinute: number;
  maxPerHour: number;
  minInterMessageDelaySec: number;
  maxInterMessageDelaySec: number;
  minTypingDelayMs: number;
  maxTypingDelayMs: number;
  nightModeEnabled: boolean;
  nightModeStartHour: number;
  nightModeEndHour: number;
}

export interface IntegrationConfig {
  enabled: boolean;
  outgoingWebhookUrl: string;
  pollingUrl: string;
  pollingIntervalSec: number;
  externalWsUrl: string;
  apiKey: string;
}

export interface BridgeHealthStatus {
  status: 'ok' | 'error';
  extensionConnected: boolean;
  whatsappAuthenticated: boolean;
  queueLength: number;
  hourlyMessagesSent: number;
  rateLimitWarning: boolean;
  integrationEnabled: boolean;
}

export interface ExportFilterOptions {
  scope: 'all' | 'contacts' | 'groups';
  sanitizePii: boolean;
  includeQuotedFaq: boolean;
  startDate?: string;
  endDate?: string;
}

export interface MessageProtocol<T = unknown> {
  source: 'WA_BRIDGE_MAIN' | 'WA_BRIDGE_ISOLATED' | 'WA_BRIDGE_BG';
  type: string;
  correlationId?: string;
  payload: T;
  error?: string;
}
