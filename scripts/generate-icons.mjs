import fs from 'node:fs';
import path from 'node:path';

// PNG mínimo válido 1x1 verde
const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const buf = Buffer.from(pngBase64, 'base64');

const dir = path.resolve('extension/icons');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'icon16.png'), buf);
fs.writeFileSync(path.join(dir, 'icon48.png'), buf);
fs.writeFileSync(path.join(dir, 'icon128.png'), buf);
console.log('Icons generated successfully.');
