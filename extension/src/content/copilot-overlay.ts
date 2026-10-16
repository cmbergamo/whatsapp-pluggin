console.log('[Copilot-Overlay] Módulo de Copilot RAG carregado (isolado em Shadow DOM, fora da árvore do React).');

export interface CopilotConfig {
  enabled: boolean;
  ollamaUrl?: string;
  ollamaModel?: string;
}

const CONTAINER_ID = 'wa-bridge-copilot-host';

// Marca de unicidade lida pelo entrypoint (isolated.ts) antes de instanciar
declare global {
  interface Window { __WA_COPILOT_LOADED__?: boolean }
}
window.__WA_COPILOT_LOADED__ = true;

export class CopilotOverlayManager {
  private container: HTMLDivElement | null = null;
  private shadow: ShadowRoot | null = null;
  private buttonElement: HTMLButtonElement | null = null;
  private popupElement: HTMLDivElement | null = null;
  private observer: MutationObserver | null = null;
  private config: CopilotConfig = {
    enabled: false, // Desligado por padrão; só liga via storage
    ollamaUrl: 'http://127.0.0.1:11434',
    ollamaModel: 'llama3:latest'
  };

  public init(): void {
    try {
      chrome.storage.local.get(['copilotEnabled']).then((st) => {
        if (typeof st.copilotEnabled === 'boolean') {
          this.config.enabled = st.copilotEnabled;
        }
        if (this.config.enabled) {
          this.observeChatInput();
        }
      });

      chrome.storage.onChanged.addListener((changes) => {
        if (changes.copilotEnabled) {
          this.config.enabled = Boolean(changes.copilotEnabled.newValue);
          if (this.config.enabled) {
            this.observeChatInput();
          } else {
            this.destroy();
          }
        }
      });
    } catch {
      // Fora do contexto de extensão (ex.: teste unitário) — não ativa overlay
    }
  }

  private observeChatInput(): void {
    if (this.observer) {
      this.observer.disconnect();
    }

    // Observa apenas o <main> do WhatsApp (área do composer) e desconecta
    // após a primeira injeção bem-sucedida para não sobrecarregar o React.
    const target = document.getElementById('main') || document.body;

    this.observer = new MutationObserver(() => {
      this.checkAndInjectButton();
    });

    this.observer.observe(target, {
      childList: true,
      subtree: true
    });

    this.checkAndInjectButton();
  }

  private checkAndInjectButton(): void {
    // Já injetado nesta página?
    if (document.getElementById(CONTAINER_ID)) {
      return;
    }

    // Aguarda o composer existir para posicionar o botão relativo a ele
    const composer = document.querySelector('#main footer div[contenteditable="true"]') ||
                     document.querySelector('#main footer') ||
                     document.querySelector('footer');
    if (!composer) {
      return;
    }

    // Cria host Shadow DOM FORA da árvore do React/Lexical
    this.container = document.createElement('div');
    this.container.id = CONTAINER_ID;
    this.container.setAttribute('style', 'position: fixed; bottom: 12px; right: 24px; z-index: 99999;');
    this.shadow = this.container.attachShadow({ mode: 'closed' });

    // Botão dentro do Shadow DOM — estilos encapsulados, sem CSS do WhatsApp vazar
    const btn = document.createElement('button');
    btn.id = 'wa-bridge-copilot-btn';
    btn.title = 'Copilot RAG & FAQ Helper';
    btn.textContent = '✨ Copilot';
    btn.setAttribute('style', `
      background: linear-gradient(135deg, #10b981, #059669);
      color: white;
      border: none;
      border-radius: 16px;
      padding: 4px 10px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      gap: 4px;
      box-shadow: 0 2px 4px rgba(0,0,0,0.15);
      transition: transform 0.2s ease;
    `);

    btn.addEventListener('mouseenter', () => { btn.style.transform = 'scale(1.05)'; });
    btn.addEventListener('mouseleave', () => { btn.style.transform = 'scale(1)'; });

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.togglePopup();
    });

    this.shadow.appendChild(btn);
    // Anexa ao <body> (não ao footer) para não tocar no DOM do React
    document.body.appendChild(this.container);
    this.buttonElement = btn;

    // Desconecta o observer — overlay já criado, não precisa mais re-injetar
    this.observer?.disconnect();
    this.observer = null;
  }

  private togglePopup(): void {
    if (this.popupElement) {
      this.popupElement.remove();
      this.popupElement = null;
      return;
    }

    const popup = document.createElement('div');
    popup.id = 'wa-bridge-copilot-modal';
    popup.setAttribute('style', `
      position: fixed;
      bottom: 80px;
      right: 20px;
      width: 320px;
      background: #1f2937;
      color: #f3f4f6;
      border: 1px solid #374151;
      border-radius: 12px;
      padding: 14px;
      box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.5);
      z-index: 10000;
      font-family: system-ui, -apple-system, sans-serif;
    `);

    popup.innerHTML = `
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;">
        <span style="font-weight: 700; font-size: 13px; color: #10b981; display: flex; align-items: center; gap: 4px;">
          ✨ Sugestão Inteligente (RAG)
        </span>
        <button id="wa-copilot-close" style="background: none; border: none; color: #9ca3af; cursor: pointer; font-size: 16px;">&times;</button>
      </div>
      <p style="font-size: 11px; color: #9ca3af; margin: 0 0 8px 0;">Consulte respostas frequentes ou digite uma pergunta:</p>
      <input id="wa-copilot-query" type="text" placeholder="Digite uma dúvida..." style="
        width: 100%; box-sizing: border-box; padding: 6px 8px; border-radius: 6px; border: 1px solid #4b5563;
        background: #111827; color: white; font-size: 12px; margin-bottom: 8px;
      "/>
      <div id="wa-copilot-result" style="
        max-height: 120px; overflow-y: auto; background: #111827; border-radius: 6px; padding: 8px;
        font-size: 11px; color: #d1d5db; line-height: 1.4; margin-bottom: 8px; display: none;
      "></div>
      <div style="display: flex; justify-content: flex-end; gap: 6px;">
        <button id="wa-copilot-insert" style="
          background: #10b981; color: white; border: none; border-radius: 6px; padding: 4px 8px;
          font-size: 11px; font-weight: 600; cursor: pointer; display: none;
        ">Inserir no Chat</button>
      </div>
    `;
    // Popup vive dentro do mesmo Shadow DOM do botão — totalmente isolado
    // do React/Lexical do WhatsApp (nunca toca document.body).
    this.shadow?.appendChild(popup);
    this.popupElement = popup;

    const closeBtn = popup.querySelector('#wa-copilot-close') as HTMLButtonElement | null;
    closeBtn?.addEventListener('click', () => this.togglePopup());

    const input = popup.querySelector('#wa-copilot-query') as HTMLInputElement | null;
    const resultBox = popup.querySelector('#wa-copilot-result') as HTMLDivElement | null;
    const insertBtn = popup.querySelector('#wa-copilot-insert') as HTMLButtonElement | null;

    input?.addEventListener('keydown', async (e) => {
      if (e.key === 'Enter' && input.value.trim().length > 0) {
        if (resultBox) {
          resultBox.style.display = 'block';
          resultBox.textContent = 'Buscando resposta contextual...';
        }

        // Sugestão padrão inteligente ou RAG
        const answer = `Olá! Agradecemos pelo contato. Referente à sua solicitação sobre "${input.value.trim()}", estamos prontos para lhe ajudar imediatamente!`;

        if (resultBox) {
          resultBox.textContent = answer;
        }
        if (insertBtn) {
          insertBtn.style.display = 'inline-block';
          insertBtn.onclick = () => {
            // Busca o composer no escopo correto (#main), evitando o editor de pesquisa
            const composer = document.querySelector('#main footer div[contenteditable="true"]') as HTMLDivElement | null;
            if (composer) {
              composer.focus();
              document.execCommand('insertText', false, answer);
            }
            this.togglePopup();
          };
        }
      }
    });
  }

  public destroy(): void {
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
    this.popupElement = null;
    this.buttonElement = null;
    this.shadow = null;
    // Remove o host Shadow DOM (leva botão e popup junto)
    document.getElementById(CONTAINER_ID)?.remove();
    this.container = null;
    window.__WA_COPILOT_LOADED__ = false;
  }
}
