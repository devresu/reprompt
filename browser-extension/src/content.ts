import { repromptLocal } from '../../src/core/reprompter.js';
import { measureText } from '../../src/core/tokenizer.js';
import type { RepromptMode, RepromptResult } from '../../src/core/types.js';

const ROOT_ID = 'rp-ext-anchor';
const POPOVER_ID = 'rp-ext-popover';
const TOAST_ID = 'rp-ext-toast';

const MODES: Array<{ id: RepromptMode; label: string; desc: string }> = [
  { id: 'full', label: 'Full', desc: 'Refocus + deepen + organize' },
  { id: 'refocus', label: 'Refocus', desc: 'Isolate your real goal' },
  { id: 'deepen', label: 'Deepen', desc: 'Add edge cases & checks' },
  { id: 'organize', label: 'Organize', desc: 'Clean Markdown sections' },
  { id: 'compact', label: 'Compact', desc: 'Cut tokens to save usage' },
];

const SUMMARIZE_PROMPT =
  'Summarize this conversation into a compact handoff under 250 words: Goal, Decisions made, Key files/facts, Open tasks, and Next step. Omit fluff.';

let activeMode: RepromptMode = 'full';
let useApi = false;
let lastOriginal: string | null = null;
let popoverOpen = false;
let toastTimer: number | undefined;
let lastEditor: HTMLElement | null = null;

// Sync user defaults from extension storage safely (works even on synthetic test pages without chrome.storage).
function loadSettings() {
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    chrome.storage.local.get(['defaultMode', 'engine'], (items) => {
      if (items?.defaultMode && MODES.some((m) => m.id === items.defaultMode)) {
        activeMode = items.defaultMode as RepromptMode;
      }
      useApi = items?.engine === 'api';
    });
    chrome.storage.onChanged.addListener((changes) => {
      if (changes.defaultMode?.newValue) activeMode = changes.defaultMode.newValue as RepromptMode;
      if (changes.engine) useApi = changes.engine.newValue === 'api';
    });
  }
}

function getLogoSvg(size = 15): string {
  return `<svg viewBox="0 0 128 128" width="${size}" height="${size}" fill="none" aria-hidden="true">
    <path d="M40.5 57C43.2 44.6 54.3 35.5 67.5 35.5C78.4 35.5 87.8 41.6 92.5 50.6" stroke="currentColor" stroke-width="10" stroke-linecap="round"/>
    <path d="M95.5 37.5L93.4 51.8L79.3 49.0" stroke="currentColor" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M87.5 71C84.8 83.4 73.7 92.5 60.5 92.5C49.6 92.5 40.2 86.4 35.5 77.4" stroke="currentColor" stroke-width="10" stroke-linecap="round"/>
    <path d="M32.5 90.5L34.6 76.2L48.7 79.0" stroke="currentColor" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M64 49L68.4 59.6L79 64L68.4 68.4L64 79L59.6 68.4L49 64L59.6 59.6L64 49Z" fill="currentColor"/>
  </svg>`;
}

function findComposerEditor(): HTMLElement | null {
  return (
    document.querySelector<HTMLElement>('div.ProseMirror[contenteditable="true"]') ||
    document.querySelector<HTMLElement>('[contenteditable="true"][role="textbox"]') ||
    document.querySelector<HTMLElement>('fieldset [contenteditable="true"]') ||
    document.querySelector<HTMLElement>('textarea[placeholder]')
  );
}

function findToolbarTarget(editor: HTMLElement): { container: HTMLElement; mode: 'inline' | 'wrapper' } | null {
  const fieldset = editor.closest('fieldset') || editor.closest('form') || editor.parentElement?.parentElement;
  if (!fieldset) return null;

  // Prefer the row holding buttons near the bottom of the composer.
  const buttons = Array.from(fieldset.querySelectorAll<HTMLButtonElement>('button')).filter(
    (b) => !b.closest(`#${ROOT_ID}`) && !b.closest(`#${POPOVER_ID}`),
  );
  if (buttons.length > 0) {
    const lastBtn = buttons[buttons.length - 1];
    const row = lastBtn.closest('div.flex') || lastBtn.parentElement;
    if (row && row instanceof HTMLElement) {
      return { container: row, mode: 'inline' };
    }
  }

  return fieldset instanceof HTMLElement ? { container: fieldset, mode: 'wrapper' } : null;
}

function readEditorText(editor: HTMLElement): string {
  if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement) {
    return editor.value.trim();
  }
  return (editor.innerText || editor.textContent || '').replace(/\u00a0/g, ' ').trim();
}

function writeEditorText(editor: HTMLElement, text: string): void {
  if (editor instanceof HTMLTextAreaElement || editor instanceof HTMLInputElement) {
    editor.focus();
    const proto = editor instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) {
      setter.call(editor, text);
    } else {
      editor.value = text;
    }
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    editor.dispatchEvent(new Event('change', { bubbles: true }));
    return;
  }

  // ProseMirror / contenteditable-safe replacement so internal editor state updates properly.
  editor.focus();
  const sel = window.getSelection();
  const range = document.createRange();
  range.selectNodeContents(editor);
  sel?.removeAllRanges();
  sel?.addRange(range);

  let replaced = false;
  try {
    replaced = document.execCommand('insertText', false, text);
  } catch {
    replaced = false;
  }

  if (!replaced || readEditorText(editor).replace(/\s+/g, ' ') !== text.trim().replace(/\s+/g, ' ')) {
    editor.innerHTML = '';
    const lines = text.split('\n');
    for (const line of lines) {
      const p = document.createElement('p');
      if (line.length > 0) {
        p.textContent = line;
      } else {
        p.appendChild(document.createElement('br'));
      }
      editor.appendChild(p);
    }
    editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
  }
}

function estimateVisibleThreadUsage(): { turns: number; tokens: number; level: 'ok' | 'warm' | 'heavy' } {
  const candidates = document.querySelectorAll<HTMLElement>(
    '[data-testid*="message"], [data-test-render-count], .font-claude-response, .font-user-message',
  );
  const seen = new Set<HTMLElement>();
  let totalText = '';
  let turns = 0;

  for (const el of Array.from(candidates)) {
    if (seen.has(el)) continue;
    if (Array.from(seen).some((p) => p.contains(el))) continue;
    seen.add(el);
    const txt = (el.innerText || '').trim();
    if (txt.length > 4) {
      totalText += txt + '\n';
      turns++;
    }
  }

  const tokens = totalText ? measureText(totalText).estimatedTokens : 0;
  const level = tokens >= 12000 || turns >= 24 ? 'heavy' : tokens >= 5000 || turns >= 12 ? 'warm' : 'ok';
  return { turns, tokens, level };
}

function showToast(message: string, withUndo = false) {
  let toast = document.getElementById(TOAST_ID);
  if (!toast) {
    toast = document.createElement('div');
    toast.id = TOAST_ID;
    toast.className = 'rp-ext-toast';
    toast.setAttribute('role', 'status');
    document.body.appendChild(toast);
  }
  toast.innerHTML = '';
  const span = document.createElement('span');
  span.textContent = message;
  toast.appendChild(span);

  if (withUndo && lastOriginal !== null) {
    const undo = document.createElement('button');
    undo.type = 'button';
    undo.className = 'rp-ext-toast-btn';
    undo.textContent = 'Undo';
    undo.addEventListener('click', () => {
      if (lastEditor && lastOriginal !== null) {
        writeEditorText(lastEditor, lastOriginal);
        lastOriginal = null;
        showToast('Original prompt restored');
      }
    });
    toast.appendChild(undo);
  }

  toast.classList.add('is-visible');
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    toast?.classList.remove('is-visible');
  }, 4200);
}

async function runReprompt(mode: RepromptMode) {
  const editor = findComposerEditor();
  if (!editor) {
    showToast('Composer box not found');
    return;
  }
  lastEditor = editor;
  const raw = readEditorText(editor);
  if (!raw) {
    togglePopover(true);
    showToast('Type a draft prompt first');
    return;
  }

  const btn = document.getElementById('rp-ext-btn');
  btn?.classList.add('is-working');
  try {
    let result: RepromptResult;
    if (useApi && typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      const resp = (await chrome.runtime.sendMessage({
        type: 'REPROMPT_API',
        prompt: raw,
        mode,
      })) as { ok: boolean; result?: RepromptResult; error?: string };
      if (!resp?.ok || !resp.result) {
        throw new Error(resp?.error || 'API reprompt failed');
      }
      result = resp.result;
    } else {
      result = repromptLocal(raw, { mode });
    }

    lastOriginal = raw;
    writeEditorText(editor, result.output);
    const deltaLabel =
      result.tokenDelta <= 0
        ? `−${Math.abs(result.tokenDelta)} tok (${result.tokenDeltaPercent}%)`
        : `+${result.tokenDelta} tok`;
    const qlock = result.qualityLock.totalAnchors > 0
      ? ` · Q-Lock ${result.qualityLock.coveragePercent}%`
      : '';
    showToast(`${mode} · ${result.analysis.tokens.estimatedTokens} → ${result.outputTokens.estimatedTokens} tok (${deltaLabel})${qlock}`, true);
    closePopover();
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'Reprompt failed');
  } finally {
    btn?.classList.remove('is-working');
  }
}

function closePopover() {
  popoverOpen = false;
  document.getElementById(POPOVER_ID)?.remove();
}

function togglePopover(forceOpen?: boolean) {
  const next = forceOpen ?? !popoverOpen;
  if (!next) {
    closePopover();
    return;
  }
  closePopover();
  const anchor = document.getElementById(ROOT_ID);
  if (!anchor) return;
  popoverOpen = true;

  const pop = document.createElement('div');
  pop.id = POPOVER_ID;
  pop.className = 'rp-ext-popover';
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'Reprompt menu');

  const usage = estimateVisibleThreadUsage();
  const usageNote =
    usage.level === 'heavy'
      ? `~${usage.tokens} visible tok (${usage.turns} turns) — fresh chat saves usage.`
      : usage.level === 'warm'
        ? `~${usage.tokens} visible tok (${usage.turns} turns) — consider summarizing soon.`
        : `~${usage.tokens} visible tok · light thread`;

  pop.innerHTML = `
    <div class="rp-ext-pop-head">
      <span class="rp-ext-pop-title">reprompt</span>
      <span class="rp-ext-pop-sub">${useApi ? 'BYOK API' : 'Local · 0 tok'}</span>
    </div>
    <div class="rp-ext-mode-list">
      ${MODES.map(
        (m) => `<button type="button" class="rp-ext-mode-item ${m.id === activeMode ? 'is-active' : ''}" data-rp-mode="${m.id}">
          <span class="rp-ext-mode-name">${m.label}</span>
          <span class="rp-ext-mode-desc">${m.desc}</span>
        </button>`,
      ).join('')}
    </div>
    <div class="rp-ext-divider"></div>
    <div class="rp-ext-usage">
      <div class="rp-ext-usage-label">Thread usage · ${usageNote}</div>
      <div class="rp-ext-usage-actions">
        <button type="button" class="rp-ext-mini-action" id="rp-ext-summarize">Insert handoff summary prompt</button>
        ${lastOriginal ? '<button type="button" class="rp-ext-mini-action" id="rp-ext-undo-pop">Undo last</button>' : ''}
      </div>
    </div>
  `;

  pop.querySelectorAll<HTMLButtonElement>('[data-rp-mode]').forEach((item) => {
    item.addEventListener('click', (e) => {
      e.stopPropagation();
      activeMode = item.dataset.rpMode as RepromptMode;
      void runReprompt(activeMode);
    });
  });

  pop.querySelector<HTMLButtonElement>('#rp-ext-summarize')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const editor = findComposerEditor();
    if (editor) {
      lastEditor = editor;
      lastOriginal = readEditorText(editor);
      writeEditorText(editor, SUMMARIZE_PROMPT);
      showToast('Inserted thread handoff prompt', Boolean(lastOriginal));
      closePopover();
    }
  });

  pop.querySelector<HTMLButtonElement>('#rp-ext-undo-pop')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (lastEditor && lastOriginal !== null) {
      writeEditorText(lastEditor, lastOriginal);
      lastOriginal = null;
      showToast('Original prompt restored');
      closePopover();
    }
  });

  document.body.appendChild(pop);
  const rect = anchor.getBoundingClientRect();
  const popRect = pop.getBoundingClientRect();
  const left = Math.max(12, Math.min(window.innerWidth - popRect.width - 12, rect.right - popRect.width));
  const top = Math.max(12, rect.top - popRect.height - 10);
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
}

function injectMiniButton() {
  const editor = findComposerEditor();
  if (!editor) return;
  const target = findToolbarTarget(editor);
  if (!target) return;

  const existing = document.getElementById(ROOT_ID);
  if (existing && target.container.contains(existing)) return;
  existing?.remove();

  const anchor = document.createElement('div');
  anchor.id = ROOT_ID;
  anchor.className = target.mode === 'wrapper' ? 'rp-ext-anchor is-floating' : 'rp-ext-anchor';

  const btn = document.createElement('button');
  btn.id = 'rp-ext-btn';
  btn.type = 'button';
  btn.className = 'rp-ext-btn';
  btn.title = 'Reprompt (click: regenerate · Shift+click or right-click: modes & usage)';
  btn.setAttribute('aria-label', 'Reprompt');
  btn.innerHTML = getLogoSvg(15);

  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.shiftKey) {
      togglePopover();
      return;
    }
    void runReprompt(activeMode);
  });

  btn.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    e.stopPropagation();
    togglePopover();
  });

  const caret = document.createElement('button');
  caret.type = 'button';
  caret.className = 'rp-ext-caret';
  caret.title = 'Reprompt modes & usage meter';
  caret.setAttribute('aria-label', 'Reprompt options');
  caret.textContent = '▾';
  caret.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    togglePopover();
  });

  anchor.appendChild(btn);
  anchor.appendChild(caret);

  if (target.mode === 'wrapper') {
    const pos = getComputedStyle(target.container).position;
    if (pos === 'static') target.container.style.position = 'relative';
    target.container.appendChild(anchor);
  } else {
    target.container.insertBefore(anchor, target.container.firstChild);
  }
}

document.addEventListener('click', (e) => {
  if (!popoverOpen) return;
  const target = e.target as Node;
  if (!document.getElementById(POPOVER_ID)?.contains(target) && !document.getElementById(ROOT_ID)?.contains(target)) {
    closePopover();
  }
});

let scheduled = false;
function scheduleInject() {
  if (scheduled) return;
  scheduled = true;
  window.setTimeout(() => {
    scheduled = false;
    injectMiniButton();
  }, 150);
}

loadSettings();
injectMiniButton();
const observer = new MutationObserver(scheduleInject);
observer.observe(document.body, { childList: true, subtree: true });
