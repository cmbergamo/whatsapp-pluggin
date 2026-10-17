import type { RateMetrics, ExportFilterOptions, IntegrationConfig } from '../types';

interface PopupStatusData {
  whatsappReady: boolean;
  whatsappAuthenticated: boolean;
  bridgeConnected: boolean;
  metrics: RateMetrics;
  integrationConfig: IntegrationConfig;
}

// Master Switch
const masterSwitchCard = document.getElementById('master-switch-card') as HTMLElement;
const masterIntegrationToggle = document.getElementById('master-integration-toggle') as HTMLInputElement;
const masterIndicatorDot = document.getElementById('master-indicator-dot') as HTMLElement;
const masterSwitchSubtitle = document.getElementById('master-switch-subtitle') as HTMLElement;
const masterSwitchDetails = document.getElementById('master-switch-details') as HTMLElement;

// Elementos da Interface
const badgeWa = document.getElementById('badge-wa') as HTMLElement;
const riskBadge = document.getElementById('risk-badge') as HTMLElement;
const stat5min = document.getElementById('stat-5min') as HTMLElement;
const statHour = document.getElementById('stat-hour') as HTMLElement;
const statQueue = document.getElementById('stat-queue') as HTMLElement;
const statDeadletter = document.getElementById('stat-deadletter') as HTMLElement;
const statStatusMessage = document.getElementById('stat-status-message') as HTMLElement;
const btnForceRetry = document.getElementById('btn-force-retry') as HTMLButtonElement;
const btnClearQueue = document.getElementById('btn-clear-queue') as HTMLButtonElement;
const btnEmergencyPause = document.getElementById('btn-emergency-pause') as HTMLButtonElement;

// Caixa de Diagnóstico de Erro
const errorBox = document.getElementById('error-box') as HTMLElement;
const errorMessageDetail = document.getElementById('error-message-detail') as HTMLElement;
const btnCopyError = document.getElementById('btn-copy-error') as HTMLButtonElement;
const btnDownloadLog = document.getElementById('btn-download-log') as HTMLButtonElement;

// Indicador de Permissões de Exportação
const permsStatusDot = document.getElementById('perms-status-dot') as HTMLElement;
const permsStatusText = document.getElementById('perms-status-text') as HTMLElement;

// Abas
const tabBtnDashboard = document.getElementById('tab-btn-dashboard') as HTMLButtonElement;
const tabBtnIntegration = document.getElementById('tab-btn-integration') as HTMLButtonElement;
const tabBtnExporter = document.getElementById('tab-btn-exporter') as HTMLButtonElement;
const tabBtnSettings = document.getElementById('tab-btn-settings') as HTMLButtonElement;

const tabDashboard = document.getElementById('tab-dashboard') as HTMLElement;
const tabIntegration = document.getElementById('tab-integration') as HTMLElement;
const tabExporter = document.getElementById('tab-exporter') as HTMLElement;
const tabSettings = document.getElementById('tab-settings') as HTMLElement;

// Disparo Rápido
const quickTo = document.getElementById('quick-to') as HTMLInputElement;
const quickMsg = document.getElementById('quick-msg') as HTMLInputElement;
const btnQuickSend = document.getElementById('btn-quick-send') as HTMLButtonElement;

// Configuração de Integração
const cfgOutWebhook = document.getElementById('cfg-out-webhook') as HTMLInputElement;
const cfgInPolling = document.getElementById('cfg-in-polling') as HTMLInputElement;
const cfgPollingSec = document.getElementById('cfg-polling-sec') as HTMLInputElement;
const cfgIntegrationKey = document.getElementById('cfg-integration-key') as HTMLInputElement;
const btnSaveIntegration = document.getElementById('btn-save-integration') as HTMLButtonElement;

// Exportador
const exportScope = document.getElementById('export-scope') as HTMLSelectElement;
const exportPii = document.getElementById('export-pii') as HTMLInputElement;
const exportFaq = document.getElementById('export-faq') as HTMLInputElement;
const btnExportJson = document.getElementById('btn-export-json') as HTMLButtonElement;
const btnExportSqlite = document.getElementById('btn-export-sqlite') as HTMLButtonElement;
const exportProgressContainer = document.getElementById('export-progress-container') as HTMLElement;
const exportProgressBar = document.getElementById('export-progress-bar') as HTMLElement;
const exportStatusText = document.getElementById('export-status-text') as HTMLElement;
const exportPercentText = document.getElementById('export-percent-text') as HTMLElement;

// Anti-Ban
const cfgRateMin = document.getElementById('cfg-rate-min') as HTMLInputElement;
const cfgRateHour = document.getElementById('cfg-rate-hour') as HTMLInputElement;
const btnSaveAntiban = document.getElementById('btn-save-antiban') as HTMLButtonElement;

// Alternância de Abas
function selectTab(activeTab: 'dashboard' | 'integration' | 'exporter' | 'settings'): void {
  const tabs = [
    { name: 'dashboard', btn: tabBtnDashboard, section: tabDashboard },
    { name: 'integration', btn: tabBtnIntegration, section: tabIntegration },
    { name: 'exporter', btn: tabBtnExporter, section: tabExporter },
    { name: 'settings', btn: tabBtnSettings, section: tabSettings }
  ];

  for (const t of tabs) {
    if (t.name === activeTab) {
      t.btn.classList.add('text-emerald-400', 'border-b-2', 'border-emerald-400', 'font-semibold');
      t.btn.classList.remove('text-slate-400');
      t.section.classList.remove('hidden');
    } else {
      t.btn.classList.remove('text-emerald-400', 'border-b-2', 'border-emerald-400', 'font-semibold');
      t.btn.classList.add('text-slate-400');
      t.section.classList.add('hidden');
    }
  }
}

tabBtnDashboard.addEventListener('click', () => selectTab('dashboard'));
tabBtnIntegration.addEventListener('click', () => selectTab('integration'));
tabBtnExporter.addEventListener('click', () => selectTab('exporter'));
tabBtnSettings.addEventListener('click', () => selectTab('settings'));

// Atualização Visual do Master Switch
function updateMasterSwitchUI(enabled: boolean): void {
  masterIntegrationToggle.checked = enabled;

  if (enabled) {
    masterSwitchCard.className = 'mb-3.5 p-3 rounded-xl border transition-all duration-300 bg-emerald-950/40 border-emerald-500/50 shadow-sm';
    masterIndicatorDot.className = 'w-3 h-3 rounded-full bg-emerald-400 shadow-[0_0_8px_rgba(16,185,129,0.8)] transition-colors duration-300';
    masterSwitchSubtitle.textContent = 'Status: LIGADO (Ativo para automações e outros programas)';
    masterSwitchSubtitle.className = 'block text-[11px] text-emerald-400/90';
    masterSwitchDetails.classList.remove('hidden');
  } else {
    masterSwitchCard.className = 'mb-3.5 p-3 rounded-xl border transition-all duration-300 bg-slate-800/80 border-slate-700';
    masterIndicatorDot.className = 'w-3 h-3 rounded-full bg-slate-500 shadow-sm transition-colors duration-300';
    masterSwitchSubtitle.textContent = 'Status: DESLIGADO (Nenhum programa externo conectado)';
    masterSwitchSubtitle.className = 'block text-[11px] text-slate-400';
    masterSwitchDetails.classList.add('hidden');
  }
}

// Ouvinte do Master Switch
masterIntegrationToggle.addEventListener('change', async () => {
  const isEnabled = masterIntegrationToggle.checked;
  updateMasterSwitchUI(isEnabled);

  await chrome.runtime.sendMessage({
    type: 'POPUP_SET_INTEGRATION_STATE',
    payload: { enabled: isEnabled }
  });
});

// Atualização Periódica de Status
async function refreshStatus(): Promise<void> {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'POPUP_GET_STATUS' }) as { success: boolean; data?: PopupStatusData };
    if (!res || !res.success || !res.data) {
      return;
    }

    const { whatsappReady, whatsappAuthenticated, metrics, integrationConfig } = res.data;

    // Atualiza Master Switch
    if (integrationConfig) {
      updateMasterSwitchUI(integrationConfig.enabled);
    }

    // Badge WhatsApp
    if (whatsappReady && whatsappAuthenticated) {
      badgeWa.className = 'inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-medium bg-emerald-500/20 text-emerald-400 border border-emerald-500/30';
      badgeWa.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-emerald-400"></span> WA Conectado';
    } else {
      badgeWa.className = 'inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10px] font-medium bg-red-500/20 text-red-400 border border-red-500/30';
      badgeWa.innerHTML = '<span class="w-1.5 h-1.5 rounded-full bg-red-400"></span> WA Offline';
    }

    // Contadores
    stat5min.textContent = String(metrics.sentLast5Minutes);
    statHour.textContent = `${metrics.sentLastHour} / 120`;
    statQueue.textContent = String(metrics.queueLength);
    statDeadletter.textContent = String(metrics.deadLetterCount);

    // Mensagem de Status da Fila
    if (metrics.statusMessage) {
      statStatusMessage.textContent = metrics.statusMessage;
    }

    // Caixa de Erro
    if (metrics.lastErrorDetails && metrics.lastErrorDetails.trim().length > 0) {
      errorBox.classList.remove('hidden');
      errorMessageDetail.textContent = metrics.lastErrorDetails;
    } else {
      errorBox.classList.add('hidden');
    }

    // Semáforo de Risco Anti-Ban
    if (metrics.isBlocked) {
      riskBadge.className = 'px-2 py-0.5 rounded text-[10px] font-bold bg-red-500/20 text-red-300 border border-red-500/30';
      riskBadge.textContent = 'LIMITE ATINGIDO (BLOQUEADO)';
    } else if (metrics.isWarning) {
      riskBadge.className = 'px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/20 text-amber-300 border border-amber-500/30';
      riskBadge.textContent = 'ATENÇÃO (>80% COTA)';
    } else {
      riskBadge.className = 'px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-500/20 text-emerald-300 border border-emerald-500/30';
      riskBadge.textContent = 'RISCO BAIXO';
    }

    // Botão de Pausa de Emergência
    if (metrics.isPaused) {
      btnEmergencyPause.textContent = 'Retomar Envios';
      btnEmergencyPause.className = 'px-3 py-1 rounded-lg text-xs font-semibold bg-emerald-600 hover:bg-emerald-500 text-white transition';
    } else {
      btnEmergencyPause.textContent = 'Pausar Envios';
      btnEmergencyPause.className = 'px-3 py-1 rounded-lg text-xs font-semibold bg-amber-500/20 text-amber-300 hover:bg-amber-500/30 border border-amber-500/40 transition';
    }

  } catch {
    // Background ainda inicializando
  }
}

// Botão Copiar Erro
btnCopyError.addEventListener('click', async () => {
  const text = errorMessageDetail.textContent || '';
  if (!text) return;

  // navigator.clipboard falha em popups de extensão quando o foco muda;
  // fallback com textarea + execCommand é confiável em qualquer contexto.
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
    } finally {
      ta.remove();
    }
  }

  const orig = btnCopyError.textContent;
  btnCopyError.textContent = '✓ Copiado!';
  setTimeout(() => {
    btnCopyError.textContent = orig;
  }, 2000);
});

// Registro persistido da última exportação (chrome.storage.local). O storage
// é fronteira externa: normalizamos em vez de castar a forma.
interface LastExportRecord {
  failures: string[];
  exportedFiles: number;
  totalChats: number;
  format: string;
  finishedAt: string;
}

function toLastExportRecord(raw: unknown): LastExportRecord | null {
  if (raw === null || typeof raw !== 'object') return null;
  const failures = 'failures' in raw && Array.isArray(raw.failures)
    ? raw.failures.filter((f): f is string => typeof f === 'string')
    : [];
  const exportedFiles = 'exportedFiles' in raw && typeof raw.exportedFiles === 'number' ? raw.exportedFiles : 0;
  const totalChats = 'totalChats' in raw && typeof raw.totalChats === 'number' ? raw.totalChats : 0;
  const format = 'format' in raw && typeof raw.format === 'string' ? raw.format : 'n/d';
  const finishedAt = 'finishedAt' in raw && typeof raw.finishedAt === 'string' ? raw.finishedAt : '';
  return { failures, exportedFiles, totalChats, format, finishedAt };
}

// Botão Baixar Log: gera um .txt com o diagnóstico completo da última
// exportação (inclui falhas persistidas no storage, que sobrevivem ao
// fechamento do popup). Confiável mesmo quando o clipboard falha.
btnDownloadLog.addEventListener('click', async () => {
  const stored = await chrome.storage.local.get('lastExport');
  const lastExport = toLastExportRecord('lastExport' in stored ? stored.lastExport : undefined);

  const lines: string[] = [];
  lines.push(`WA Bridge - Log de exportação (${new Date().toISOString()})`);
  if (lastExport) {
    lines.push(`Formato: ${lastExport.format}`);
    lines.push(`Conversas: ${lastExport.totalChats} | Arquivos: ${lastExport.exportedFiles} | Falhas: ${lastExport.failures.length}`);
    if (lastExport.finishedAt) lines.push(`Concluído em: ${lastExport.finishedAt}`);
    if (lastExport.failures.length) {
      lines.push('', '--- Falhas ---');
      lines.push(...lastExport.failures);
    }
  } else {
    lines.push('(Nenhuma exportação concluída registrada no storage)');
  }
  const vis = errorMessageDetail.textContent?.trim();
  if (vis) lines.push('', '--- Visível no popup ---', vis);

  const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `wa-bridge-export-log-${Date.now()}.txt`;
  a.click();
  URL.revokeObjectURL(url);

  const orig = btnDownloadLog.textContent;
  btnDownloadLog.textContent = '✓ Baixado!';
  setTimeout(() => {
    btnDownloadLog.textContent = orig;
  }, 2000);
});

// Botões da Fila
btnForceRetry.addEventListener('click', async () => {
  btnForceRetry.disabled = true;
  statStatusMessage.textContent = 'Tentando reprocessar fila agora...';
  try {
    await chrome.runtime.sendMessage({ type: 'POPUP_RETRY_QUEUE' });
  } finally {
    btnForceRetry.disabled = false;
    void refreshStatus();
  }
});

btnClearQueue.addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'POPUP_CLEAR_QUEUE' });
  errorBox.classList.add('hidden');
  errorMessageDetail.textContent = '';
  void refreshStatus();
});

btnEmergencyPause.addEventListener('click', async () => {
  await chrome.runtime.sendMessage({ type: 'POPUP_TOGGLE_PAUSE' });
  await refreshStatus();
});

// Disparo Direto no WhatsApp
btnQuickSend.addEventListener('click', async () => {
  let to = quickTo.value.trim().replace(/[^\d+]/g, '');
  const message = quickMsg.value.trim();

  if (!to || !message) {
    alert('Preencha o número de destino e a mensagem');
    return;
  }

  // Normalização automática de números brasileiros
  if ((to.length === 10 || to.length === 11) && !to.startsWith('55')) {
    to = `55${to}`;
  }

  btnQuickSend.disabled = true;
  btnQuickSend.textContent = 'Enviando agora...';

  try {
    const res = await chrome.runtime.sendMessage({
      type: 'POPUP_DIRECT_SEND',
      payload: { to, message, priority: 'high', simulateTyping: true }
    }) as { success: boolean; data?: { status: string }; error?: string };

    if (!res || !res.success) {
      throw new Error(res?.error || 'Erro ao enviar mensagem.');
    }

    quickMsg.value = '';
    statStatusMessage.textContent = `Disparado para ${to}! Olhe a tela do WhatsApp.`;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    alert(`Erro no disparo: ${msg}`);
  } finally {
    btnQuickSend.disabled = false;
    btnQuickSend.textContent = 'Enviar pelo WhatsApp (Digitação Humana)';
    void refreshStatus();
  }
});

// Salvar Configurações de Integração
btnSaveIntegration.addEventListener('click', async () => {
  const newConfig: Partial<IntegrationConfig> = {
    outgoingWebhookUrl: cfgOutWebhook.value.trim(),
    pollingUrl: cfgInPolling.value.trim(),
    pollingIntervalSec: Math.max(2, Number(cfgPollingSec.value) || 5),
    apiKey: cfgIntegrationKey.value.trim()
  };

  btnSaveIntegration.disabled = true;
  btnSaveIntegration.textContent = 'Salvando...';

  try {
    await chrome.runtime.sendMessage({
      type: 'POPUP_UPDATE_INTEGRATION_CONFIG',
      payload: newConfig
    });
    alert('Configurações de integração salvas com sucesso!');
  } finally {
    btnSaveIntegration.disabled = false;
    btnSaveIntegration.textContent = 'Salvar Configurações de Integração';
  }
});

// Ações de Exportação
//
// Fluxo fragmentado dirigido pelo SERVICE WORKER: o popup dispara
// POPUP_EXPORT_START e acompanha EXPORT_PROGRESS. O loop roda no background
// (uma conversa por vez, arquivo baixado via chrome.downloads), então fechar
// o popup não aborta a exportação e não há prompt de múltiplos downloads.

interface ExportProgressPayload {
  running?: boolean;
  exportedFiles?: number;
  failures?: string[];
  currentChatName?: string;
  percent?: number;
  done?: boolean;
}

async function handleExport(format: 'json' | 'sqlite'): Promise<void> {
  const scope = exportScope.value as 'all' | 'contacts' | 'groups';
  const sanitizePii = exportPii.checked;
  const includeQuotedFaq = exportFaq.checked;

  exportProgressContainer.classList.remove('hidden');
  exportStatusText.textContent = 'Iniciando exportação...';
  exportPercentText.textContent = '0%';
  exportProgressBar.style.width = '0%';

  btnExportJson.disabled = true;
  btnExportSqlite.disabled = true;

  try {
    // Diagnóstico amigável antes de iniciar. A permissão "downloads" é
    // obrigatória (sem ela nem o fallback de download funciona). A "offscreen"
    // é preferencial: se ausente, o background cai para `data:` URL com
    // backpressure — avisamos, mas deixamos exportar.
    const perms = await chrome.permissions.getAll();
    const active = new Set(perms.permissions ?? []);
    if (!active.has('downloads') || typeof chrome.downloads?.download !== 'function') {
      throw new Error(
        'Permissão "downloads" não ativa (API indisponível). Abra chrome://extensions, remova a extensão antiga e clique em ' +
          '"Carregar sem compactação" selecionando a pasta extension/dist (novas permissões exigem recarga completa — um reload NÃO basta).'
      );
    }
    if (!active.has('offscreen') || typeof chrome.offscreen?.createDocument !== 'function') {
      console.warn('[Popup] Permissão "offscreen" ausente; downloads usarão data: URL (mais lento, mais memória).');
    }

    const res = await chrome.runtime.sendMessage({
      type: 'POPUP_EXPORT_START',
      payload: { format, scope, sanitizePii, includeQuotedFaq } as ExportFilterOptions & { format: 'json' | 'sqlite' }
    }) as { success: boolean; error?: string };

    if (!res || !res.success) {
      throw new Error(res?.error || 'Erro ao iniciar a exportação.');
    }

    exportStatusText.textContent = 'Exportando conversas (pode fechar este popup — ela continua em segundo plano)...';
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err);
    alert(`Erro na exportação: ${errorMsg}`);
    btnExportJson.disabled = false;
    btnExportSqlite.disabled = false;
  }
}

// Ouvinte de progresso (eventos enviados pelo service worker durante o loop)
chrome.runtime.onMessage.addListener((msg: unknown) => {
  if (!msg || typeof msg !== 'object') return;
  const m = msg as Record<string, unknown>;
  if (m.type !== 'EXPORT_PROGRESS' || !m.payload || typeof m.payload !== 'object') return;

  const p = m.payload as ExportProgressPayload;
  exportProgressContainer.classList.remove('hidden');
  exportStatusText.textContent = p.currentChatName || 'Processando...';
  const percent = Math.min(100, Math.max(0, Number(p.percent) || 0));
  exportPercentText.textContent = `${percent}%`;
  exportProgressBar.style.width = `${percent}%`;

  if (p.done) {
    btnExportJson.disabled = false;
    btnExportSqlite.disabled = false;
    if (p.failures && p.failures.length > 0) {
      // Mostra os motivos na própria barra (diagnóstico imediato), não só
      // na caixa de erro — "0 arquivo(s), N falhas" sem motivo nenhum é
      // indistinguível de um bug.
      const reasons = p.failures.slice(0, 3).join(' | ');
      const more = p.failures.length > 3 ? ` (+${p.failures.length - 3} demais)` : '';
      exportStatusText.textContent = `${p.currentChatName} → ${reasons}${more}`;
      errorBox.classList.remove('hidden');
      errorMessageDetail.textContent = `Conversas que falharam na exportação:\n${p.failures.join('\n')}`;
    }
  }
});

btnExportJson.addEventListener('click', () => handleExport('json'));
btnExportSqlite.addEventListener('click', () => handleExport('sqlite'));

// Salvar Configurações Anti-Ban
btnSaveAntiban.addEventListener('click', async () => {
  const settings = {
    maxPerMinute: Number(cfgRateMin.value) || 15,
    maxPerHour: Number(cfgRateHour.value) || 120
  };

  await chrome.runtime.sendMessage({
    type: 'POPUP_UPDATE_SETTINGS',
    payload: { rateLimits: settings }
  });

  alert('Parâmetros Anti-Ban salvos com sucesso!');
  void refreshStatus();
});

// Carregar Configurações Iniciais Salvas
async function loadStoredSettings(): Promise<void> {
  const stored = await chrome.storage.local.get(['integrationConfig', 'rateLimits']);
  if (stored.integrationConfig && typeof stored.integrationConfig === 'object') {
    const cfg = stored.integrationConfig as Partial<IntegrationConfig>;
    updateMasterSwitchUI(Boolean(cfg.enabled));
    if (cfg.outgoingWebhookUrl) cfgOutWebhook.value = cfg.outgoingWebhookUrl;
    if (cfg.pollingUrl) cfgInPolling.value = cfg.pollingUrl;
    if (cfg.pollingIntervalSec) cfgPollingSec.value = String(cfg.pollingIntervalSec);
    if (cfg.apiKey) cfgIntegrationKey.value = cfg.apiKey;
  }
}

// Inicialização
loadStoredSettings();
void refreshStatus();

// Mostra o estado real das permissões de exportação — se `downloads` não foi
// concedida, `chrome.downloads` é undefined e o Chrome mostra o prompt de
// "vários arquivos" (ou o download falha). Indicar isso na UI elimina a
// ambiguidade de "está pedindo autorização".
async function refreshExportPermissions(): Promise<void> {
  try {
    const perms = await chrome.permissions.getAll();
    const active = new Set(perms.permissions ?? []);
    const downloadsOk = active.has('downloads') && typeof chrome.downloads?.download === 'function';
    const offscreenOk = active.has('offscreen') && typeof chrome.offscreen?.createDocument === 'function';

    if (downloadsOk && offscreenOk) {
      // Tudo OK, mas o usuário ainda pode ver o prompt se a extensão foi
      // bloqueada em chrome://settings/content/automaticDownloads.
      permsStatusDot.className = 'w-2 h-2 rounded-full bg-emerald-400';
      permsStatusText.textContent =
        'Permissões OK. Se ainda pedir para baixar: chrome://settings/content/automaticDownloads → permita a extensão';
    } else if (downloadsOk) {
      // Downloads funciona (obrigatório); offscreen ausente → fallback data: URL.
      permsStatusDot.className = 'w-2 h-2 rounded-full bg-amber-400';
      permsStatusText.textContent = 'Permissão "offscreen" ausente — recarregue a extensão em chrome://extensions';
    } else {
      permsStatusDot.className = 'w-2 h-2 rounded-full bg-red-500';
      permsStatusText.textContent =
        'Permissão "downloads" NÃO concedida — remova e recarregue a extensão (extension/dist)';
    }
  } catch {
    permsStatusDot.className = 'w-2 h-2 rounded-full bg-slate-500';
    permsStatusText.textContent = 'Não foi possível verificar as permissões';
  }
}
void refreshExportPermissions();

// Se uma exportação está em andamento (popup foi fechado e reaberto),
// readapta a UI em vez de mostrar os botões prontos.
void chrome.runtime
  .sendMessage({ type: 'POPUP_EXPORT_STATUS' })
  .then((res: unknown) => {
    const r = res as { success?: boolean; data?: { running?: boolean; currentChatName?: string; percent?: number } } | undefined;
    if (r?.success && r.data?.running) {
      exportProgressContainer.classList.remove('hidden');
      exportStatusText.textContent = r.data.currentChatName || 'Exportação em andamento...';
      const percent = Math.min(100, Math.max(0, Number(r.data.percent) || 0));
      exportPercentText.textContent = `${percent}%`;
      exportProgressBar.style.width = `${percent}%`;
      btnExportJson.disabled = true;
      btnExportSqlite.disabled = true;
      return;
    }

    // Sem export em andamento: recupera o log da última exportação do
    // storage, para que falhas sobrevivam ao fechamento do popup.
    void chrome.storage.local.get('lastExport').then((stored: unknown) => {
      const raw = stored && typeof stored === 'object' && 'lastExport' in stored ? stored.lastExport : undefined;
      const last = toLastExportRecord(raw);
      if (last && last.failures.length > 0) {
        errorBox.classList.remove('hidden');
        errorMessageDetail.textContent =
          `Última exportação: ${last.exportedFiles} arquivo(s), ${last.failures.length} falha(s).\n\n` +
          last.failures.join('\n');
      }
    }).catch(() => {});
  })
  .catch(() => {});
setInterval(() => {
  void refreshStatus();
  void refreshExportPermissions();
}, 1500);
