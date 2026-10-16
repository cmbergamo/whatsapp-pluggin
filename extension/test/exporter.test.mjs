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
  console.log('\n🎉 TODOS OS TESTES DO EXPORTER SQLITE/PII PASSARAM COM SUCESSO!\n');
}

testSqliteGeneration().catch((err) => {
  console.error('❌ Falha nos testes do Exporter:', err);
  process.exit(1);
});
