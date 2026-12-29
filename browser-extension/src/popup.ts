import { repromptLocal } from '../../src/core/reprompter.js';
import { measureText } from '../../src/core/tokenizer.js';
import type { ApiProvider, RepromptMode, RepromptResult } from '../../src/core/types.js';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const input = $<HTMLTextAreaElement>('input');
const stats = $('stats');
const statusPill = $('statusPill');
const runBtn = $<HTMLButtonElement>('runBtn');
const errorBox = $('error');
const outWrap = $('outWrap');
const delta = $('delta');
const output = $('output');
const copyBtn = $<HTMLButtonElement>('copyBtn');
const engineSel = $<HTMLSelectElement>('engineSel');
const providerSel = $<HTMLSelectElement>('providerSel');
const apiKeyInput = $<HTMLInputElement>('apiKeyInput');
const modelInput = $<HTMLInputElement>('modelInput');
const baseUrlRow = $('baseUrlRow');
const baseUrlInput = $<HTMLInputElement>('baseUrlInput');
const saveBtn = $<HTMLButtonElement>('saveBtn');
const saveMsg = $('saveMsg');

let mode: RepromptMode = 'full';

function setActiveMode(next: RepromptMode) {
  mode = next;
  document.querySelectorAll<HTMLButtonElement>('#modeRow .chip').forEach((c) => {
    c.classList.toggle('active', c.dataset.mode === next);
  });
}

function updateStats() {
  stats.textContent = `${measureText(input.value).estimatedTokens} est. tokens`;
}

function updateStatusPill() {
  statusPill.textContent = engineSel.value === 'api' ? `API · ${providerSel.value}` : 'Local · 0 tok';
  baseUrlRow.hidden = providerSel.value !== 'openai-compatible';
}

document.querySelectorAll<HTMLButtonElement>('#modeRow .chip').forEach((chip) => {
  chip.addEventListener('click', () => setActiveMode(chip.dataset.mode as RepromptMode));
});

input.addEventListener('input', updateStats);
engineSel.addEventListener('change', updateStatusPill);
providerSel.addEventListener('change', updateStatusPill);

if (typeof chrome !== 'undefined' && chrome.storage?.local) {
  chrome.storage.local.get(['defaultMode', 'engine', 'provider', 'apiKey', 'model', 'baseUrl'], (data) => {
    if (data.defaultMode) setActiveMode(data.defaultMode as RepromptMode);
    if (data.engine) engineSel.value = data.engine as string;
    if (data.provider) providerSel.value = data.provider as string;
    if (data.apiKey) apiKeyInput.value = data.apiKey as string;
    if (data.model) modelInput.value = data.model as string;
    if (data.baseUrl) baseUrlInput.value = data.baseUrl as string;
    updateStatusPill();
  });
}

saveBtn.addEventListener('click', () => {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  chrome.storage.local.set(
    {
      defaultMode: mode,
      engine: engineSel.value,
      provider: providerSel.value as ApiProvider,
      apiKey: apiKeyInput.value.trim(),
      model: modelInput.value.trim(),
      baseUrl: baseUrlInput.value.trim(),
    },
    () => {
      saveMsg.textContent = 'Saved locally';
      updateStatusPill();
      window.setTimeout(() => (saveMsg.textContent = ''), 1800);
    },
  );
});

runBtn.addEventListener('click', async () => {
  const raw = input.value.trim();
  if (!raw) {
    errorBox.textContent = 'Enter a prompt first.';
    errorBox.hidden = false;
    return;
  }
  errorBox.hidden = true;
  runBtn.disabled = true;
  try {
    let result: RepromptResult;
    if (engineSel.value === 'api' && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      const resp = (await chrome.runtime.sendMessage({
        type: 'REPROMPT_API',
        prompt: raw,
        mode,
      })) as { ok: boolean; result?: RepromptResult; error?: string };
      if (!resp?.ok || !resp.result) throw new Error(resp?.error || 'API call failed');
      result = resp.result;
    } else {
      result = repromptLocal(raw, { mode });
    }
    outWrap.hidden = false;
    delta.textContent =
      result.tokenDelta <= 0
        ? `${result.analysis.tokens.estimatedTokens} → ${result.outputTokens.estimatedTokens} est. tok (${result.tokenDeltaPercent}%)`
        : `${result.analysis.tokens.estimatedTokens} → ${result.outputTokens.estimatedTokens} est. tok (+${result.tokenDeltaPercent}%)`;
    output.textContent = result.output;
  } catch (err) {
    errorBox.textContent = err instanceof Error ? err.message : String(err);
    errorBox.hidden = false;
  } finally {
    runBtn.disabled = false;
  }
});

copyBtn.addEventListener('click', async () => {
  await navigator.clipboard.writeText(output.textContent || '');
  copyBtn.textContent = 'Copied';
  window.setTimeout(() => (copyBtn.textContent = 'Copy'), 1400);
});

updateStats();
updateStatusPill();
