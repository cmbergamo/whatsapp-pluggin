// ---------------------------------------------------------------------------
// Exportação em STREAM: acumulação em memória no SW (sem OPFS)
// ---------------------------------------------------------------------------
// OPFS pendura no service worker (comprovado: navigator.storage.getDirectory()
// nunca resolve no SW — log "append 1: obtendo diretório OPFS..." e silence).
// Em vez de lutar com a plataforma, acumulamos os batches em memória no SW.
//
// É seguro porque os dados são MENSAGENS SANITIZADAS (~200 bytes cada), não
// MsgModels (~22KB cada). 100k mensagens = ~20MB — dentro do heap do SW.
// O vazamento original vinha do getMessages instanciando MsgModels; o caminho
// IDB devolve rows crus serializados, que são ~100x menores.
//
// Fluxo: batches chegam → acumula em Map<chatId, unknown[]> → DONE → para cada
// chat: ordena, gera arquivo, baixa, libera.

export interface StreamExportProgress {
  phase: 'scanning' | 'converting' | 'downloading' | 'done' | 'error';
  rowsScanned: number;
  chatsSeen: number;
  currentChat?: string;
  percent: number;
  filesReady?: string[];
  error?: string;
}

export class StreamExporter {
  private chats = new Map<string, unknown[]>();
  private onProgress: ((p: StreamExportProgress) => void) | undefined;
  private cancelled = false;
  appendSeq = 0;
  appendCompleted = 0;

  constructor(onProgress?: (p: StreamExportProgress) => void) {
    this.onProgress = onProgress;
  }

  cancel(): void {
    this.cancelled = true;
  }

  isCancelled(): boolean {
    return this.cancelled;
  }

  /** Consome um batch vindo do renderer (WPP_EXPORT_STREAM_BATCH). */
  appendBatch(chatId: string, messages: unknown[]): Promise<void> {
    if (messages.length === 0) return Promise.resolve();
    this.appendSeq += 1;
    let arr = this.chats.get(chatId);
    if (!arr) {
      arr = [];
      this.chats.set(chatId, arr);
    }
    for (const m of messages) arr.push(m);
    this.appendCompleted += 1;
    return Promise.resolve();
  }

  /** Aguarda todos os appends (no-op: síncrono, mas mantém a interface). */
  async drain(): Promise<void> {
  }

  /** Itera chats acumulados para conversão e download. */
  async *readBack(): AsyncGenerator<{ chatId: string; messages: unknown[] }> {
    let idx = 0;
    for (const [chatId, arr] of this.chats) {
      idx += 1;
      yield { chatId, messages: arr };
      // Libera a referência após entregar (o caller já baixou o arquivo).
      this.chats.delete(chatId);
    }
  }

  /** Limpa tudo (após downloads). */
  async cleanup(): Promise<void> {
    this.chats.clear();
  }

  get chatCount(): number {
    return this.chats.size;
  }

  get totalMessages(): number {
    let n = 0;
    for (const arr of this.chats.values()) n += arr.length;
    return n;
  }
}
