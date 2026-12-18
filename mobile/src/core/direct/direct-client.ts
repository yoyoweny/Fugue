import type { MobileDirectCredential, MobileDirectModelSpec } from '../mobile-types';
import type { MobileFetchLike, MobileFetchResponseLike } from '../relay/types';
import { DEFAULT_VENDOR_BASE_URLS } from './catalog';
import { readUniversalSseEvents } from './sse-parser';
import type { DirectStreamDeltaEvent, DirectStreamRequest } from './types';
import {
  buildUserPromptWithFiles,
  fetchDirectVendorModels,
  streamAnthropicMessages,
  stripTrailingSlash
} from './vendor-dialects';

export class DirectProviderClient {
  private readonly fetchImpl: MobileFetchLike;

  constructor(options?: { fetchImpl?: MobileFetchLike }) {
    this.fetchImpl =
      options?.fetchImpl ??
      ((url, init) => fetch(url, init) as Promise<MobileFetchResponseLike>);
  }

  async fetchModels(credential: MobileDirectCredential): Promise<MobileDirectModelSpec[]> {
    return fetchDirectVendorModels(this.fetchImpl, credential);
  }

  async testConnectivity(
    credential: MobileDirectCredential,
    nowFn: () => number = Date.now
  ): Promise<{ ok: boolean; latencyMs: number; modelCount: number }> {
    const t0 = nowFn();
    const models = await this.fetchModels(credential);
    const latencyMs = Math.max(0, nowFn() - t0);
    return {
      ok: true,
      latencyMs,
      modelCount: models.length
    };
  }

  async *streamChat(
    req: DirectStreamRequest
  ): AsyncGenerator<DirectStreamDeltaEvent, void, undefined> {
    const apiKey = req.credential.apiKey.trim();
    if (!apiKey) {
      throw new Error(`Missing API key for ${req.model.displayName}`);
    }

    if (req.model.provider === 'anthropic') {
      yield* streamAnthropicMessages(this.fetchImpl, req, apiKey);
      return;
    }
    if (req.model.provider === 'gemini') {
      yield* this.streamGemini(req, apiKey);
      return;
    }
    yield* this.streamOpenAICompat(req, apiKey);
  }

  private async *streamOpenAICompat(
    req: DirectStreamRequest,
    apiKey: string
  ): AsyncGenerator<DirectStreamDeltaEvent, void, undefined> {
    const rawBase =
      req.credential.baseUrl ||
      req.model.baseUrl ||
      DEFAULT_VENDOR_BASE_URLS[req.model.slotId] ||
      DEFAULT_VENDOR_BASE_URLS.openai;
    const base = stripTrailingSlash(rawBase);
    const endpoint = base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;

    const wireMessages: Array<Record<string, unknown>> = [];
    if (req.systemInstruction?.trim()) {
      wireMessages.push({ role: 'system', content: req.systemInstruction.trim() });
    }

    for (const msg of req.messages) {
      if (msg.role === 'system') {
        wireMessages.push({ role: 'system', content: msg.text });
        continue;
      }
      if (msg.role === 'user' && msg.attachments && msg.attachments.length > 0) {
        const parts: Array<Record<string, unknown>> = [];
        const textWithFiles = buildUserPromptWithFiles(msg);
        if (textWithFiles) parts.push({ type: 'text', text: textWithFiles });
        for (const img of msg.attachments) {
          parts.push({
            type: 'image_url',
            image_url: { url: `data:${img.mimeType};base64,${img.dataBase64}` }
          });
        }
        wireMessages.push({ role: 'user', content: parts });
        continue;
      }
      wireMessages.push({
        role: msg.role,
        content: msg.role === 'user' ? buildUserPromptWithFiles(msg) : msg.text
      });
    }

    const body: Record<string, unknown> = {
      model: req.model.modelId,
      messages: wireMessages,
      stream: true
    };

    if (
      req.model.supportsThinking &&
      req.reasoningEffort &&
      req.reasoningEffort !== 'default' &&
      req.reasoningEffort !== 'none' &&
      req.model.dialect !== 'deepseek-reasoning'
    ) {
      const normalizedEffort =
        req.reasoningEffort === 'minimal'
          ? 'low'
          : req.reasoningEffort === 'xhigh' || req.reasoningEffort === 'max'
            ? 'high'
            : req.reasoningEffort;
      body.reasoning_effort = normalizedEffort;
    }

    const res = await this.fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(body),
      signal: req.signal
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Provider HTTP ${res.status}: ${errText.slice(0, 240)}`);
    }

    let stopReason = 'stop';
    for await (const frame of readUniversalSseEvents(res, req.signal)) {
      if (frame.data === '[DONE]') break;
      let chunk: {
        choices?: Array<{
          delta?: {
            content?: string | null;
            reasoning_content?: string | null;
            reasoning?: string | null;
          };
          finish_reason?: string | null;
        }>;
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          prompt_cache_hit_tokens?: number;
          prompt_tokens_details?: { cached_tokens?: number };
          completion_tokens_details?: { reasoning_tokens?: number };
        };
        error?: { message?: string };
      };
      try {
        chunk = JSON.parse(frame.data);
      } catch {
        continue;
      }
      if (chunk.error?.message) throw new Error(chunk.error.message);
      const choice = chunk.choices?.[0];
      if (choice?.delta) {
        const thinkingDelta = choice.delta.reasoning_content ?? choice.delta.reasoning;
        if (thinkingDelta) yield { type: 'delta', channel: 'thinking', delta: thinkingDelta };
        if (choice.delta.content) yield { type: 'delta', channel: 'text', delta: choice.delta.content };
      }
      if (choice?.finish_reason) stopReason = choice.finish_reason;
      if (chunk.usage) {
        yield {
          type: 'usage',
          usage: {
            inputTokens: chunk.usage.prompt_tokens ?? 0,
            cacheReadTokens:
              chunk.usage.prompt_cache_hit_tokens ??
              chunk.usage.prompt_tokens_details?.cached_tokens ??
              0,
            cacheWriteTokens: 0,
            outputTokens: chunk.usage.completion_tokens ?? 0,
            reasoningTokens: chunk.usage.completion_tokens_details?.reasoning_tokens
          }
        };
      }
    }

    yield { type: 'done', stopReason };
  }

  private async *streamGemini(
    req: DirectStreamRequest,
    apiKey: string
  ): AsyncGenerator<DirectStreamDeltaEvent, void, undefined> {
    const rawBase = req.credential.baseUrl || req.model.baseUrl || DEFAULT_VENDOR_BASE_URLS.gemini;
    const base = stripTrailingSlash(rawBase);
    const cleanModelId = req.model.modelId.replace(/^models\//, '');
    const endpoint = `${base}/models/${cleanModelId}:streamGenerateContent?alt=sse`;

    const contents: Array<Record<string, unknown>> = [];
    for (const msg of req.messages) {
      if (msg.role === 'system') continue;
      const parts: Array<Record<string, unknown>> = [];
      if (msg.role === 'user' && msg.attachments) {
        for (const img of msg.attachments) {
          parts.push({ inlineData: { mimeType: img.mimeType, data: img.dataBase64 } });
        }
      }
      const textContent = msg.role === 'user' ? buildUserPromptWithFiles(msg) : msg.text;
      if (textContent) parts.push({ text: textContent });
      contents.push({ role: msg.role === 'assistant' ? 'model' : 'user', parts });
    }

    const body: Record<string, unknown> = { contents };
    if (req.systemInstruction?.trim()) {
      body.systemInstruction = { parts: [{ text: req.systemInstruction.trim() }] };
    }
    if (req.model.supportsThinking) {
      body.generationConfig = { thinkingConfig: { includeThoughts: true } };
    }

    const res = await this.fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify(body),
      signal: req.signal
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Gemini HTTP ${res.status}: ${errText.slice(0, 240)}`);
    }

    let stopReason = 'STOP';
    for await (const frame of readUniversalSseEvents(res, req.signal)) {
      let payload: {
        candidates?: Array<{
          content?: { parts?: Array<{ text?: string; thought?: boolean }> };
          finishReason?: string;
        }>;
        usageMetadata?: {
          promptTokenCount?: number;
          candidatesTokenCount?: number;
          thoughtsTokenCount?: number;
          cachedContentTokenCount?: number;
        };
        error?: { message?: string };
      };
      try {
        payload = JSON.parse(frame.data);
      } catch {
        continue;
      }
      if (payload.error?.message) throw new Error(payload.error.message);
      const cand = payload.candidates?.[0];
      for (const part of cand?.content?.parts ?? []) {
        if (!part.text) continue;
        yield {
          type: 'delta',
          channel: part.thought ? 'thinking' : 'text',
          delta: part.text
        };
      }
      if (cand?.finishReason) stopReason = cand.finishReason;
      if (payload.usageMetadata) {
        yield {
          type: 'usage',
          usage: {
            inputTokens: payload.usageMetadata.promptTokenCount ?? 0,
            cacheReadTokens: payload.usageMetadata.cachedContentTokenCount ?? 0,
            cacheWriteTokens: 0,
            outputTokens: payload.usageMetadata.candidatesTokenCount ?? 0,
            reasoningTokens: payload.usageMetadata.thoughtsTokenCount
          }
        };
      }
    }

    yield { type: 'done', stopReason };
  }
}
