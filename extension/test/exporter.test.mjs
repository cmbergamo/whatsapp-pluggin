import initSqlJs from 'sql.js';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert';

console.log('--- [TESTE EXPORTER] Validando sanitização PII, SQLite Schema e FAQ Turns ---');

// 1. Teste de Sanitização de PII
function sanitizeText(text) {
  if (!text) return '';
  return text
    .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '[CPF]')
    .replace(/\b(?:\d{4}[-\s]?){3}\d{4}\b/g, '[CARTAO]')
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[EMAIL]')
    .replace(/(?:\+?55\s?)?(?:\(?0?[1-9]{2}\)?\s?)(?:9\s?)?\d{4}[-\s]?\d{4}\b/g, '[TELEFONE]');
}

const rawText = 'Meu CPF é 123.456.789-00 e meu email é contato@dominio.com. Ligue para (11) 98765-4321 ou pague com 4532-1111-2222-3333.';
const sanitized = sanitizeText(rawText);
console.log('\n[Teste 1] Sanitização de PII:');
console.log('Original: ', rawText);
console.log('Sanitizado:', sanitized);

assert.ok(!sanitized.includes('123.456.789-00'), 'CPF deve ter sido mascarado');
assert.ok(sanitized.includes('[CPF]'), 'Deve conter [CPF]');
assert.ok(!sanitized.includes('contato@dominio.com'), 'Email deve ter sido mascarado');
assert.ok(sanitized.includes('[EMAIL]'), 'Deve conter [EMAIL]');
assert.ok(!sanitized.includes('98765-4321'), 'Telefone deve ter sido mascarado');
assert.ok(sanitized.includes('[TELEFONE]'), 'Deve conter [TELEFONE]');
assert.ok(!sanitized.includes('4532-1111-2222-3333'), 'Cartão deve ter sido mascarado');
assert.ok(sanitized.includes('[CARTAO]'), 'Deve conter [CARTAO]');
console.log('✓ Sanitização PII validada com sucesso');

// 2. Teste do Banco SQLite e View v_faq_turnos
async function testSqliteGeneration() {
  console.log('\n[Teste 2] Gerando banco SQLite WASM...');
  const wasmPath = path.resolve('extension/vendor/sql-wasm.wasm');
  const wasmBinary = fs.readFileSync(wasmPath);

  const SQL = await initSqlJs({
    wasmBinary
  });

  const db = new SQL.Database();

  // Cria schema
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

  // Insere dados de teste simulando conversa com pergunta e resposta citada
  db.run(`
    INSERT INTO chats VALUES ('5511999991111@c.us', 'Cliente Teste', 0, 1710000000);
    
    INSERT INTO messages VALUES (
      'msg_1', '5511999991111@c.us', '5511999991111@c.us', 0,
      'Como funciona a política de devolução?', 'chat', 1710000100, '2025-01-01T10:00:00Z', NULL, NULL
    );

    INSERT INTO messages VALUES (
      'msg_2', '5511999991111@c.us', 'me', 1,
      'Você tem até 7 dias corridos para solicitar devolução sem custos.', 'chat', 1710000200, '2025-01-01T10:05:00Z', 'msg_1', 'Como funciona a política de devolução?'
    );
  `);

  // Valida contagem de chats
  const chatCountRes = db.exec('SELECT COUNT(*) as total FROM chats');
  assert.strictEqual(chatCountRes[0].values[0][0], 1, 'Total de chats deve ser 1');

  // Valida contagem de mensagens
  const msgCountRes = db.exec('SELECT COUNT(*) as total FROM messages');
  assert.strictEqual(msgCountRes[0].values[0][0], 2, 'Total de mensagens deve ser 2');

  // Valida View de FAQ Turnos
  const faqRes = db.exec('SELECT pergunta_cliente, resposta_atendente FROM v_faq_turnos');
  assert.strictEqual(faqRes.length, 1, 'View deve retornar resultados');
  const [pergunta, resposta] = faqRes[0].values[0];
  assert.strictEqual(pergunta, 'Como funciona a política de devolução?');
  assert.strictEqual(resposta, 'Você tem até 7 dias corridos para solicitar devolução sem custos.');

  console.log('✓ View v_faq_turnos retornou par pergunta/resposta correto:');
  console.log('   Pergunta:', pergunta);
  console.log('   Resposta:', resposta);

  // Testa exportação binária
  const binary = db.export();
  assert.ok(binary.byteLength > 0, 'O banco exportado deve ter tamanho > 0 bytes');
  console.log(`✓ Binário SQLite gerado com sucesso: ${binary.byteLength} bytes`);

  db.close();
  console.log('✓ Testes de sanitização PII e schema SQLite concluídos');
}

// 3. Deduplicação na paginação (âncora inclusiva do WPP.chat.getMessages)
async function testPaginationDedup() {
  console.log('\n[Teste 3] Deduplicação de mensagens na paginação (âncora inclusiva)...');
  const { DatasetExporter } = await import('../src/background/exporter.ts');

  const chat = {
    id: '5511999991111@c.us',
    name: 'Cliente Teste',
    isGroup: false,
    unreadCount: 0,
    timestamp: 1710002500
  };

  const TOTAL = 250;
  // Ordem decrescente (índice 0 = mais recente), como direction: 'before'
  const allMessages = [];
  for (let i = TOTAL; i >= 1; i--) {
    allMessages.push({
      id: `true_${chat.id}_${i}@false`,
      chatId: chat.id,
      from: chat.id,
      to: 'me',
      body: `Mensagem ${i}`,
      type: 'chat',
      timestamp: 1710000000 + i,
      datetime: new Date((1710000000 + i) * 1000).toISOString(),
      fromMe: false,
      isGroup: false,
      hasMedia: false
    });
  }

  let calls = 0;
  const exporter = new DatasetExporter({
    getChats: async () => [chat],
    getMessages: async (_chatId, count, before) => {
      calls++;
      if (!before) return allMessages.slice(0, count);
      const anchorIndex = allMessages.findIndex((m) => m.id === before);
      if (anchorIndex === -1) return [];
      // Reproduz o comportamento do wa-js: a mensagem âncora é inclusa
      return allMessages.slice(anchorIndex, anchorIndex + count);
    }
  });

  const filter = { scope: 'all', sanitizePii: false, includeQuotedFaq: false };
  const { messages } = await exporter.fetchAllData(filter);

  const uniqueIds = new Set(messages.map((m) => m.id));
  assert.strictEqual(
    messages.length,
    TOTAL,
    `Esperava ${TOTAL} mensagens únicas, obtive ${messages.length} (duplicatas na fronteira de páginas)`
  );
  assert.strictEqual(uniqueIds.size, TOTAL, 'Nenhum id de mensagem pode se repetir');
  for (let i = 1; i < messages.length; i++) {
    assert.ok(
      messages[i].timestamp >= messages[i - 1].timestamp,
      'Mensagens devem permanecer ordenadas por timestamp'
    );
  }

  // Dataset JSON precisa sair deduplicado, inclusive se o chamador repassar cópias
  const dataset = exporter.generateJsonDataset([chat], [...messages, messages[0]], filter);
  assert.strictEqual(dataset.messages.length, TOTAL, 'generateJsonDataset deve remover duplicatas');
  assert.strictEqual(
    dataset.metadata.totalMessages,
    TOTAL,
    'metadata.totalMessages deve refletir mensagens únicas'
  );

  console.log(
    `✓ ${messages.length} mensagens únicas em ${calls} chamadas paginadas ` +
      '(252 brutas - 2 âncoras repetidas = 250)'
  );
}

// 4. Guarda contra paginação estagnada (provider repetindo a mesma página)
async function testPaginationStallGuard() {
  console.log('\n[Teste 4] Guarda de paginação estagnada (página repetida pelo provider)...');
  const { DatasetExporter } = await import('../src/background/exporter.ts');

  const chat = {
    id: '5511888882222@c.us',
    name: 'Cliente Estagnado',
    isGroup: false,
    unreadCount: 0,
    timestamp: 1710009999
  };

  const page = [];
  for (let i = 100; i >= 1; i--) {
    page.push({
      id: `true_${chat.id}_${i}@false`,
      chatId: chat.id,
      from: chat.id,
      to: 'me',
      body: `Msg ${i}`,
      type: 'chat',
      timestamp: 1710005000 + i,
      datetime: new Date((1710005000 + i) * 1000).toISOString(),
      fromMe: false,
      isGroup: false,
      hasMedia: false
    });
  }

  let calls = 0;
  const exporter = new DatasetExporter({
    getChats: async () => [chat],
    getMessages: async (_chatId, count) => {
      calls++;
      // Provider que ignora `before` e sempre devolve a mesma última página
      return page.slice(0, count);
    }
  });

  const { messages } = await exporter.fetchAllData({
    scope: 'all',
    sanitizePii: false,
    includeQuotedFaq: false
  });

  assert.strictEqual(messages.length, 100, `Esperava 100 mensagens únicas, obtive ${messages.length}`);
  assert.strictEqual(new Set(messages.map((m) => m.id)).size, 100, 'Sem duplicatas quando a página não avança');
  assert.strictEqual(calls, 2, `Guarda deve encerrar após detectar estagnação (2 chamadas), houve ${calls}`);

  console.log(`✓ Paginação estagnada encerrou em ${calls} chamadas sem duplicar mensagens`);
}

async function testPartialPageContinuation() {
  console.log('\n[Teste 5] Página parcial com histórico restante: retry recupera tudo...');

  const { DatasetExporter } = await import('../src/background/exporter.ts');

  const chat = {
    id: '5511888887777@c.us',
    name: 'Histórico Longo',
    isGroup: false,
    unreadCount: 0,
    timestamp: 1710003000
  };

  const TOTAL = 260;
  const allMessages = [];
  for (let i = TOTAL; i >= 1; i--) {
    allMessages.push({
      n: i,
      id: `true_${chat.id}_${i}@false`,
      chatId: chat.id,
      from: chat.id,
      to: 'me',
      body: `Mensagem ${i}`,
      type: 'chat',
      timestamp: 1710000000 + i,
      datetime: new Date((1710000000 + i) * 1000).toISOString(),
      fromMe: false,
      isGroup: false,
      hasMedia: false
    });
  }

  // Store em memória só tem as 160 mais recentes (101..260) e a
  // hidratação do store (loadEarlierMsgs) falha nas 2 primeiras tentativas,
  // como acontece quando o WhatsApp Web não consegue puxar do IndexedDB.
  let storeFrom = 101;
  let hydrationFailures = 0;
  let calls = 0;

  const exporter = new DatasetExporter({
    getChats: async () => [chat],
    getMessages: async (_chatId, count, before) => {
      calls++;
      const inStore = () => allMessages.filter((m) => m.n >= storeFrom);

      if (!before) {
        return { messages: inStore().slice(0, count), exhausted: false };
      }

      const list = inStore();
      const idx = list.findIndex((m) => m.id === before);
      if (idx === -1) return { messages: [], exhausted: true };

      let page = list.slice(idx, idx + count);
      if (page.length >= count) return { messages: page, exhausted: false };

      // Falta material no store antes da âncora.
      if (storeFrom > 1) {
        if (hydrationFailures < 2) {
          hydrationFailures += 1;
          // Hidratação falhou: página parcial avisando que há mais histórico.
          return { messages: page, exhausted: false };
        }
        // Hidratação funcionou: store cresce em direção ao início da conversa.
        storeFrom = Math.max(1, storeFrom - 60);
        const grown = inStore();
        const grownIdx = grown.findIndex((m) => m.id === before);
        page = grown.slice(grownIdx, grownIdx + count);
      }

      // Tudo já carregado e mesmo assim incompleto -> fim real da conversa.
      return { messages: page, exhausted: storeFrom === 1 && page.length < count };
    }
  });

  const { messages } = await exporter.fetchAllData({
    scope: 'all',
    sanitizePii: false,
    includeQuotedFaq: false
  });

  const uniqueIds = new Set(messages.map((m) => m.id));
  assert.strictEqual(
    messages.length,
    TOTAL,
    `Esperava as ${TOTAL} mensagens do histórico completo, obtive ${messages.length}`
  );
  assert.strictEqual(uniqueIds.size, TOTAL, 'Sem duplicatas durante os retries');
  assert.ok(calls >= 6, `Paginação deveria ter avançado com retries (>=6 chamadas), houve ${calls}`);
  assert.strictEqual(
    messages[0].body,
    'Mensagem 1',
    'A mensagem mais antiga (Mensagem 1) deve ter sido recuperada'
  );

  console.log(`✓ Histórico completo recuperado (${messages.length}/${TOTAL} msgs em ${calls} chamadas, ${hydrationFailures} falhas de hidratação contornadas)`);
}

// 6. Fluxo fragmentado: um arquivo por chat (listTargetChats + fetchChatMessages)
async function testPerChatExport() {
  console.log('\n[Teste 6] Fluxo por chat: lista filtrada + paginação isolada por conversa...');
  const { DatasetExporter } = await import('../src/background/exporter.ts');

  const contact = { id: '5511888887777@c.us', name: 'Cliente A', isGroup: false, unreadCount: 0, timestamp: 1710002500 };
  const group = { id: '5511123456789@g.us', name: 'Grupo Vendas', isGroup: true, unreadCount: 0, timestamp: 1710002600 };

  // Históricos distintos por chat (a paginação nunca deve misturar conversas)
  const historyByChat = {
    [contact.id]: Array.from({ length: 30 }, (_, i) => ({
      id: `true_${contact.id}_${30 - i}@false`,
      chatId: contact.id,
      from: contact.id,
      to: 'me',
      body: `Contato msg ${30 - i}`,
      type: 'chat',
      timestamp: 1710000000 + (30 - i),
      datetime: new Date((1710000000 + (30 - i)) * 1000).toISOString(),
      fromMe: i % 2 === 0,
      isGroup: false,
      hasMedia: false
    })),
    [group.id]: Array.from({ length: 15 }, (_, i) => ({
      id: `true_${group.id}_${15 - i}@false`,
      chatId: group.id,
      from: '5511000001111@c.us',
      to: group.id,
      body: `Grupo msg ${15 - i}`,
      type: 'chat',
      timestamp: 1710001000 + (15 - i),
      datetime: new Date((1710001000 + (15 - i)) * 1000).toISOString(),
      fromMe: false,
      isGroup: true,
      hasMedia: false
    }))
  };

  const exporter = new DatasetExporter({
    getChats: async () => [contact, group],
    getMessages: async (chatId, count, before) => {
      const all = historyByChat[chatId] ?? [];
      if (!before) return { messages: all.slice(0, count), exhausted: false };
      const anchorIndex = all.findIndex((m) => m.id === before);
      if (anchorIndex === -1) return { messages: [], exhausted: true };
      return { messages: all.slice(anchorIndex, anchorIndex + count), exhausted: anchorIndex + count >= all.length };
    }
  });

  const filter = { scope: 'all', sanitizePii: false, includeQuotedFaq: false };

  // Filtragem por escopo
  const contactsOnly = await exporter.listTargetChats({ ...filter, scope: 'contacts' });
  assert.deepStrictEqual(contactsOnly.map((c) => c.id), [contact.id], 'scope=contacts deve excluir grupos');
  const groupsOnly = await exporter.listTargetChats({ ...filter, scope: 'groups' });
  assert.deepStrictEqual(groupsOnly.map((c) => c.id), [group.id], 'scope=groups deve excluir contatos');
  const allChats = await exporter.listTargetChats(filter);
  assert.strictEqual(allChats.length, 2, 'scope=all deve devolver as duas conversas');

  // Paginação isolada por chat — cada "arquivo" só vê o próprio histórico
  for (const chat of allChats) {
    const expected = historyByChat[chat.id].length;
    const messages = await exporter.fetchChatMessages(chat, filter);
    assert.strictEqual(messages.length, expected, `${chat.name}: esperava ${expected} mensagens`);

    for (const msg of messages) {
      assert.strictEqual(msg.chatId, chat.id, `${chat.name}: mensagem de outra conversa contaminou o lote`);
    }

    // Dataset do "arquivo" deste chat
    const dataset = exporter.generateJsonDataset([chat], messages, filter);
    assert.strictEqual(dataset.chats.length, 1, 'Dataset por chat deve conter exatamente 1 chat');
    assert.strictEqual(dataset.metadata.totalChats, 1, 'metadata.totalChats deve ser 1');
    assert.strictEqual(dataset.metadata.totalMessages, expected, 'metadata.totalMessages por chat');
  }

  console.log('✓ Filtragem de escopo, paginação isolada e dataset por chat validados');
}

testSqliteGeneration()
  .then(() => testPaginationDedup())
  .then(() => testPaginationStallGuard())
  .then(() => testPartialPageContinuation())
  .then(() => testPerChatExport())
  .then(() => {
    console.log('\n🎉 TODOS OS TESTES DO EXPORTER PASSARAM COM SUCESSO!\n');
  })
  .catch((err) => {
    console.error('❌ Falha nos testes do Exporter:', err);
    process.exit(1);
  });
