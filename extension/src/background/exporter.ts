import initSqlJs, { type Database } from 'sql.js';
import type { ChatSummary, InboundMessageEvent, ExportFilterOptions } from '../types';

export interface ExportProgress {
  phase: 'fetching_chats' | 'fetching_messages' | 'building_dataset' | 'done' | 'error';
  totalChats: number;
  processedChats: number;
  totalMessages: number;
  currentChatName: string;
  percent: number;
}

export interface JsonDatasetOutput {
  metadata: {
    exportedAt: string;
    totalChats: number;
    totalMessages: number;
    filters: ExportFilterOptions;
    version: string;
  };
  chats: ChatSummary[];
  messages: InboundMessageEvent[];
  faqTurns: Array<{
    userQuestion: string;
    agentAnswer: string;
    chatId: string;
    datetime: string;
  }>;
}

export type ProgressCallback = (progress: ExportProgress) => void;

/** Página devolvida pelo content script na paginação de mensagens. */
export interface ExporterMessagesPage {
  messages: InboundMessageEvent[];
  /**
   * true quando o WhatsApp Web confirmou que não há mais histórico antigo
   * (`chat.msgs.msgLoadState.noEarlierMsgs`). Permite distinguir "fim real da
   * conversa" de "falha temporária na hidratação do store": sem isso ou
   * perde-se mensagens (corte cedo) ou refaz-se chamadas sem necessidade.
   */
  exhausted?: boolean;
}

export interface ExporterDataProvider {
  getChats: () => Promise<ChatSummary[]>;
  getMessages: (
    chatId: string,
    count: number,
    before?: string
  ) => Promise<ExporterMessagesPage | InboundMessageEvent[]>;
}

export class DatasetExporter {
  private dataProvider: ExporterDataProvider;

  /**
   * Teto de segurança de mensagens coletadas POR CONVERSA. Protege contra um
   * único chat gigante (ex: grupo com 1M de mensagens) estourar a memória do
   * renderer do WhatsApp DURANTE a hidratação — antes de podermos liberar.
   * Ao atingir, a conversa é exportada parcialmente com aviso, em vez de
   * derrubar a aba (Out of Memory). Não é um limite de negócio: 20k msgs
   * ≈ o que um chat de uso intenso acumula e o que o renderer comporta
   * hidratado sem degradar a página (limite prático observado nos crashes).
   */
  private static readonly MAX_MESSAGES_PER_CHAT = 20000;

  constructor(dataProvider: ExporterDataProvider) {
    this.dataProvider = dataProvider;
  }

  /** Espera entre tentativas de paginação quando o store vem incompleto. */
  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  public sanitizeText(text: string): string {
    if (!text) return '';
    return text
      // CPF brasileiro (formatado ou puro com 11 dígitos)
      .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '[CPF]')
      // Cartão de crédito
      .replace(/\b(?:\d{4}[-\s]?){3}\d{4}\b/g, '[CARTAO]')
      // E-mail
      .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[EMAIL]')
      // Telefones brasileiros internacionais ou locais (+55 11 99999-9999, (11) 98888-8888, etc)
      .replace(/(?:\+?55\s?)?(?:\(?0?[1-9]{2}\)?\s?)(?:9\s?)?\d{4}[-\s]?\d{4}\b/g, '[TELEFONE]');
  }

  public sanitizeEvent(msg: InboundMessageEvent, sanitizePii: boolean): InboundMessageEvent {
    if (!sanitizePii) return msg;

    return {
      ...msg,
      body: this.sanitizeText(msg.body),
      quotedMsgBody: msg.quotedMsgBody ? this.sanitizeText(msg.quotedMsgBody) : undefined,
      senderName: msg.senderName ? '[USUARIO]' : ''
    };
  }

  /** Chave de unicidade de uma mensagem (id MsgKey; fallback composto sem id). */
  private buildMessageKey(msg: InboundMessageEvent): string {
    return (
      msg.id ||
      [msg.chatId, msg.timestamp, msg.from, msg.fromMe, msg.body].join('|')
    );
  }

  /** Remove mensagens repetidas preservendo a primeira ocorrência. */
  public dedupeMessages(messages: InboundMessageEvent[]): InboundMessageEvent[] {
    const seen = new Set<string>();
    const unique: InboundMessageEvent[] = [];
    for (const msg of messages) {
      const key = this.buildMessageKey(msg);
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push(msg);
    }
    return unique;
  }

  /** Lista de chats alvo aplicando o escopo do filtro. */
  public async listTargetChats(options: ExportFilterOptions): Promise<ChatSummary[]> {
    const allChats = await this.dataProvider.getChats();

    // Filtra pelo escopo desejado
    return allChats.filter((c) => {
      if (options.scope === 'contacts' && c.isGroup) return false;
      if (options.scope === 'groups' && !c.isGroup) return false;
      return true;
    });
  }

  /**
   * Paginação completa de UMA conversa até esgotar o histórico disponível no
   * navegador (IndexedDB do WhatsApp Web). Sem teto fixo: só para quando o
   * provider não devolve mais mensagens ou a âncora deixa de avançar.
   *
   * Usado pelo fluxo fragmentado (um arquivo por chat) e pelo fetchAllData
   * legado (bridge). O `seenMessageKeys` permite dedupe compartilhado quando
   * o chamador itera várias conversas.
   */
  public async fetchChatMessages(
    chat: ChatSummary,
    options: ExportFilterOptions,
    seenMessageKeys: Set<string> = new Set<string>(),
    onBatch?: (loadedCount: number) => void
  ): Promise<InboundMessageEvent[]> {
    const chatName = chat.name || chat.id;
    const collectedMessages: InboundMessageEvent[] = [];

    const startTimestamp = options.startDate ? Math.floor(new Date(options.startDate).getTime() / 1000) : 0;
    const endTimestamp = options.endDate ? Math.floor(new Date(options.endDate).getTime() / 1000) : Infinity;

    try {
      // Busca paginada por lotes de 100 mensagens até esgotar o histórico.
      let lastMessageId: string | undefined;
      // Guarda de segurança apenas contra bug de loop (100k páginas de 100
      // = 10M de mensagens numa única conversa; inatingível em uso real).
      let pagesFetched = 0;
      // Tentativas extras quando o store veio incompleto mas o WhatsApp
      // confirmou que ainda há histórico (falha temporária de hidratação).
      let hydrationRetries = 0;

      for (;;) {
        const page = await this.dataProvider.getMessages(chat.id, 100, lastMessageId);
        const batch = Array.isArray(page) ? page : (page?.messages ?? []);
        // undefined = provider legado que não informa o estado; nesse caso
        // mantém o comportamento antigo (encerra sem novas tentativas).
        const exhausted = Array.isArray(page) ? undefined : page?.exhausted;
        const canRetry = exhausted === false;

        if (batch.length === 0) {
          if (!canRetry || hydrationRetries >= 3) {
            break;
          }
          hydrationRetries += 1;
          await this.sleep(1500);
          continue;
        }
        pagesFetched += 1;
        if (pagesFetched > 100000) {
          console.warn(`[Exporter] Guarda de segurança atingida em ${chatName} (${pagesFetched} páginas).`);
          break;
        }

        // Rede de segurança contra chat gigante: a hidratação vai carregando
        // no renderer do WhatsApp a cada página; se a conversa crescer além
        // do teto, cortamos antes de estourar a memória da aba (OOM).
        if (collectedMessages.length >= DatasetExporter.MAX_MESSAGES_PER_CHAT) {
          console.warn(
            `[Exporter] Conversa ${chatName} excedeu o teto de segurança ` +
              `(${DatasetExporter.MAX_MESSAGES_PER_CHAT} mensagens); exportando parcial para evitar OOM.`
          );
          break;
        }

        for (const rawMsg of batch) {
          if (rawMsg.timestamp < startTimestamp || rawMsg.timestamp > endTimestamp) {
            continue;
          }

          // O WPP.chat.getMessages({ direction: 'before', id }) inclui a
          // mensagem âncora (o `before` passado) no resultado, repetindo 1
          // mensagem na fronteira de cada página. Descarta qualquer mensagem
          // já coletada (por id; fallback de composição se id estiver vazio).
          const messageKey = this.buildMessageKey(rawMsg);
          if (seenMessageKeys.has(messageKey)) {
            continue;
          }
          seenMessageKeys.add(messageKey);

          collectedMessages.push(this.sanitizeEvent(rawMsg, options.sanitizePii));
        }

        onBatch?.(collectedMessages.length);

        // Com direction: 'before' o batch vem em ordem decrescente e o
        // último elemento é o mais antigo. Ao cruzar o limite inferior da
        // faixa de datas, todas as páginas seguintes são ainda mais antigas
        // — encerra a conversa sem varrer anos inteiros sem necessidade.
        const oldestInBatch = batch[batch.length - 1];
        if (oldestInBatch && oldestInBatch.timestamp < startTimestamp) {
          break;
        }

        const nextAnchor = oldestInBatch?.id ?? '';
        // Sem âncora nova (mensagem sem id ou página repetida pelo provider):
        // não há como avançar. Se o WhatsApp ainda informa que há histórico
        // (`exhausted === false`), a âncora parou por falha temporária na
        // hidratação do store — tenta de novo antes de desistir.
        if (!nextAnchor || nextAnchor === lastMessageId) {
          if (!canRetry || hydrationRetries >= 3) {
            break;
          }
          hydrationRetries += 1;
          await this.sleep(1500);
          continue;
        }
        hydrationRetries = 0;
        lastMessageId = nextAnchor;

        // NOTA: página parcial NÃO encerra a conversa. O injected tenta
        // hidratar o MsgStore (loadEarlierMsgs) antes de responder, mas essa
        // hidratação pode falhar por rede/API sem que o histórico esteja
        // esgotado. Cortar aqui perderia mensagens antigas em silêncio.
        // O fim real aparece como página vazia ou âncora estagnada acima.
      }
    } catch (err: unknown) {
      const errorMsg = err instanceof Error ? err.message : String(err);
      console.warn(`[DatasetExporter] Erro ao obter mensagens do chat ${chatName}:`, errorMsg);
    }

    // Ordenação cronológica ascendente
    collectedMessages.sort((a, b) => a.timestamp - b.timestamp);
    return collectedMessages;
  }

  /**
   * Versão agregada (compatível com o bridge): processa todas as conversas e
   * devolve o dataset completo em memória. Para exportações grandes prefira o
   * fluxo fragmentado (fetchChatMessages + um arquivo por chat) — acumular o
   * histórico inteiro estoura o heap do navegador (Out of Memory).
   */
  public async fetchAllData(
    options: ExportFilterOptions,
    onProgress?: ProgressCallback
  ): Promise<{ chats: ChatSummary[]; messages: InboundMessageEvent[] }> {
    if (onProgress) {
      onProgress({
        phase: 'fetching_chats',
        totalChats: 0,
        processedChats: 0,
        totalMessages: 0,
        currentChatName: 'Obtendo lista de conversas...',
        percent: 0
      });
    }

    const targetChats = await this.listTargetChats(options);
    const totalChats = targetChats.length;
    const collectedMessages: InboundMessageEvent[] = [];
    // Unicidade global de mensagens na exportação (ids são MsgKey serializados,
    // únicos entre conversas). Evita duplicatas vindas da paginação e de chats
    // repetidos na lista de conversas.
    const seenMessageKeys = new Set<string>();

    for (let i = 0; i < totalChats; i++) {
      const chat = targetChats[i];
      const chatName = chat.name || chat.id;

      if (onProgress) {
        onProgress({
          phase: 'fetching_messages',
          totalChats,
          processedChats: i + 1,
          totalMessages: collectedMessages.length,
          currentChatName: chatName,
          percent: Math.floor(((i + 1) / totalChats) * 85)
        });
      }

      const chatMessages = await this.fetchChatMessages(chat, options, seenMessageKeys, (loadedCount) => {
        // Progresso por lote: em conversas com histórico de anos a barra
        // não pode ficar parada no % do chat enquanto lotes chegam.
        const running = collectedMessages.length + loadedCount;
        onProgress?.({
          phase: 'fetching_messages',
          totalChats,
          processedChats: i + 1,
          totalMessages: running,
          currentChatName: `${chatName} (${running.toLocaleString('pt-BR')} mensagens)`,
          percent: Math.floor(((i + 1) / totalChats) * 85)
        });
      });

      for (const msg of chatMessages) {
        collectedMessages.push(msg);
      }
    }

    return {
      chats: targetChats,
      messages: collectedMessages
    };
  }

  public generateJsonDataset(
    chats: ChatSummary[],
    messages: InboundMessageEvent[],
    options: ExportFilterOptions
  ): JsonDatasetOutput {
    // Deduplicação defensiva: garante dataset e totalMessages livres de
    // repetições mesmo quando o chamador repassa mensagens cruas.
    const uniqueMessages = this.dedupeMessages(messages);

    // Monta pares pergunta/resposta baseados em quoted_msg_id
    const messageMap = new Map<string, InboundMessageEvent>();
    for (const msg of uniqueMessages) {
      if (msg.id) {
        messageMap.set(msg.id, msg);
      }
    }

    const faqTurns: Array<{ userQuestion: string; agentAnswer: string; chatId: string; datetime: string }> = [];

    for (const msg of uniqueMessages) {
      if (msg.fromMe && msg.quotedMsgId && messageMap.has(msg.quotedMsgId)) {
        const userMsg = messageMap.get(msg.quotedMsgId);
        if (userMsg && !userMsg.fromMe && userMsg.body && msg.body) {
          faqTurns.push({
            userQuestion: userMsg.body,
            agentAnswer: msg.body,
            chatId: msg.chatId,
            datetime: msg.datetime
          });
        }
      }
    }

    return {
      metadata: {
        exportedAt: new Date().toISOString(),
        totalChats: chats.length,
        totalMessages: uniqueMessages.length,
        filters: options,
        version: '1.0.0'
      },
      chats,
      messages: uniqueMessages,
      faqTurns
    };
  }

  public async generateSqliteDatabase(
    chats: ChatSummary[],
    messages: InboundMessageEvent[]
  ): Promise<Uint8Array> {
    const wasmUrl = typeof chrome !== 'undefined' && chrome.runtime?.getURL
      ? chrome.runtime.getURL('vendor/sql-wasm.wasm')
      : 'vendor/sql-wasm.wasm';

    const SQL = await initSqlJs({
      locateFile: () => wasmUrl
    });

    const db: Database = new SQL.Database();

    // Criação das tabelas e índices
    db.run(`
      CREATE TABLE chats (
        id TEXT PRIMARY KEY,
        name TEXT,
        is_group INTEGER,
        last_activity INTEGER
      );

      CREATE TABLE messages (
        id TEXT PRIMARY KEY,
        chat_id TEXT,
        sender TEXT,
        from_me INTEGER,
        body TEXT,
        type TEXT,
        timestamp INTEGER,
        datetime TEXT,
        quoted_msg_id TEXT,
        quoted_msg_body TEXT,
        FOREIGN KEY(chat_id) REFERENCES chats(id)
      );

      CREATE INDEX idx_messages_chat_id ON messages(chat_id);
      CREATE INDEX idx_messages_timestamp ON messages(timestamp);
      CREATE INDEX idx_messages_quoted ON messages(quoted_msg_id);

      CREATE VIEW v_faq_turnos AS
      SELECT
        m_user.body AS pergunta_cliente,
        m_bot.body AS resposta_atendente,
        m_user.chat_id,
        m_bot.datetime
      FROM messages m_user
      JOIN messages m_bot ON m_bot.quoted_msg_id = m_user.id
      WHERE m_user.from_me = 0 AND m_bot.from_me = 1;
    `);

    // Inserção em transação para alta performance
    db.run('BEGIN TRANSACTION;');

    const insertChat = db.prepare('INSERT OR REPLACE INTO chats (id, name, is_group, last_activity) VALUES (?, ?, ?, ?)');
    for (const chat of chats) {
      insertChat.run([chat.id, chat.name, chat.isGroup ? 1 : 0, chat.timestamp]);
    }
    insertChat.free();

    const insertMsg = db.prepare(`
      INSERT OR REPLACE INTO messages (
        id, chat_id, sender, from_me, body, type, timestamp, datetime, quoted_msg_id, quoted_msg_body
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    for (const msg of messages) {
      insertMsg.run([
        msg.id,
        msg.chatId,
        msg.from,
        msg.fromMe ? 1 : 0,
        msg.body,
        msg.type,
        msg.timestamp,
        msg.datetime,
        msg.quotedMsgId ?? null,
        msg.quotedMsgBody ?? null
      ]);
    }
    insertMsg.free();

    db.run('COMMIT;');

    const binaryData = db.export();
    db.close();
    return binaryData;
  }
}
