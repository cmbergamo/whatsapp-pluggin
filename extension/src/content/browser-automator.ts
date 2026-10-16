console.log('[Browser-Automator] Motor visual DOM com proteção de chat carregado.');

function sleep(ms: number): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  setTimeout(resolve, Math.max(0, ms));
  return promise;
}

// Dispara sequência de eventos de ponteiro/clique real humano
function dispatchHumanClick(element: HTMLElement): void {
  element.scrollIntoView({ behavior: 'smooth', block: 'center' });

  const rect = element.getBoundingClientRect();
  const clientX = rect.left + rect.width / 2 + (Math.random() * 4 - 2);
  const clientY = rect.top + rect.height / 2 + (Math.random() * 4 - 2);

  const eventInit: PointerEventInit = {
    bubbles: true,
    cancelable: true,
    view: window,
    clientX,
    clientY,
    button: 0,
    buttons: 1
  };

  element.dispatchEvent(new PointerEvent('pointerdown', eventInit));
  element.dispatchEvent(new MouseEvent('mousedown', eventInit));
  element.focus();
  element.dispatchEvent(new PointerEvent('pointerup', eventInit));
  element.dispatchEvent(new MouseEvent('mouseup', eventInit));
  element.click();
}

// Localiza o campo de digitação de mensagem no rodapé do WhatsApp Web
function findComposerElement(): HTMLElement | null {
  const selectors = [
    'footer div[contenteditable="true"]',
    'div[contenteditable="true"][data-tab="10"]',
    'div[contenteditable="true"][role="textbox"]',
    'div[title="Digite uma mensagem"]',
    'div[title="Type a message"]',
    'footer [contenteditable="true"]',
    '#main footer [contenteditable="true"]',
    '#main div[contenteditable="true"]'
  ];

  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el instanceof HTMLElement) {
      return el;
    }
  }

  const footer = document.querySelector('footer');
  if (footer) {
    const contentEditable = footer.querySelector('[contenteditable="true"]');
    if (contentEditable instanceof HTMLElement) {
      return contentEditable;
    }
  }

  return null;
}

// Localiza o botão de envio no rodapé
function findSendButton(): HTMLElement | null {
  const selectors = [
    'button[aria-label="Enviar"]',
    'button[aria-label="Send"]',
    'footer button[aria-label*="Enviar"]',
    'footer button[aria-label*="Send"]'
  ];

  for (const sel of selectors) {
    const btn = document.querySelector(sel);
    if (btn instanceof HTMLElement) {
      return btn;
    }
  }

  const sendIcon = document.querySelector('span[data-icon="send"]') ||
                   document.querySelector('span[data-icon="send-light"]') ||
                   document.querySelector('span[data-icon="wds-ic-send-filled"]');

  if (sendIcon) {
    const parentBtn = sendIcon.closest('button');
    if (parentBtn instanceof HTMLElement) {
      return parentBtn;
    }
  }

  const footerButtons = document.querySelectorAll('footer button');
  if (footerButtons.length > 0) {
    const lastBtn = footerButtons[footerButtons.length - 1];
    if (lastBtn instanceof HTMLElement) {
      return lastBtn;
    }
  }

  return null;
}

// Localiza a caixa de busca de conversas na lateral
function findSearchInput(): HTMLElement | null {
  const selectors = [
    '#side input[type="text"]',
    '#side input',
    'input[placeholder*="pesquis" i]',
    'input[placeholder*="search" i]',
    'input[aria-label*="pesquis" i]',
    'input[aria-label*="search" i]',
    'input[data-tab="3"]',
    '[data-testid="chat-list-search"] input',
    '[data-testid="chat-list-search"]',
    '#side [contenteditable="true"]',
    'div[contenteditable="true"][data-tab="3"]',
    'div[title="Caixa de texto de pesquisa"]',
    'div[title="Search input textbox"]',
    'div[aria-label="Caixa de texto de pesquisa"]',
    'div[aria-label="Search input textbox"]',
    '[role="textbox"][title*="pesquis" i]',
    '[role="textbox"][title*="search" i]',
    '#side [role="textbox"]'
  ];

  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el instanceof HTMLElement) {
      return el;
    }
  }

  const side = document.getElementById('side') || document.querySelector('[role="navigation"]');
  if (side) {
    const candidate = side.querySelector('input, [contenteditable="true"], [role="textbox"]');
    if (candidate instanceof HTMLElement) {
      return candidate;
    }
  }

  return null;
}

// Localiza o botão "Nova conversa" (New Chat)
function findNewChatButton(): HTMLElement | null {
  const selectors = [
    'button[aria-label="Nova conversa"]',
    'button[aria-label="New chat"]',
    'span[data-icon="chat"]',
    'span[data-icon="new-chat-outline"]',
    'span[data-icon="pencil"]',
    '[data-testid="chat-new-chat-icon"]',
    '[data-testid="menu-bar-chat-new"]'
  ];

  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el instanceof HTMLElement) {
      return el.closest('button') || el;
    }
  }

  return null;
}

// Seletores das linhas de conversa na lista lateral (busca e recentes)
const SIDE_ROW_SELECTOR = '#pane-side [role="row"], #pane-side [data-testid="cell-frame-container"], #pane-side [role="listitem"]';

function querySideRows(): HTMLElement[] {
  return Array.from(document.querySelectorAll(SIDE_ROW_SELECTOR)) as HTMLElement[];
}

// Extrai o título visível de uma linha de conversa (nome do contato ou número
// formatado). Ignora atributos title vazios, comuns na árvore do WhatsApp.
function extractRowTitle(row: HTMLElement): string {
  const titled = row.querySelector('span[dir="auto"][title], span[title]:not([title=""])');
  return (titled?.getAttribute('title') || '').trim();
}

// Gera variações inteligentes para números brasileiros (com/sem 9º dígito e com/sem 55)
function generateNumberVariants(raw: string): string[] {
  const digits = raw.replace(/[^\d]/g, '');
  const variants = new Set<string>();

  // 1. Número original digitado
  variants.add(digits);

  // 2. Se começa com 55
  if (digits.startsWith('55')) {
    const without55 = digits.slice(2);
    variants.add(without55);

    // Formato com 13 dígitos: 55 + DDD (2) + 9 dígitos (9...)
    if (digits.length === 13) {
      const ddd = digits.slice(2, 4);
      const rest = digits.slice(5); // remove o 9 inicial do telefone
      variants.add(`55${ddd}${rest}`);
      variants.add(`${ddd}${rest}`);
    }
    // Formato com 12 dígitos: 55 + DDD (2) + 8 dígitos
    else if (digits.length === 12) {
      const ddd = digits.slice(2, 4);
      const rest = digits.slice(4);
      variants.add(`55${ddd}9${rest}`);
      variants.add(`${ddd}9${rest}`);
    }
  } else {
    // Sem 55
    // Com 11 dígitos (DDD + 9 dígitos)
    if (digits.length === 11) {
      const ddd = digits.slice(0, 2);
      const rest = digits.slice(3); // remove o 9 inicial
      variants.add(`${ddd}${rest}`);
      variants.add(`55${digits}`);
      variants.add(`55${ddd}${rest}`);
    }
    // Com 10 dígitos (DDD + 8 dígitos)
    else if (digits.length === 10) {
      const ddd = digits.slice(0, 2);
      const rest = digits.slice(2);
      variants.add(`${ddd}9${rest}`);
      variants.add(`55${digits}`);
      variants.add(`55${ddd}9${rest}`);
    }
    // Se tiver 12 dígitos com nono dígito repetido (ex: 48999...)
    else if (digits.length === 12) {
      const ddd = digits.slice(0, 2);
      const rest = digits.slice(3);
      variants.add(`${ddd}${rest}`);
      variants.add(`55${ddd}${rest}`);
    }
  }

  // 8 dígitos finais (identificador local invariante)
  if (digits.length >= 8) {
    variants.add(digits.slice(-8));
  }

  return Array.from(variants);
}

export class BrowserAutomator {
  // Evidência (texto do header) de que o chat aberto é o destinatário selecionado
  // nesta execução. Só é gravada após confirmação de que a busca continha o número.
  private chatEvidence: string | null = null;

  public isReady(): boolean {
    const app = document.getElementById('app');
    const side = document.getElementById('side') || document.querySelector('[role="navigation"]');
    return Boolean(app && (side || findComposerElement()));
  }

  // Verifica se o chat no cabeçalho ativo bate com o número (ou com seus 7/8 dígitos finais)
  public isChatOpen(target: string): boolean {
    const cleanTarget = target.replace(/[^\d]/g, '');
    const header = document.querySelector('header');
    if (!header) return false;

    const headerText = (header.textContent || '').replace(/[^\d]/g, '');
    const headerTitle = (header.querySelector('span[title]')?.getAttribute('title') || header.textContent || '').toLowerCase();

    // Compara os últimos 7 ou 8 dígitos
    if (cleanTarget.length >= 7) {
      const last8 = cleanTarget.slice(-8);
      const last7 = cleanTarget.slice(-7);
      if (headerText.includes(last8) || headerText.includes(last7)) {
        return true;
      }
    }

    if (target.length >= 4 && headerTitle.includes(target.toLowerCase())) {
      return true;
    }

    return false;
  }

  // Texto atual do header da conversa aberta (nome do contato ou número formatado)
  private getHeaderText(): string {
    const header = document.querySelector('#main header') || document.querySelector('header');
    if (!header) return '';
    const titled = header.querySelector('span[dir="auto"][title], span[title]:not([title=""])');
    const title = titled?.getAttribute('title');
    if (title && title.trim()) return title.trim();
    return (header.textContent || '').trim();
  }

  // Confirma, com evidência, que o chat aberto é o resultado da busca clicada
  // (e não uma conversa alheia que já estava na tela). Grava a evidência usada
  // pela trava de segurança do sendViaDom.
  private confirmChatSelection(targetNumber: string, clickedRow: HTMLElement, headerBefore: string): boolean {
    const headerNow = this.getHeaderText();

    // 1. Dígitos do header batem com o número alvo (contato não salvo)
    if (this.isChatOpen(targetNumber)) {
      this.chatEvidence = headerNow;
      return true;
    }

    // 2. A linha clicada passou a ser a conversa ativa na lista (aria-selected)
    const isActive = clickedRow.getAttribute('aria-selected') === 'true' ||
      Boolean(clickedRow.querySelector('[aria-selected="true"]'));
    if (isActive) {
      this.chatEvidence = headerNow;
      return true;
    }

    // 3. O header corresponde ao título da linha clicada (contato salvo com nome)
    const rowTitle = extractRowTitle(clickedRow);
    if (rowTitle && headerNow && headerNow.includes(rowTitle)) {
      this.chatEvidence = headerNow;
      return true;
    }

    // 4. O clique abriu uma conversa nova (header mudou). A busca já continha o
    //    número digitado (typedOk), então a linha era resultado daquele número.
    if (headerNow && headerNow !== headerBefore) {
      this.chatEvidence = headerNow;
      return true;
    }

    return false;
  }

  // Tenta encontrar e clicar no contato na lista de conversas visíveis
  public tryClickExistingChatInList(cleanNumber: string): boolean {
    const lastDigits = cleanNumber.slice(-8);
    const rows = querySideRows();

    for (const row of rows) {
      const text = (row.textContent || '').replace(/[^\d]/g, '');
      if (text.includes(lastDigits)) {
        console.log(`[Browser-Automator] Contato encontrado na lista visível! Clicando...`);
        dispatchHumanClick(row);
        return true;
      }
    }

    return false;
  }

  // Seleciona o contato na lista lateral testando variantes de 8 e 9 dígitos (SEM RELOAD)
  public async selectContactInSidebar(targetNumber: string): Promise<boolean> {
    const variants = generateNumberVariants(targetNumber);
    this.chatEvidence = null;
    console.log(`[Browser-Automator] Procurando contato. Variantes geradas:`, variants);

    // 1. Tenta achar direto na lista lateral de conversas recentes
    for (const v of variants) {
      if (this.tryClickExistingChatInList(v)) {
        await sleep(600);
        if (this.isChatOpen(targetNumber)) {
          return true;
        }
      }
    }

    // 2. Localiza o campo de busca
    let searchInput = findSearchInput();
    if (!searchInput) {
      const newChatBtn = findNewChatButton();
      if (newChatBtn) {
        dispatchHumanClick(newChatBtn);
        await sleep(400);
        searchInput = findSearchInput();
      }
    }

    if (!searchInput) {
      throw new Error('Campo de pesquisa não encontrado na barra lateral.');
    }

    // 3. Testa as variantes no campo de busca
    for (const variant of variants) {
      console.log(`[Browser-Automator] Pesquisando variante: "${variant}"...`);
      const headerBefore = this.getHeaderText();
      dispatchHumanClick(searchInput);
      await sleep(150);

      if (searchInput instanceof HTMLInputElement) {
        searchInput.focus();
        searchInput.value = '';
        searchInput.value = variant;
        searchInput.dispatchEvent(new Event('input', { bubbles: true }));
        searchInput.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        document.execCommand('selectAll', false);
        document.execCommand('delete', false);
        await sleep(80);
        document.execCommand('insertText', false, variant);
        searchInput.dispatchEvent(new InputEvent('input', { bubbles: true }));
      }

      // Aguarda o WhatsApp Web filtrar os resultados
      await sleep(1000);

      // Só confia nas linhas do painel se a busca realmente contém o número digitado
      const typed = (searchInput instanceof HTMLInputElement ? searchInput.value : searchInput.textContent) || '';
      if (typed.replace(/[^\d]/g, '') !== variant) {
        console.warn(`[Browser-Automator] Campo de busca não refletiu a variante "${variant}" (valor: "${typed}"). Pulando.`);
        continue;
      }

      // Procura resultado na lista lateral (#pane-side)
      const rows = querySideRows();
      if (rows.length === 0) {
        console.warn(`[Browser-Automator] Busca por "${variant}" não retornou linhas no painel.`);
        continue;
      }

      // Prefere a linha cujos dígitos casam com a variante. Contato salvo com
      // nome não mostra dígitos — aceita a primeira célula de conversa dos
      // resultados (a busca já foi validada como contendo o número).
      const withDigits = rows.filter((row) =>
        (row.textContent || '').replace(/[^\d]/g, '').includes(variant.slice(-8))
      );
      const cells = rows.filter((row) => extractRowTitle(row) !== '');
      const targetRow = withDigits[0] ?? cells[0] ?? null;

      if (!targetRow) {
        console.warn(`[Browser-Automator] ${rows.length} linhas sem célula de conversa identificável para "${variant}". Pulando.`);
        continue;
      }

      console.log(`[Browser-Automator] Resultado encontrado para ${variant}! Clicando...`);
      dispatchHumanClick(targetRow);
      await sleep(800);

      if (this.confirmChatSelection(targetNumber, targetRow, headerBefore)) {
        console.log(`[Browser-Automator] Chat confirmado: "${this.chatEvidence}"`);
        return true;
      }
      console.warn(`[Browser-Automator] Resultado de "${variant}" não confirmado após o clique (header atual: "${this.getHeaderText()}").`);
    }

    // Fallback: pressiona Enter
    searchInput.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      bubbles: true
    }));

    await sleep(800);
    return this.isChatOpen(targetNumber);
  }

  // Limpa a barra de pesquisa lateral após o envio
  public async clearSidebarSearch(): Promise<void> {
    try {
      const clearBtn = document.querySelector('span[data-icon="x-alt"]')?.closest('button') ||
                       document.querySelector('span[data-icon="back"]')?.closest('button') ||
                       document.querySelector('button[aria-label*="Cancelar"]') ||
                       document.querySelector('button[aria-label*="Cancel"]');
      if (clearBtn instanceof HTMLElement) {
        dispatchHumanClick(clearBtn);
      } else {
        const searchInput = findSearchInput();
        if (searchInput) {
          searchInput.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'Escape',
            code: 'Escape',
            keyCode: 27,
            which: 27,
            bubbles: true
          }));
        }
      }
    } catch {
      // Ignora erro cosmético
    }
  }

  // Aguarda a caixa de texto da conversa estar disponível
  public async waitForComposer(timeoutMs = 10000): Promise<HTMLElement> {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const el = findComposerElement();
      if (el) {
        return el;
      }
      await sleep(250);
    }
    throw new Error('O campo de mensagem do WhatsApp Web não apareceu na tela.');
  }

  // Digitação humana no campo de texto
  public async typeText(element: HTMLElement, text: string): Promise<void> {
    dispatchHumanClick(element);
    await sleep(200);
    element.focus();

    for (let i = 0; i < text.length; i++) {
      const char = text[i];

      element.dispatchEvent(new KeyboardEvent('keydown', {
        key: char,
        bubbles: true,
        cancelable: true
      }));

      document.execCommand('insertText', false, char);

      element.dispatchEvent(new InputEvent('input', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertText',
        data: char
      }));

      element.dispatchEvent(new KeyboardEvent('keyup', {
        key: char,
        bubbles: true
      }));

      let keyDelay = 35 + Math.floor(Math.random() * 45);
      if (char === '.' || char === '!' || char === '?') {
        keyDelay += 200 + Math.floor(Math.random() * 150);
      } else if (char === ',' || char === ';') {
        keyDelay += 120 + Math.floor(Math.random() * 80);
      } else if (char === ' ') {
        keyDelay += 30 + Math.floor(Math.random() * 30);
      }

      await sleep(keyDelay);
    }
  }

  // Envio seguro com bloqueio estrito contra chat errado
  public async sendViaDom(to: string, message: string, simulateTyping = true): Promise<boolean> {
    console.log(`[Browser-Automator] Iniciando envio seguro para ${to}...`);

    // 1. Se a conversa na tela não for a do contato, seleciona na barra lateral!
    if (!this.isChatOpen(to)) {
      const selected = await this.selectContactInSidebar(to);
      await sleep(500);

      // TRAVA DE SEGURANÇA: NUNCA ENVIAR SEM EVIDÊNCIA DE QUE O CHAT ABERTO É O DESTINATÁRIO!
      // Aceita: dígitos do header batendo com o número (isChatOpen) OU a evidência
      // gravada por confirmChatSelection (contato salvo com nome) — sempre que o
      // header atual ainda corresponder àquele chat confirmado.
      const composerOk = Boolean(findComposerElement());
      const headerNow = this.getHeaderText();
      const evidenceOk = selected && this.chatEvidence !== null && headerNow === this.chatEvidence;
      if (!(this.isChatOpen(to) || evidenceOk) || !composerOk) {
        void this.clearSidebarSearch();
        throw new Error(
          `O contato "${to}" não foi localizado na sua lista do WhatsApp Web (testado com e sem o 9º dígito). ` +
          `O envio foi CANCELADO para proteger suas outras conversas. ` +
          `Confirme se o número tem WhatsApp ativo e se existe contato salvo ou conversa anterior com ele ` +
          `(pelo menu lateral "Novo chat", o WhatsApp Web permite iniciar conversa apenas com contatos da agenda).`
        );
      }
    }

    // 2. Aguarda o campo de mensagem da conversa confirmada
    const composer = await this.waitForComposer(8000);

    // 3. Digita a mensagem
    if (simulateTyping) {
      await this.typeText(composer, message);
    } else {
      dispatchHumanClick(composer);
      composer.focus();
      document.execCommand('insertText', false, message);
      composer.dispatchEvent(new InputEvent('input', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertText',
        data: message
      }));
    }

    await sleep(350 + Math.random() * 250);

    // 4. Clica no botão de envio
    const sendButton = findSendButton();
    if (sendButton) {
      console.log('[Browser-Automator] Clicando no botão Enviar...');
      dispatchHumanClick(sendButton);
    } else {
      console.log('[Browser-Automator] Teclando Enter...');
      composer.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        which: 13,
        bubbles: true,
        cancelable: true
      }));
    }

    await sleep(600);
    void this.clearSidebarSearch();
    return true;
  }
}
