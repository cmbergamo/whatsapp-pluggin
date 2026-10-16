import type { BridgeConfig } from './types.js';

export function parseBridgeConfig(): BridgeConfig {
  const args = process.argv.slice(2);
  let port = Number(process.env.PORT) || 38080;
  let host = process.env.HOST || '127.0.0.1';
  let apiKey = process.env.API_KEY || '';

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--port' && i + 1 < args.length) {
      port = Number(args[++i]) || port;
    } else if (arg === '--host' && i + 1 < args.length) {
      host = args[++i];
    } else if ((arg === '--key' || arg === '--api-key') && i + 1 < args.length) {
      apiKey = args[++i];
    }
  }

  return { port, host, apiKey };
}
