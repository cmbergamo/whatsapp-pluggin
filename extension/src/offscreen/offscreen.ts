// Offscreen document: cria Blob URLs para os arquivos da exportação.
//
// Por que existe: o service worker do MV3 NÃO tem `URL.createObjectURL`, então
// a alternativa seria `data:` URL em base64 — que multiplica o arquivo por ~3x
// em strings gigantes no heap do SW. Este documento roda num contexto de página
// com heap próprio: recebe os bytes via mensagem (structured clone), cria a
// Blob URL (refcounted, o Chrome gerencia a memória) e devolve a URL ao
// service worker.
//
// IMPORTANTE: documents offscreen NÃO têm acesso à API `chrome.downloads`
// (só DOM + messaging). O download em si é executado pelo SERVICE WORKER
// (que tem a permissão), usando a Blob URL criada aqui. O SW também é quem
// escuta `chrome.downloads.onChanged` para completion e avisa este documento
// revogar a URL (revogar antes do fim interrompe o download).
//
// Referência: https://developer.chrome.com/docs/extensions/develop/concepts/offscreen-documents

interface CreateUrlRequestPayload {
  // IMPORTANTE: chrome.runtime.sendMessage (MV3) serializa com JSON, NÃO
  // structured clone — um Uint8Array vira objeto {"0":123,...} ao atravessar
  // a mensagem, e new Blob([objeto]) produz "[object Object]" no arquivo.
  // Por isso os bytes viajam como base64 (JSON-safe) e são decodificados aqui.
  bytesBase64: string;
  mime: string;
  filename: string;
  correlationId: string;
}

function base64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

interface OffscreenResponse {
  correlationId: string;
  success: boolean;
  url?: string;
  error?: string;
}

function toMessage(payload: OffscreenResponse): void {
  chrome.runtime.sendMessage({ source: 'WA_BRIDGE_OFFSCREEN', ...payload }).catch(() => {
    // Background pode ter sido suspenso; o timeout no chamador cobre o caso.
  });
}

chrome.runtime.onMessage.addListener((message: unknown) => {
  const msg = message as { type?: string; payload?: CreateUrlRequestPayload } | undefined;
  if (!msg || msg.type !== 'OFFSCREEN_CREATE_URL' || !msg.payload) {
    return;
  }

  const { bytesBase64, mime, correlationId } = msg.payload;

  try {
    const bytes = base64ToUint8Array(bytesBase64);
    const blob = new Blob([bytes], { type: mime });
    const url = URL.createObjectURL(blob);
    toMessage({ correlationId, success: true, url });
  } catch (err: unknown) {
    const msg2 = err instanceof Error ? err.message : String(err);
    toMessage({ correlationId, success: false, error: msg2 });
  }
});

// O service worker manda revogar quando o download conclui (ou falha).
chrome.runtime.onMessage.addListener((message: unknown) => {
  const msg = message as { type?: string; url?: string } | undefined;
  if (msg?.type === 'OFFSCREEN_REVOKE_URL' && typeof msg.url === 'string') {
    URL.revokeObjectURL(msg.url);
  }
});

console.log('[WA-Bridge-Offscreen] Documento offscreen pronto para Blob URLs.');
