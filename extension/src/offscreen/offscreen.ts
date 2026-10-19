// Offscreen document responsável pelos downloads da exportação.
//
// Por que existe: o service worker do MV3 NÃO tem `URL.createObjectURL`, então
// a alternativa seria `data:` URL em base64 — que multiplica o arquivo por
// ~3x em strings gigantes no heap do SW e só é liberada quando o download
// completa. Com downloads pendurados (ex.: permissão/limite do navegador),
// as strings acumulavam e estouravam a memória (Out of Memory).
//
// Este documento roda num contexto de página com heap próprio: recebe os
// bytes via mensagem (structured clone), cria uma Blob URL (refcounted, o
// Chrome gerencia a memória), baixa e revoga a URL ao final. O background
// aguarda a confirmação de conclusão antes de processar o próximo chat
// (backpressure), garantindo no máximo 1 arquivo em voo por vez.
//
// Referência: https://developer.chrome.com/docs/extensions/develop/concepts/offscreen-documents

interface DownloadRequestPayload {
  // Typed array recebido via structured clone do chrome.runtime: o buffer é
  // ArrayBuffer puro (nunca SharedArrayBuffer), que é o que BlobPart exige.
  bytes: Uint8Array<ArrayBuffer>;
  mime: string;
  filename: string;
  correlationId: string;
}

interface DownloadResponse {
  correlationId: string;
  success: boolean;
  error?: string;
}

function toMessage(payload: DownloadResponse): void {
  chrome.runtime.sendMessage({ source: 'WA_BRIDGE_OFFSCREEN', ...payload }).catch(() => {
    // Background pode ter sido suspenso; o timeout no chamador cobre o caso.
  });
}

chrome.runtime.onMessage.addListener((message: unknown) => {
  const msg = message as { type?: string; payload?: DownloadRequestPayload } | undefined;
  if (!msg || msg.type !== 'OFFSCREEN_DOWNLOAD' || !msg.payload) {
    return;
  }

  const { bytes, mime, filename, correlationId } = msg.payload;

  try {
    const blob = new Blob([bytes], { type: mime });
    const url = URL.createObjectURL(blob);

    chrome.downloads.download({ url, filename, saveAs: false, conflictAction: 'uniquify' }, (downloadId) => {
      if (chrome.runtime.lastError || downloadId === undefined) {
        URL.revokeObjectURL(url);
        toMessage({ correlationId, success: false, error: chrome.runtime.lastError?.message || 'Falha ao iniciar download' });
        return;
      }

      // Revoga a Blob URL apenas quando o download termina: revogar antes
      // interrompe o download em andamento.
      const listener = (delta: chrome.downloads.DownloadDelta): void => {
        if (delta.id !== downloadId) return;
        const state = delta.state?.current;
        if (state === 'complete' || state === 'interrupted') {
          chrome.downloads.onChanged.removeListener(listener);
          URL.revokeObjectURL(url);
          toMessage({
            correlationId,
            success: state === 'complete',
            error: state === 'interrupted' ? 'Download interrompido pelo navegador' : undefined
          });
        }
      };
      chrome.downloads.onChanged.addListener(listener);
    });
  } catch (err: unknown) {
    const msg2 = err instanceof Error ? err.message : String(err);
    toMessage({ correlationId, success: false, error: msg2 });
  }
});

console.log('[WA-Bridge-Offscreen] Documento offscreen pronto para downloads.');
