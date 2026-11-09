import Fastify from 'fastify';
import cors from '@fastify/cors';
import { WebSocketServer, WebSocket } from 'ws';
import { parseBridgeConfig } from './config.js';
import { WebSocketManager } from './ws-manager.js';
import type { SendMessagePayload, ExportPayload } from './types.js';

const config = parseBridgeConfig();
const startTime = Date.now();

const fastify = Fastify({
  logger: false
});

await fastify.register(cors, {
  origin: true
});

const wsManager = new WebSocketManager();

// Validação de Chave de API
fastify.addHook('onRequest', async (request, reply) => {
  // Ignora /health e conexões websocket tratadas no upgrade
  if (request.url.startsWith('/health') || request.url.startsWith('/ws/')) {
    return;
  }

  if (!config.apiKey) {
    return;
  }

  const queryObj = (request.query && typeof request.query === 'object' ? request.query : {}) as Record<string, string>;
  const reqKey = request.headers['x-api-key'] || queryObj.key || queryObj.token;

  if (reqKey !== config.apiKey) {
    return reply.status(401).send({
      statusCode: 401,
      error: 'Unauthorized',
      message: 'Chave de API inválida ou ausente (esperado cabeçalho X-API-Key)'
    });
  }
});

// 1. GET /health
fastify.get('/health', async (_request, reply) => {
  return reply.send({
    status: 'ok',
    extensionConnected: wsManager.isExtensionConnected(),
    whatsappAuthenticated: wsManager.getWhatsAppAuthenticated(),
    uptime: Math.floor((Date.now() - startTime) / 1000)
  });
});

// 2. POST /api/messages/send
fastify.post('/api/messages/send', async (request, reply) => {
  const body = (request.body && typeof request.body === 'object' ? request.body : {}) as SendMessagePayload;

  const hasMessage = typeof body.message === 'string' && body.message.length > 0;
  const attachment = body.attachment;
  const hasAttachment = Boolean(attachment && (attachment.url || attachment.base64));

  if (!body.to || (!hasMessage && !hasAttachment)) {
    return reply.status(400).send({
      statusCode: 400,
      error: 'Bad Request',
      message: 'Informe "to" e ("message" ou "attachment" com "url"/"base64")'
    });
  }

  if (!wsManager.isExtensionConnected()) {
    return reply.status(503).send({
      statusCode: 503,
      error: 'Service Unavailable',
      message: 'Extensão do WhatsApp Web não conectada ao Bridge'
    });
  }

  try {
    const result = await wsManager.sendCommand<{ queueId: string; messageId: string }>(
      'SEND_MESSAGE',
      {
        to: body.to,
        message: hasMessage ? body.message : undefined,
        attachment: hasAttachment ? attachment : undefined,
        priority: body.priority || 'normal',
        simulateTyping: body.simulateTyping ?? true
      }
    );

    return reply.status(202).send({
      status: 'queued',
      queueId: result.queueId,
      messageId: result.messageId,
      estimatedDelayMs: 2500
    });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    return reply.status(500).send({
      statusCode: 500,
      error: 'Internal Server Error',
      message: errorMsg
    });
  }
});

// 3. GET /api/chats
fastify.get('/api/chats', async (_request, reply) => {
  if (!wsManager.isExtensionConnected()) {
    return reply.status(503).send({
      statusCode: 503,
      error: 'Service Unavailable',
      message: 'Extensão do WhatsApp Web não conectada ao Bridge'
    });
  }

  try {
    const chats = await wsManager.sendCommand('FETCH_CHATS', {});
    return reply.send(chats);
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    return reply.status(500).send({
      statusCode: 500,
      error: 'Internal Server Error',
      message: errorMsg
    });
  }
});

// 4. GET /api/chats/:chatId/messages
fastify.get('/api/chats/:chatId/messages', async (request, reply) => {
  const params = request.params as { chatId: string };
  const query = request.query as { count?: string };
  const count = query.count ? Number(query.count) : 50;

  if (!wsManager.isExtensionConnected()) {
    return reply.status(503).send({
      statusCode: 503,
      error: 'Service Unavailable',
      message: 'Extensão do WhatsApp Web não conectada ao Bridge'
    });
  }

  try {
    const msgs = await wsManager.sendCommand('FETCH_MESSAGES', {
      chatId: params.chatId,
      count
    });
    return reply.send(msgs);
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    return reply.status(500).send({
      statusCode: 500,
      error: 'Internal Server Error',
      message: errorMsg
    });
  }
});

// 5. GET /api/queue/status
fastify.get('/api/queue/status', async (_request, reply) => {
  if (!wsManager.isExtensionConnected()) {
    return reply.send({
      extensionConnected: false,
      whatsappAuthenticated: false,
      metrics: null
    });
  }

  try {
    const status = await wsManager.sendCommand('GET_QUEUE_STATUS', {});
    return reply.send(status);
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    return reply.status(500).send({
      statusCode: 500,
      error: 'Internal Server Error',
      message: errorMsg
    });
  }
});

// 6. POST /api/export
fastify.post('/api/export', async (request, reply) => {
  const body = (request.body && typeof request.body === 'object' ? request.body : {}) as ExportPayload;
  const format = body.format === 'sqlite' ? 'sqlite' : 'json';

  if (!wsManager.isExtensionConnected()) {
    return reply.status(503).send({
      statusCode: 503,
      error: 'Service Unavailable',
      message: 'Extensão do WhatsApp Web não conectada ao Bridge'
    });
  }

  try {
    const result = await wsManager.sendCommand<{
      format: string;
      base64?: string;
      metadata?: unknown;
      chats?: unknown;
      messages?: unknown;
    }>('EXPORT_REQUEST', {
      format,
      scope: body.scope || 'all',
      sanitizePii: body.sanitizePii ?? true,
      includeQuotedFaq: body.includeQuotedFaq ?? true
    }, 180000); // 3 minutos de timeout para dumps grandes

    if (format === 'sqlite' && result.base64) {
      const buffer = Buffer.from(result.base64, 'base64');
      return reply
        .header('Content-Type', 'application/x-sqlite3')
        .header('Content-Disposition', 'attachment; filename="whatsapp-dataset.sqlite"')
        .send(buffer);
    }

    return reply.send(result);
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    return reply.status(500).send({
      statusCode: 500,
      error: 'Internal Server Error',
      message: errorMsg
    });
  }
});

// Inicialização do Servidor HTTP e WebSocket
async function start() {
  await fastify.ready();

  const wssExtension = new WebSocketServer({ noServer: true });
  const wssEvents = new WebSocketServer({ noServer: true });

  wssExtension.on('connection', (ws) => {
    wsManager.handleExtensionConnection(ws);
  });

  wssEvents.on('connection', (ws) => {
    wsManager.handleEventClientConnection(ws);
  });

  fastify.server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url || '', `http://${config.host}:${config.port}`);
    const pathname = url.pathname;

    // Valida token se configurado
    if (config.apiKey) {
      const token = url.searchParams.get('token') || url.searchParams.get('key');
      if (token !== config.apiKey) {
        socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
        socket.destroy();
        return;
      }
    }

    if (pathname === '/ws/extension') {
      wssExtension.handleUpgrade(request, socket, head, (ws) => {
        wssExtension.emit('connection', ws, request);
      });
    } else if (pathname === '/ws/events') {
      wssEvents.handleUpgrade(request, socket, head, (ws) => {
        wssEvents.emit('connection', ws, request);
      });
    } else {
      socket.destroy();
    }
  });

  await fastify.listen({ port: config.port, host: config.host });
}

start().catch((err: unknown) => {
  const errorMsg = err instanceof Error ? err.message : String(err);
  console.error('[Bridge] Erro ao iniciar servidor:', errorMsg);
  process.exit(1);
});
