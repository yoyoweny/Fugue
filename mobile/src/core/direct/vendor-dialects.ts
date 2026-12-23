import type { ExplicitReasoningEffort } from '@fugue/protocol';
import type { MobileDirectCredential, MobileDirectModelSpec } from '../mobile-types';
import type { MobileFetchLike, MobileFetchResponseLike } from '../relay/types';
import { DEFAULT_VENDOR_BASE_URLS, inferDirectModelSpec } from './catalog';
import { readUniversalSseEvents } from './sse-parser';
import type { DirectStreamDeltaEvent, DirectStreamRequest, DirectTurnMessage } from './types';

const ANTHROPIC_THINKING_BUDGETS: Readonly<Record<ExplicitReasoningEffort, number>> = {
  none: 0,
  minimal: 1_024,
  low: 2_048,
  medium: 8_192,
  high: 16_384,
  xhigh: 24_576,
  max: 32_768
};

export function stripTrailingSlash(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

export function buildUserPromptWithFiles(msg: DirectTurnMessage): string {
  const hasPeerContext = Boolean(msg.peerContextDirective?.trim());
  const hasFiles = Boolean(msg.fileAttachments && msg.fileAttachments.length > 0);
  if (!hasPeerContext && !hasFiles) {
    return msg.text;
  }
  const sections: string[] = [];
  if (hasPeerContext) {
    sections.push(msg.peerContextDirective!.trim());
  }
  if (hasFiles) {
    for (const att of msg.fileAttachments!) {
      sections.push(`<attached_file name="${att.fileName}">\n${att.textContent}\n</attached_file>`);
    }
  }
  if (msg.text) {
    sections.push(msg.text);
  }
  return sections.join('\n\n').trim();
}

export async function fetchDirectVendorModels(
  fetchImpl: MobileFetchLike,
  credential: MobileDirectCredential
): Promise<MobileDirectModelSpec[]> {
  const apiKey = credential.apiKey.trim();
  if (!apiKey) {
    throw new Error(`Missing API key for ${credential.slotId}`);
  }

  if (credential.provider === 'anthropic' || credential.slotId === 'anthropic') {
    const base = stripTrailingSlash(credential.baseUrl || DEFAULT_VENDOR_BASE_URLS.anthropic);
    const endpoint = base.endsWith('/v1') ? `${base}/models` : `${base}/v1/models`;
    const res = await fetchImpl(endpoint, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      }
    });

    if (res.status === 404) {
      return [
        inferDirectModelSpec({
          modelId: 'claude-sonnet-4-5',
          slotId: 'anthropic',
          displayName: 'Claude Sonnet 4.5',
          baseUrl: credential.baseUrl
        }),
        inferDirectModelSpec({
          modelId: 'claude-opus-4-1',
          slotId: 'anthropic',
          displayName: 'Claude Opus 4.1',
          baseUrl: credential.baseUrl
        }),
        inferDirectModelSpec({
          modelId: 'claude-3-7-sonnet-latest',
          slotId: 'anthropic',
          displayName: 'Claude 3.7 Sonnet',
          baseUrl: credential.baseUrl
        })
      ];
    }

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Anthropic models HTTP ${res.status}: ${errText.slice(0, 200)}`);
    }

    const raw = (await res.json()) as { data?: Array<{ id?: string; display_name?: string }> };
    return (raw.data ?? [])
      .filter(
        (entry): entry is { id: string; display_name?: string } =>
          typeof entry?.id === 'string' && entry.id.trim().length > 0
      )
      .map((entry) =>
        inferDirectModelSpec({
          modelId: entry.id,
          slotId: credential.slotId,
          displayName: entry.display_name,
          baseUrl: credential.baseUrl
        })
      );
  }

  if (credential.provider === 'gemini' || credential.slotId === 'gemini') {
    const base = stripTrailingSlash(credential.baseUrl || DEFAULT_VENDOR_BASE_URLS.gemini);
    const endpoint = base.endsWith('/models') ? base : `${base}/models`;
    const res = await fetchImpl(endpoint, {
      method: 'GET',
      headers: { Accept: 'application/json', 'x-goog-api-key': apiKey }
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Gemini models HTTP ${res.status}: ${errText.slice(0, 200)}`);
    }

    const raw = (await res.json()) as {
      models?: Array<{ name?: string; displayName?: string; supportedGenerationMethods?: string[] }>;
    };
    const out: MobileDirectModelSpec[] = [];
    for (const item of raw.models ?? []) {
      if (!item?.name) continue;
      if (
        Array.isArray(item.supportedGenerationMethods) &&
        !item.supportedGenerationMethods.includes('generateContent')
      ) {
        continue;
      }
      const modelId = item.name.replace(/^models\//, '').trim();
      if (!modelId) continue;
      out.push(
        inferDirectModelSpec({
          modelId,
          slotId: credential.slotId,
          displayName: item.displayName,
          baseUrl: credential.baseUrl
        })
      );
    }
    return out;
  }

  const base = stripTrailingSlash(
    credential.baseUrl || DEFAULT_VENDOR_BASE_URLS[credential.slotId] || DEFAULT_VENDOR_BASE_URLS.openai
  );
  const endpoint = base.endsWith('/models') ? base : `${base}/models`;
  const res = await fetchImpl(endpoint, {
    method: 'GET',
    headers: { Accept: 'application/json', Authorization: `Bearer ${apiKey}` }
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Provider models HTTP ${res.status}: ${errText.slice(0, 200)}`);
  }

  const raw = (await res.json()) as
    | { data?: Array<{ id?: string; name?: string }> }
    | Array<{ id?: string; name?: string }>;
  const entries = Array.isArray(raw) ? raw : (raw?.data ?? []);
  const out: MobileDirectModelSpec[] = [];
  for (const item of entries) {
    if (!item?.id || !item.id.trim()) continue;
    out.push(
      inferDirectModelSpec({
        modelId: item.id,
        slotId: credential.slotId,
        displayName: item.name,
        baseUrl: credential.baseUrl
      })
    );
  }
  return out;
}

export async function* streamAnthropicMessages(
  fetchImpl: MobileFetchLike,
  req: DirectStreamRequest,
  apiKey: string
): AsyncGenerator<DirectStreamDeltaEvent, void, undefined> {
  const rawBase = req.credential.baseUrl || req.model.baseUrl || DEFAULT_VENDOR_BASE_URLS.anthropic;
  const base = stripTrailingSlash(rawBase);
  const endpoint = base.endsWith('/v1/messages')
    ? base
    : base.endsWith('/v1')
      ? `${base}/messages`
      : `${base}/v1/messages`;

  const messages: Array<Record<string, unknown>> = [];
  for (const msg of req.messages) {
    if (msg.role === 'system') continue;
    if (msg.role === 'user' && msg.attachments && msg.attachments.length > 0) {
      const contentBlocks: Array<Record<string, unknown>> = [];
      for (const img of msg.attachments) {
        contentBlocks.push({
          type: 'image',
          source: { type: 'base64', media_type: img.mimeType, data: img.dataBase64 }
        });
      }
      const textWithFiles = buildUserPromptWithFiles(msg);
      if (textWithFiles) contentBlocks.push({ type: 'text', text: textWithFiles });
      messages.push({ role: 'user', content: contentBlocks });
    } else {
      messages.push({
        role: msg.role,
        content: msg.role === 'user' ? buildUserPromptWithFiles(msg) : msg.text
      });
    }
  }

  const body: Record<string, unknown> = {
    model: req.model.modelId,
    max_tokens: 8_192,
    messages,
    stream: true
  };
  if (req.systemInstruction?.trim()) {
    body.system = req.systemInstruction.trim();
  }
  if (
    req.model.supportsThinking &&
    req.reasoningEffort &&
    req.reasoningEffort !== 'default' &&
    req.reasoningEffort !== 'none'
  ) {
    const budget = ANTHROPIC_THINKING_BUDGETS[req.reasoningEffort] ?? 4_096;
    if (budget > 0) {
      body.max_tokens = Math.max(8_192, budget + 4_096);
      body.thinking = { type: 'enabled', budget_tokens: budget };
    }
  }

  const res: MobileFetchResponseLike = await fetchImpl(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify(body),
    signal: req.signal
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Anthropic HTTP ${res.status}: ${errText.slice(0, 240)}`);
  }

  let inputTokens = 0;
  let outputTokens = 0;
  let stopReason = 'end_turn';

  for await (const frame of readUniversalSseEvents(res, req.signal)) {
    let payload: {
      type?: string;
      message?: { usage?: { input_tokens?: number; output_tokens?: number } };
      delta?: { type?: string; text?: string; thinking?: string; stop_reason?: string };
      usage?: { output_tokens?: number };
      error?: { message?: string };
    };
    try {
      payload = JSON.parse(frame.data);
    } catch {
      continue;
    }

    if (payload.type === 'error' || payload.error?.message) {
      throw new Error(payload.error?.message ?? 'Anthropic stream error');
    }
    if (payload.type === 'message_start' && payload.message?.usage) {
      inputTokens = payload.message.usage.input_tokens ?? inputTokens;
      outputTokens = payload.message.usage.output_tokens ?? outputTokens;
    } else if (payload.type === 'content_block_delta' && payload.delta) {
      if (payload.delta.type === 'thinking_delta' && payload.delta.thinking) {
        yield { type: 'delta', channel: 'thinking', delta: payload.delta.thinking };
      } else if (payload.delta.type === 'text_delta' && payload.delta.text) {
        yield { type: 'delta', channel: 'text', delta: payload.delta.text };
      }
    } else if (payload.type === 'message_delta') {
      if (payload.delta?.stop_reason) stopReason = payload.delta.stop_reason;
      if (payload.usage?.output_tokens !== undefined) outputTokens = payload.usage.output_tokens;
    }
  }

  if (inputTokens > 0 || outputTokens > 0) {
    yield {
      type: 'usage',
      usage: { inputTokens, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens }
    };
  }
  yield { type: 'done', stopReason };
}
