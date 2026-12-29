import { repromptWithApi } from '../../src/core/byok.js';
import type { ApiProvider, PromptDepth, RepromptMode } from '../../src/core/types.js';

interface StoredSettings {
  engine?: 'local' | 'api';
  provider?: ApiProvider;
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  defaultMode?: RepromptMode;
  defaultDepth?: PromptDepth;
}

interface RepromptApiRequest {
  type: 'REPROMPT_API';
  prompt: string;
  mode: RepromptMode;
  depth?: PromptDepth;
}

chrome.runtime.onMessage.addListener((message: RepromptApiRequest, _sender, sendResponse) => {
  if (!message || message.type !== 'REPROMPT_API') return undefined;

  (async () => {
    const settings = (await chrome.storage.local.get([
      'engine',
      'provider',
      'apiKey',
      'model',
      'baseUrl',
      'defaultDepth',
    ])) as StoredSettings;

    if (!settings.apiKey || !settings.provider) {
      sendResponse({
        ok: false,
        error: 'No API key configured in Reprompt extension popup. Use Local mode or add a key in settings.',
      });
      return;
    }

    const result = await repromptWithApi(
      message.prompt,
      {
        provider: settings.provider,
        apiKey: settings.apiKey,
        model: settings.model || undefined,
        baseUrl: settings.baseUrl || undefined,
      },
      {
        mode: message.mode,
        depth: message.depth ?? settings.defaultDepth ?? 'balanced',
      },
    );
    sendResponse({ ok: true, result });
  })().catch((err) => {
    sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
  });

  return true; // keep channel open for async response
});
