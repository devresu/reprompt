import { App, applyDocumentTheme, applyHostStyleVariables } from '@modelcontextprotocol/ext-apps';
import { measureText } from '../core/tokenizer.js';
import type { CompressionResult, RepromptMode, RepromptResult, UsageAuditReport } from '../core/types.js';

interface EngineStatus {
  apiConfigured: boolean;
  provider: string | null;
  model: string | null;
  defaultWorkspace?: string;
}

interface Payload {
  initialPrompt?: string;
  initialMode?: RepromptMode;
  result?: RepromptResult | null;
  audit?: UsageAuditReport | null;
  compression?: CompressionResult | null;
  engineStatus?: EngineStatus;
}

const app = new App({ name: 'Reprompt', version: '1.0.0' }, {});
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const root = $('root');
const engineBadge = $('engineBadge');
const promptInput = $<HTMLTextAreaElement>('promptInput');
const inputMeta = $('inputMeta');
const undoBtn = $<HTMLButtonElement>('undoBtn');
const runBtn = $<HTMLButtonElement>('runBtn');
const runLabel = $('runLabel');
const errorBox = $('errorBox');
const outCard = $('outCard');
const qlockChip = $('qlockChip');
const deltaChip = $('deltaChip');
const turnsNote = $('turnsNote');
const outText = $('outText');
const whyLine = $('whyLine');
const copyBtn = $<HTMLButtonElement>('copyBtn');
const attachBtn = $<HTMLButtonElement>('attachBtn');
const sendBtn = $<HTMLButtonElement>('sendBtn');
const wsInput = $<HTMLInputElement>('wsInput');
const auditBtn = $<HTMLButtonElement>('auditBtn');
const auditOut = $('auditOut');
const compInput = $<HTMLTextAreaElement>('compInput');
const compMeta = $('compMeta');
const compBtn = $<HTMLButtonElement>('compBtn');
const compOutWrap = $('compOutWrap');
const compBadge = $('compBadge');
const compOut = $('compOut');
const copyCompBtn = $<HTMLButtonElement>('copyCompBtn');
const toast = $('toast');

let mode: RepromptMode = 'full';
let lastDraft = '';
let currentResult: RepromptResult | null = null;
let currentComp: CompressionResult | null = null;
let connected = false;
let toastTimer: number | undefined;

function notify(msg: string) {
  toast.textContent = msg;
  toast.hidden = false;
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (toast.hidden = true), 2000);
}

function setMode(next: RepromptMode) {
  mode = next;
  document.querySelectorAll<HTMLButtonElement>('#modeBar .mode').forEach((b) => {
    b.classList.toggle('active', b.dataset.mode === next);
  });
  runLabel.textContent = next === 'compact' ? 'Save Usage' : 'Reprompt';
}

function updateInputMeta() {
  inputMeta.textContent = `${measureText(promptInput.value).estimatedTokens} est. tok`;
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function renderResult(res: RepromptResult | null) {
  currentResult = res;
  if (!res) {
    outCard.hidden = true;
    return;
  }
  outCard.hidden = false;
  qlockChip.textContent = res.qualityLock.totalAnchors > 0
    ? `Q-Lock ${res.qualityLock.coveragePercent}% (${res.qualityLock.preservedAnchors}/${res.qualityLock.totalAnchors})`
    : 'Q-Lock OK';
  deltaChip.textContent = res.tokenDelta <= 0
    ? `${res.analysis.tokens.estimatedTokens} → ${res.outputTokens.estimatedTokens} tok (${res.tokenDeltaPercent}%)`
    : `${res.analysis.tokens.estimatedTokens} → ${res.outputTokens.estimatedTokens} tok (+${res.tokenDeltaPercent}%)`;
  turnsNote.textContent = res.savings.estimatedReworkTurnsSaved > 0
    ? `~${res.savings.estimatedReworkTurnsSaved} rework turn${res.savings.estimatedReworkTurnsSaved === 1 ? '' : 's'} saved`
    : `${res.analysis.intent}`;
  outText.textContent = res.output;
  whyLine.textContent = res.summary.join(' ');

  const caps = connected ? app.getHostCapabilities() : undefined;
  attachBtn.hidden = !caps?.updateModelContext;
  sendBtn.hidden = !caps?.message;
}

function renderAudit(report: UsageAuditReport) {
  auditOut.hidden = false;
  const header = `<div><strong>Grade ${report.efficiencyGrade}</strong> · Fixed ~${report.estimatedFixedTokensPerTurn} tok/turn · ${report.mcpServerCount} MCP · Save ~${report.estimatedSavingsPer20Turns}/20 turns</div>`;
  const items = report.findings.length
    ? report.findings.slice(0, 5).map(
        (f) => `<div class="finding"><strong>${esc(f.title)}</strong> (−~${f.estimatedSavingsTokens}/turn)<br/><span class="meta">${esc(f.action)}</span></div>`,
      ).join('')
    : `<div class="finding meta">No major context bloat found.</div>`;
  auditOut.innerHTML = header + items;
}

function renderComp(comp: CompressionResult) {
  currentComp = comp;
  compOutWrap.hidden = false;
  compBadge.textContent = `${comp.originalTokens.estimatedTokens} → ${comp.compressedTokens.estimatedTokens} tok (−${comp.savedPercent}%) · Q-Lock ${comp.qualityLock.coveragePercent}%`;
  compOut.textContent = comp.compressed;
}

function applyPayload(p?: Payload) {
  if (!p) return;
  if (p.engineStatus) {
    engineBadge.textContent = p.engineStatus.apiConfigured ? `Local · API ready` : 'Local · 0 tok';
    if (!wsInput.value && p.engineStatus.defaultWorkspace) {
      wsInput.placeholder = p.engineStatus.defaultWorkspace;
    }
  }
  if (p.initialMode) setMode(p.initialMode);
  if (p.initialPrompt) {
    promptInput.value = p.initialPrompt;
    updateInputMeta();
  }
  if (p.result) renderResult(p.result);
  if (p.audit) {
    ($<HTMLDetailsElement>('optDrawer')).open = true;
    renderAudit(p.audit);
  }
  if (p.compression) {
    ($<HTMLDetailsElement>('optDrawer')).open = true;
    renderComp(p.compression);
  }
}

async function copy(text: string, msg: string) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  notify(msg);
}

async function runTransform() {
  const raw = promptInput.value.trim();
  if (!raw) {
    errorBox.textContent = 'Enter a prompt first.';
    errorBox.hidden = false;
    return;
  }
  errorBox.hidden = true;
  lastDraft = raw;
  undoBtn.hidden = false;
  root.classList.add('busy');
  runBtn.disabled = true;
  try {
    const res = await app.callServerTool({
      name: 'reprompt_app_transform',
      arguments: { prompt: raw, mode, depth: 'balanced', useApi: false },
    });
    if (res.isError) throw new Error(res.content.map((c) => ('text' in c ? c.text : '')).join(' '));
    applyPayload(res.structuredContent as Payload | undefined);
    notify('Done · Q-Lock verified');
  } catch (err) {
    errorBox.textContent = err instanceof Error ? err.message : String(err);
    errorBox.hidden = false;
  } finally {
    root.classList.remove('busy');
    runBtn.disabled = false;
  }
}

document.querySelectorAll<HTMLButtonElement>('#modeBar .mode').forEach((b) => {
  b.addEventListener('click', () => setMode(b.dataset.mode as RepromptMode));
});
promptInput.addEventListener('input', updateInputMeta);
promptInput.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
    e.preventDefault();
    void runTransform();
  }
});
runBtn.addEventListener('click', () => void runTransform());
undoBtn.addEventListener('click', () => {
  if (!lastDraft) return;
  promptInput.value = lastDraft;
  updateInputMeta();
  notify('Draft restored');
});
copyBtn.addEventListener('click', () => {
  if (currentResult) void copy(currentResult.output, 'Copied');
});
attachBtn.addEventListener('click', async () => {
  if (!currentResult) return;
  await app.updateModelContext({
    content: [
      {
        type: 'text',
        text: currentResult.output,
        _meta: {
          'com.google.antigravity/ui': {
            label: `Reprompt (${currentResult.mode})`,
            description: `${currentResult.outputTokens.estimatedTokens} est. tok · Q-Lock ${currentResult.qualityLock.coveragePercent}%`,
          },
        },
      },
    ],
  });
  notify('Attached to next message');
});
sendBtn.addEventListener('click', async () => {
  if (!currentResult) return;
  await app.sendMessage({ role: 'user', content: [{ type: 'text', text: currentResult.output }] });
  notify('Sent');
});
auditBtn.addEventListener('click', async () => {
  auditBtn.disabled = true;
  try {
    const res = await app.callServerTool({
      name: 'reprompt_app_optimize',
      arguments: { workspacePath: wsInput.value.trim() || undefined, target: 'all' },
    });
    const sc = res.structuredContent as Payload | undefined;
    if (sc?.audit) renderAudit(sc.audit);
  } finally {
    auditBtn.disabled = false;
  }
});
compInput.addEventListener('input', () => {
  compMeta.textContent = `${measureText(compInput.value).estimatedTokens} est. tok`;
});
compBtn.addEventListener('click', async () => {
  const txt = compInput.value.trim();
  if (!txt) return;
  const res = await app.callServerTool({ name: 'reprompt_app_optimize', arguments: { text: txt } });
  const sc = res.structuredContent as Payload | undefined;
  if (sc?.compression) renderComp(sc.compression);
});
copyCompBtn.addEventListener('click', () => {
  if (currentComp) void copy(currentComp.compressed, 'Compressed text copied');
});

app.ontoolinput = ({ arguments: args }) => {
  const r = args as { prompt?: string; mode?: RepromptMode } | undefined;
  if (r?.prompt) { promptInput.value = r.prompt; updateInputMeta(); }
  if (r?.mode) setMode(r.mode);
};
app.ontoolresult = (result) => applyPayload(result.structuredContent as Payload | undefined);
app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function init() {
  updateInputMeta();
  try {
    await app.connect();
    connected = true;
    const ctx = app.getHostContext();
    if (ctx?.theme) applyDocumentTheme(ctx.theme);
    if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
    const caps = app.getHostCapabilities();
    attachBtn.hidden = !caps?.updateModelContext;
    sendBtn.hidden = !caps?.message;
    const res = await app.callServerTool({ name: 'reprompt_app_history', arguments: { action: 'list' } });
    applyPayload(res.structuredContent as Payload | undefined);
  } catch {
    // standalone preview safe
  }
}

void init();
