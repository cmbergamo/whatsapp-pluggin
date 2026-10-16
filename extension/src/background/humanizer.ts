import type { OutgoingMessageRequest, RateLimitConfig, RateMetrics } from '../types';
export type { RateMetrics };

export interface QueueItem {
  id: string;
  request: OutgoingMessageRequest;
  attempts: number;
  maxAttempts: number;
  addedAt: number;
  lastError?: string;
  resolve: (result: DispatchSuccess) => void;
  reject: (err: Error) => void;
}

export interface DispatchSuccess {
  queueId: string;
  messageId: string;
  durationMs: number;
}

export interface DeadLetterItem {
  id: string;
  request: OutgoingMessageRequest;
  attempts: number;
  failedAt: number;
  error: string;
}

export interface HumanizerSender {
  simulateTyping(to: string, durationMs: number): Promise<void>;
  sendText(to: string, text: string): Promise<string>;
  isWhatsAppReady(): Promise<boolean>;
}

export class HumanizerEngine {
  private config: RateLimitConfig;
  private queue: QueueItem[] = [];
  private deadLetterQueue: DeadLetterItem[] = [];
  private sentTimestamps: number[] = [];
  private lastRecipient = '';
  private lastSentTime = 0;
  private isProcessing = false;
  private emergencyPaused = false;
  private sender: HumanizerSender | null = null;
  private onWarningCallback?: (warning: boolean, metrics: RateMetrics) => void;
  private retryTimer: number | null = null;
  private lastStatusMessage = 'Fila pronta';
  private lastErrorDetails = '';

  constructor(customConfig?: Partial<RateLimitConfig>) {
    this.config = {
      maxPerMinute: 15,
      maxPerHour: 120,
      minInterMessageDelaySec: 4,
      maxInterMessageDelaySec: 12,
      minTypingDelayMs: 1200,
      maxTypingDelayMs: 12000,
      nightModeEnabled: true,
      nightModeStartHour: 22,
      nightModeEndHour: 7,
      ...customConfig
    };
  }

  public setSender(sender: HumanizerSender): void {
    this.sender = sender;
  }

  public setWarningListener(cb: (warning: boolean, metrics: RateMetrics) => void): void {
    this.onWarningCallback = cb;
  }

  public updateConfig(newConfig: Partial<RateLimitConfig>): void {
    this.config = { ...this.config, ...newConfig };
  }

  public toggleEmergencyPause(paused?: boolean): boolean {
    this.emergencyPaused = typeof paused === 'boolean' ? paused : !this.emergencyPaused;
    if (this.emergencyPaused) {
      this.lastStatusMessage = 'Fila pausada emergencialmente';
      clearTimeout(this.retryTimer ?? undefined);
      this.retryTimer = null;
    } else {
      this.lastStatusMessage = 'Fila retomada';
      void this.processNext();
    }
    return this.emergencyPaused;
  }

  public clearQueue(): void {
    clearTimeout(this.retryTimer ?? undefined);
    this.retryTimer = null;
    for (const item of this.queue) {
      item.reject(new Error('Fila limpa pelo usuário.'));
    }
    this.queue = [];
    this.isProcessing = false;
    this.lastStatusMessage = 'Fila limpa';
    this.lastErrorDetails = '';
  }

  public clearError(): void {
    this.lastErrorDetails = '';
  }

  public retryNow(): void {
    clearTimeout(this.retryTimer ?? undefined);
    this.retryTimer = null;
    this.isProcessing = false;
    this.emergencyPaused = false;
    this.lastErrorDetails = '';
    this.lastStatusMessage = 'Tentando envio imediato...';
    void this.processNext();
  }

  public enqueue(request: OutgoingMessageRequest): Promise<DispatchSuccess> {
    const { promise, resolve, reject } = Promise.withResolvers<DispatchSuccess>();
    const id = request.id || `msg_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    const item: QueueItem = {
      id,
      request: { ...request, id },
      attempts: 0,
      maxAttempts: 3,
      addedAt: Date.now(),
      resolve,
      reject
    };

    if (request.priority === 'high') {
      const normalIndex = this.queue.findIndex(q => q.request.priority !== 'high');
      if (normalIndex >= 0) {
        this.queue.splice(normalIndex, 0, item);
      } else {
        this.queue.push(item);
      }
    } else {
      this.queue.push(item);
    }

    this.lastErrorDetails = '';
    this.lastStatusMessage = `Mensagem agendada para ${request.to}`;
    void this.processNext();
    return promise;
  }

  public getMetrics(): RateMetrics {
    const now = Date.now();
    const fiveMinAgo = now - 5 * 60 * 1000;
    const oneHourAgo = now - 60 * 60 * 1000;

    this.sentTimestamps = this.sentTimestamps.filter(t => t > oneHourAgo);
    const sentLast5Minutes = this.sentTimestamps.filter(t => t > fiveMinAgo).length;
    const sentLastHour = this.sentTimestamps.length;

    const isWarning = sentLastHour >= this.config.maxPerHour * 0.8;
    const isBlocked = sentLastHour >= this.config.maxPerHour;

    let statusMessage = this.lastStatusMessage;
    if (this.emergencyPaused) {
      statusMessage = 'Pausado emergencialmente';
    } else if (this.queue.length === 0) {
      statusMessage = 'Fila vazia (pronta)';
    }

    return {
      sentLast5Minutes,
      sentLastHour,
      totalSent: this.sentTimestamps.length,
      isWarning,
      isBlocked,
      isPaused: this.emergencyPaused,
      queueLength: this.queue.length,
      deadLetterCount: this.deadLetterQueue.length,
      statusMessage,
      lastErrorDetails: this.lastErrorDetails
    };
  }

  public getDeadLetters(): DeadLetterItem[] {
    return [...this.deadLetterQueue];
  }

  public clearDeadLetters(): void {
    this.deadLetterQueue = [];
  }

  private isNightMode(): boolean {
    if (!this.config.nightModeEnabled) {
      return false;
    }
    const hour = new Date().getHours();
    const { nightModeStartHour, nightModeEndHour } = this.config;
    if (nightModeStartHour > nightModeEndHour) {
      return hour >= nightModeStartHour || hour < nightModeEndHour;
    }
    return hour >= nightModeStartHour && hour < nightModeEndHour;
  }

  public calculateTypingDuration(text: string): number {
    const charCount = Math.max(1, text.length);
    const msPerChar = 45 + Math.random() * 20;
    const gaussianJitter = (Math.random() + Math.random() - 1) * 0.2;
    const calculated = charCount * msPerChar * (1 + gaussianJitter);
    return Math.floor(Math.min(
      this.config.maxTypingDelayMs,
      Math.max(this.config.minTypingDelayMs, calculated)
    ));
  }

  public calculateInterMessageDelay(recipient: string): number {
    const isSameRecipient = this.lastRecipient === recipient;
    const baseMin = isSameRecipient
      ? this.config.minInterMessageDelaySec * 1000
      : (this.config.minInterMessageDelaySec + 4) * 1000;
    const baseMax = isSameRecipient
      ? this.config.maxInterMessageDelaySec * 1000
      : (this.config.maxInterMessageDelaySec + 10) * 1000;

    let delay = baseMin + Math.random() * (baseMax - baseMin);

    const metrics = this.getMetrics();
    if (metrics.isWarning) {
      delay *= 2;
    }

    if (this.isNightMode()) {
      delay *= 3;
    }

    return Math.floor(delay);
  }

  private async sleep(ms: number): Promise<void> {
    const { promise, resolve } = Promise.withResolvers<void>();
    setTimeout(resolve, Math.max(0, ms));
    return promise;
  }

  private async processNext(): Promise<void> {
    if (this.isProcessing || this.emergencyPaused || this.queue.length === 0) {
      return;
    }

    if (!this.sender) {
      console.warn('[HumanizerEngine] Sender não configurado.');
      return;
    }

    this.isProcessing = true;

    try {
      const isReady = await this.sender.isWhatsAppReady();
      if (!isReady) {
        this.lastStatusMessage = 'Aguardando aba do WhatsApp Web...';
        console.warn('[HumanizerEngine] WhatsApp não está pronto ou desconectado. Tentando novamente em 2s...');
        this.isProcessing = false;

        clearTimeout(this.retryTimer ?? undefined);
        this.retryTimer = window.setTimeout(() => {
          this.retryTimer = null;
          void this.processNext();
        }, 2000);
        return;
      }

      const metrics = this.getMetrics();
      if (this.onWarningCallback) {
        this.onWarningCallback(metrics.isWarning, metrics);
      }

      if (metrics.isBlocked) {
        this.lastStatusMessage = 'Cota horária atingida. Aguardando liberação...';
        console.warn('[HumanizerEngine] Teto horário atingido. Pausando fila por 60 segundos...');
        await this.sleep(60000);
        this.isProcessing = false;
        void this.processNext();
        return;
      }

      const item = this.queue[0];
      const target = item.request.to;
      const isHighPriority = item.request.priority === 'high';

      if (!isHighPriority && this.lastSentTime > 0) {
        const elapsed = Date.now() - this.lastSentTime;
        const requiredDelay = this.calculateInterMessageDelay(target);
        if (elapsed < requiredDelay) {
          this.lastStatusMessage = `Intervalo humano (${Math.round((requiredDelay - elapsed) / 1000)}s)...`;
          await this.sleep(requiredDelay - elapsed);
        }
      }

      this.lastStatusMessage = `Enviando para ${target}...`;
      const messageId = await this.sender.sendText(target, item.request.message);

      // Sucesso
      this.queue.shift();
      this.lastRecipient = target;
      this.lastSentTime = Date.now();
      this.sentTimestamps.push(Date.now());
      this.lastStatusMessage = `Mensagem enviada com sucesso para ${target}!`;
      this.lastErrorDetails = '';

      item.resolve({
        queueId: item.id,
        messageId,
        durationMs: 0
      });

    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      this.lastStatusMessage = `Erro: ${errorMsg}`;
      const item = this.queue[0];

      if (item) {
        item.attempts += 1;
        item.lastError = errorMsg;
        this.lastErrorDetails = `[${new Date().toLocaleTimeString()}] Falha ao enviar para ${item.request.to} (Tentativa ${item.attempts}/3):\n${errorMsg}`;

        if (item.attempts >= item.maxAttempts) {
          this.queue.shift();
          this.deadLetterQueue.push({
            id: item.id,
            request: item.request,
            attempts: item.attempts,
            failedAt: Date.now(),
            error: errorMsg
          });
          item.reject(new Error(`Falha definitiva após ${item.attempts} tentativas: ${errorMsg}`));
        } else {
          console.warn(`[HumanizerEngine] Tentativa ${item.attempts} falhou para ${item.request.to}. Reprogramando...`);
          await this.sleep(2000 * item.attempts);
        }
      }
    } finally {
      this.isProcessing = false;
      if (this.queue.length > 0 && !this.emergencyPaused) {
        void this.processNext();
      }
    }
  }
}
