import { spawn } from 'node:child_process';
import { WebSocket } from 'ws';
import assert from 'node:assert';

const PORT = 38081;
const API_KEY = 'test-secret-key-123';
const BASE_URL = `http://127.0.0.1:${PORT}`;

console.log('--- [TESTE E2E] Iniciando validação do Bridge Local ---');

// 1. Inicia processo do servidor Bridge
const bridgeProc = spawn('node', ['dist/server.js', '--port', String(PORT), '--key', API_KEY], {
  cwd: './bridge',
  stdio: ['ignore', 'pipe', 'pipe']
});

bridgeProc.stdout.on('data', (d) => {
  console.log(`[Bridge Server Log] ${d.toString().trim()}`);
});

bridgeProc.stderr.on('data', (d) => {
  console.error(`[Bridge Server Err] ${d.toString().trim()}`);
});

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForServer(url, timeoutMs = 6000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      // Aguarda
    }
    await sleep(200);
  }
  throw new Error(`Timeout de ${timeoutMs}ms aguardando servidor subir em ${url}`);
}

async function runTests() {
  try {
    // Aguarda servidor subir com readiness polling
    await waitForServer(`${BASE_URL}/health`);

    // Teste 1: GET /health (público)
    console.log('\n[Teste 1] Testando GET /health...');
    const healthRes = await fetch(`${BASE_URL}/health`);
    assert.strictEqual(healthRes.status, 200, 'GET /health deve retornar 200');
    const healthData = await healthRes.json();
    assert.strictEqual(healthData.status, 'ok');
    assert.strictEqual(healthData.extensionConnected, false);
    console.log('✓ GET /health OK:', healthData);

    // Teste 2: Proteção de rota sem API Key
    console.log('\n[Teste 2] Testando autenticação 401 sem X-API-Key...');
    const unauthRes = await fetch(`${BASE_URL}/api/chats`);
    assert.strictEqual(unauthRes.status, 401, 'Deve retornar 401 sem autenticação');
    console.log('✓ 401 Unauthorized verificado com sucesso');

    // Teste 3: Rota protegida com API Key sem extensão conectada (deve retornar 503)
    console.log('\n[Teste 3] Testando 503 quando extensão não conectada...');
    const noExtRes = await fetch(`${BASE_URL}/api/messages/send`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': API_KEY
      },
      body: JSON.stringify({
        to: '5511999999999',
        message: 'Teste sem extensao'
      })
    });
    assert.strictEqual(noExtRes.status, 503, 'Deve retornar 503 Service Unavailable');
    console.log('✓ 503 Service Unavailable verificado');

    // Teste 4: Conectar WebSocket simulador da extensão
    console.log('\n[Teste 4] Conectando Mock da Extensão via WebSocket...');
    const extWs = new WebSocket(`ws://127.0.0.1:${PORT}/ws/extension?token=${API_KEY}`);
    let lastSendPayload = null;
    
    await new Promise((resolve, reject) => {
      extWs.on('open', resolve);
      extWs.on('error', reject);
    });
    console.log('✓ Extensão conectada ao Bridge');

    // Ouvinte para responder comandos vindos do Bridge
    extWs.on('message', (msg) => {
      const parsed = JSON.parse(msg.toString());
      if (parsed.action === 'SEND_MESSAGE') {
        lastSendPayload = parsed.payload;
        extWs.send(JSON.stringify({
          id: parsed.id,
          action: parsed.action,
          success: true,
          data: {
            queueId: 'mock_q_123',
            messageId: 'mock_msg_456'
          }
        }));
      }
    });

    // Teste 5: Conectar cliente externo de eventos em /ws/events
    console.log('\n[Teste 5] Conectando cliente externo em /ws/events...');
    const eventsWs = new WebSocket(`ws://127.0.0.1:${PORT}/ws/events?token=${API_KEY}`);
    let receivedEvent = null;

    eventsWs.on('message', (d) => {
      const parsed = JSON.parse(d.toString());
      if (parsed.event === 'message.received') {
        receivedEvent = parsed;
      }
    });

    await new Promise((resolve, reject) => {
      eventsWs.on('open', resolve);
      eventsWs.on('error', reject);
    });
    console.log('✓ Cliente de eventos conectado com sucesso');

    // Teste 6: Verificar /health com extensão conectada
    console.log('\n[Teste 6] Validando /health com extensão conectada...');
    const healthConnectedRes = await fetch(`${BASE_URL}/health`);
    const healthConnectedData = await healthConnectedRes.json();
    assert.strictEqual(healthConnectedData.extensionConnected, true);
    console.log('✓ Status reporta extensão conectada: true');

    // Teste 7: Disparar envio de mensagem via REST API
    console.log('\n[Teste 7] Enviando mensagem via POST /api/messages/send...');
    const sendRes = await fetch(`${BASE_URL}/api/messages/send`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': API_KEY
      },
      body: JSON.stringify({
        to: '5511988887777',
        message: 'Teste com extensao simulada',
        priority: 'high'
      })
    });
    assert.strictEqual(sendRes.status, 202, 'Deve retornar 202 Accepted');
    const sendData = await sendRes.json();
    assert.strictEqual(sendData.status, 'queued');
    assert.strictEqual(sendData.queueId, 'mock_q_123');
    console.log('✓ Mensagem enfileirada e aceita:', sendData);

    // Teste 8: Transmissão de eventos em tempo real da extensão para clientes externos
    console.log('\n[Teste 8] Simulando evento de mensagem recebida no WhatsApp...');
    extWs.send(JSON.stringify({
      event: 'message.received',
      timestamp: Date.now(),
      data: {
        id: 'msg_recv_999',
        from: '5511977776666@c.us',
        body: 'Olá, qual o horário de funcionamento?',
        fromMe: false
      }
    }));

    // Aguarda propagação no WebSocket de eventos
    await sleep(500);
    assert.ok(receivedEvent !== null, 'Cliente de eventos deve ter recebido o evento');
    assert.strictEqual(receivedEvent.data.id, 'msg_recv_999');
    console.log('✓ Evento transmitido em tempo real para cliente externo com sucesso:', receivedEvent);

    // Teste 9: Envio de ANEXO via API (apenas attachment, sem texto)
    console.log('\n[Teste 9] Enviando ANEXO via POST /api/messages/send...');
    lastSendPayload = null;
    const sendMediaRes = await fetch(`${BASE_URL}/api/messages/send`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': API_KEY
      },
      body: JSON.stringify({
        to: '5511988887777',
        attachment: {
          url: 'https://example.com/contrato.pdf',
          mimetype: 'application/pdf',
          filename: 'contrato.pdf',
          caption: 'Segue o contrato'
        },
        priority: 'normal'
      })
    });
    assert.strictEqual(sendMediaRes.status, 202, 'Anexo deve ser aceito com 202');
    const sendMediaData = await sendMediaRes.json();
    assert.strictEqual(sendMediaData.status, 'queued');
    assert.ok(lastSendPayload && lastSendPayload.attachment, 'Bridge deve repassar o attachment à extensão');
    assert.strictEqual(lastSendPayload.attachment.url, 'https://example.com/contrato.pdf');
    assert.strictEqual(lastSendPayload.attachment.mimetype, 'application/pdf');
    assert.strictEqual(lastSendPayload.message, undefined, 'Sem texto, "message" deve ser undefined');
    console.log('✓ Anexo enfileirado e repassado:', lastSendPayload);

    // Teste 10: base64 puro também é aceito
    console.log('\n[Teste 10] Enviando anexo em base64 puro...');
    const sendBase64Res = await fetch(`${BASE_URL}/api/messages/send`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': API_KEY
      },
      body: JSON.stringify({
        to: '5511988887777',
        attachment: { base64: 'aGVsbG8=', mimetype: 'image/png' }
      })
    });
    assert.strictEqual(sendBase64Res.status, 202, 'base64 deve ser aceito com 202');
    assert.strictEqual(lastSendPayload.attachment.base64, 'aGVsbG8=');
    console.log('✓ Anexo base64 aceito');

    // Teste 11: payloads inválidos devem retornar 400
    console.log('\n[Teste 11] Validando rejeições (400)...');
    const badAttachmentRes = await fetch(`${BASE_URL}/api/messages/send`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': API_KEY
      },
      body: JSON.stringify({ to: '5511988887777', attachment: { mimetype: 'image/png' } })
    });
    assert.strictEqual(badAttachmentRes.status, 400, 'Anexo sem url/base64 deve retornar 400');

    const emptySendRes = await fetch(`${BASE_URL}/api/messages/send`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-API-Key': API_KEY
      },
      body: JSON.stringify({ to: '5511988887777' })
    });
    assert.strictEqual(emptySendRes.status, 400, 'Sem "message" e sem "attachment" deve retornar 400');
    console.log('✓ Rejeições de anexo OK');

    // Fecha conexões
    extWs.close();
    eventsWs.close();
    console.log('\n🎉 TODOS OS TESTES DO BRIDGE LOCAL PASSARAM COM SUCESSO!\n');

  } finally {
    bridgeProc.kill('SIGTERM');
  }
}

runTests().catch((err) => {
  console.error('❌ Falha nos testes do Bridge:', err);
  bridgeProc.kill('SIGTERM');
  process.exit(1);
});
