import type {
  ChatFileAttachment,
  ChatImageAttachment,
  DirectVendorSlotId,
  ExplicitReasoningEffort,
  MobileDirectCredential,
  MobileDirectModelSpec,
  ProviderDialect,
  ProviderFamily,
  ReasoningEffortLevel,
  TokenUsage
} from './protocol-contracts';
import type { MobileFetchLike, MobileFetchResponseLike } from './relay-client';

export const DEFAULT_VENDOR_BASE_URLS: Readonly<Record<DirectVendorSlotId, string>> = {
  deepseek: 'https://api.deepseek.com/v1',
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
  custom: 'https://api.openai.com/v1'
};

export const BUILTIN_DIRECT_MODELS: readonly MobileDirectModelSpec[] = [
  {
    modelId: 'deepseek-reasoner',
    displayName: 'DeepSeek R1',
    slotId: 'deepseek',
    provider: 'openai-compat',
    dialect: 'deepseek-reasoning',
    baseUrl: DEFAULT_VENDOR_BASE_URLS.deepseek,
    supportsThinking: true,
    supportsVision: false,
    enabled: true
  },
  {
    modelId: 'deepseek-chat',
    displayName: 'DeepSeek V3',
    slotId: 'deepseek',
    provider: 'openai-compat',
    dialect: 'openai-standard',
    baseUrl: DEFAULT_VENDOR_BASE_URLS.deepseek,
    supportsThinking: false,
    supportsVision: false,
    enabled: true
  },
  {
    modelId: 'claude-sonnet-4-5',
    displayName: 'Claude Sonnet 4.5',
    slotId: 'anthropic',
    provider: 'anthropic',
    dialect: 'anthropic-messages',
    baseUrl: DEFAULT_VENDOR_BASE_URLS.anthropic,
    supportsThinking: true,
    supportsVision: true,
    enabled: true
  },
  {
    modelId: 'gpt-4.1',
    displayName: 'GPT-4.1',
    slotId: 'openai',
    provider: 'openai-compat',
    dialect: 'openai-standard',
    baseUrl: DEFAULT_VENDOR_BASE_URLS.openai,
    supportsThinking: false,
    supportsVision: true,
    enabled: true
  },
  {
    modelId: 'o4-mini',
    displayName: 'o4-mini',
    slotId: 'openai',
    provider: 'openai-compat',
    dialect: 'openai-standard',
    baseUrl: DEFAULT_VENDOR_BASE_URLS.openai,
    supportsThinking: true,
    supportsVision: true,
    enabled: true
  },
  {
    modelId: 'gemini-2.5-pro',
    displayName: 'Gemini 2.5 Pro',
    slotId: 'gemini',
    provider: 'gemini',
    dialect: 'gemini-native',
    baseUrl: DEFAULT_VENDOR_BASE_URLS.gemini,
    supportsThinking: true,
    supportsVision: true,
    enabled: true
  },
  {
    modelId: 'gemini-2.5-flash',
    displayName: 'Gemini 2.5 Flash',
    slotId: 'gemini',
    provider: 'gemini',
    dialect: 'gemini-native',
    baseUrl: DEFAULT_VENDOR_BASE_URLS.gemini,
    supportsThinking: true,
    supportsVision: true,
    enabled: true
  }
];

export interface DirectTurnMessage {
  role: 'system' | 'user' | 'assistant';
  text: string;
  thinking?: string;
  attachments?: readonly ChatImageAttachment[];
  fileAttachments?: readonly ChatFileAttachment[];
}

export type DirectStreamDeltaEvent =
  | { type: 'delta'; channel: 'text' | 'thinking'; delta: string }
  | { type: 'usage'; usage: TokenUsage }
  | { type: 'done'; stopReason: string };

export interface DirectStreamRequest {
  model: MobileDirectModelSpec;
  credential: MobileDirectCredential;
  messages: readonly DirectTurnMessage[];
  systemInstruction?: string;
  reasoningEffort?: ReasoningEffortLevel;
  signal?: AbortSignal;
}

const ANTHROPIC_THINKING_BUDGETS: Readonly<Record<ExplicitReasoningEffort, number>> = {
  none: 0,
  minimal: 1_024,
  low: 2_048,
  medium: 8_192,
  high: 16_384,
  xhigh: 24_576,
  max: 32_768
};

function stripTrailingSlash(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

function buildUserPromptWithFiles(msg: DirectTurnMessage): string {
  if (!msg.fileAttachments || msg.fileAttachments.length === 0) {
    return msg.text;
  }
  const fileSections = msg.fileAttachments.map(
    (att) => `<attached_file name="${att.fileName}">\n${att.textContent}\n</attached_file>`
  );
  return `${fileSections.join('\n\n')}\n\n${msg.text}`.trim();
}

interface ParsedSseEvent {
  event?: string;
  data: string;
}

/**
 * Universal SSE frame iterator supporting both Web `ReadableStream` (`response.body.getReader()`)
 * and full-body fallback for React Native bridge implementations where `response.body` is null.
 */
export async function* readUniversalSseEvents(
  response: MobileFetchResponseLike,
  signal?: AbortSignal
): AsyncGenerator<ParsedSseEvent, void, undefined> {
  let buffer = '';
  let eventName: string | undefined;
  let dataLines: string[] = [];

  const flushFrame = (): ParsedSseEvent | null => {
    if (dataLines.length === 0) {
      eventName = undefined;
      return null;
    }
    const frame: ParsedSseEvent = {
      ...(eventName ? { event: eventName } : {}),
      data: dataLines.join('\n')
    };
    eventName = undefined;
    dataLines = [];
    return frame;
  };

  const consumeLines = (chunkText: string, finalFlush: boolean): ParsedSseEvent[] => {
    buffer += chunkText;
    const emitted: ParsedSseEvent[] = [];
    let newlineIndex: number;
    while ((newlineIndex = buffer.indexOf('\n')) !== -1) {
      const rawLine = buffer.slice(0, newlineIndex);
      buffer = buffer.slice(newlineIndex + 1);
      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;

      if (line === '') {
        const frame = flushFrame();
        if (frame) {
          emitted.push(frame);
        }
        continue;
      }
      if (line.startsWith(':')) {
        continue;
      }
      if (line.startsWith('event:')) {
        eventName = line.slice('event:'.length).trim();
      } else if (line.startsWith('data:')) {
        const val = line.slice('data:'.length);
        dataLines.push(val.startsWith(' ') ? val.slice(1) : val);
      }
    }

    if (finalFlush) {
      if (buffer.length > 0) {
        const line = buffer.endsWith('\r') ? buffer.slice(0, -1) : buffer;
        buffer = '';
        if (line.startsWith('data:')) {
          const val = line.slice('data:'.length);
          dataLines.push(val.startsWith(' ') ? val.slice(1) : val);
        }
      }
      const tail = flushFrame();
      if (tail) {
        emitted.push(tail);
      }
    }
    return emitted;
  };

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    try {
      while (true) {
        if (signal?.aborted) {
          throw new Error('Aborted');
        }
        const { done, value } = await reader.read();
        if (done) {
          const tailEvents = consumeLines(decoder.decode(), true);
          for (const ev of tailEvents) {
            yield ev;
          }
          break;
        }
        const events = consumeLines(decoder.decode(value, { stream: true }), false);
        for (const ev of events) {
          yield ev;
        }
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // Ignore reader release errors on cancelled streams.
      }
    }
    return;
  }

  const fullText = await response.text();
  if (signal?.aborted) {
    throw new Error('Aborted');
  }
  const events = consumeLines(fullText, true);
  for (const ev of events) {
    yield ev;
  }
}

export class DirectProviderClient {
  private readonly fetchImpl: MobileFetchLike;

  constructor(options?: { fetchImpl?: MobileFetchLike }) {
    this.fetchImpl =
      options?.fetchImpl ??
      ((url, init) => fetch(url, init) as Promise<MobileFetchResponseLike>);
  }

  async fetchModels(credential: MobileDirectCredential): Promise<MobileDirectModelSpec[]> {
    const apiKey = credential.apiKey.trim();
    if (!apiKey) {
      throw new Error(`Missing API key for ${credential.slotId}`);
    }

    if (credential.provider === 'anthropic' || credential.slotId === 'anthropic') {
      const base = stripTrailingSlash(
        credential.baseUrl || DEFAULT_VENDOR_BASE_URLS.anthropic
      );
      const endpoint = base.endsWith('/v1') ? `${base}/models` : `${base}/v1/models`;
      const res = await this.fetchImpl(endpoint, {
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

      const raw = (await res.json()) as {
        data?: Array<{ id?: string; display_name?: string }>;
      };
      const items = (raw.data ?? []).filter(
        (entry): entry is { id: string; display_name?: string } =>
          typeof entry?.id === 'string' && entry.id.trim().length > 0
      );
      return items.map((entry) =>
        inferDirectModelSpec({
          modelId: entry.id,
          slotId: credential.slotId,
          displayName: entry.display_name,
          baseUrl: credential.baseUrl
        })
      );
    }

    if (credential.provider === 'gemini' || credential.slotId === 'gemini') {
      const base = stripTrailingSlash(
        credential.baseUrl || DEFAULT_VENDOR_BASE_URLS.gemini
      );
      const endpoint = base.endsWith('/models') ? base : `${base}/models`;
      const res = await this.fetchImpl(endpoint, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'x-goog-api-key': apiKey
        }
      });

      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`Gemini models HTTP ${res.status}: ${errText.slice(0, 200)}`);
      }

      const raw = (await res.json()) as {
        models?: Array<{
          name?: string;
          displayName?: string;
          supportedGenerationMethods?: string[];
        }>;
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
      credential.baseUrl ||
        DEFAULT_VENDOR_BASE_URLS[credential.slotId] ||
        DEFAULT_VENDOR_BASE_URLS.openai
    );
    const endpoint = base.endsWith('/models') ? base : `${base}/models`;
    const res = await this.fetchImpl(endpoint, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${apiKey}`
      }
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
      yield* this.streamAnthropic(req, apiKey);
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
      wireMessages.push({
        role: 'system',
        content: req.systemInstruction.trim()
      });
    }

    for (const msg of req.messages) {
      if (msg.role === 'system') {
        wireMessages.push({ role: 'system', content: msg.text });
        continue;
      }
      if (msg.role === 'user' && msg.attachments && msg.attachments.length > 0) {
        const parts: Array<Record<string, unknown>> = [];
        const textWithFiles = buildUserPromptWithFiles(msg);
        if (textWithFiles) {
          parts.push({ type: 'text', text: textWithFiles });
        }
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
      if (frame.data === '[DONE]') {
        break;
      }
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
      if (chunk.error?.message) {
        throw new Error(chunk.error.message);
      }
      const choice = chunk.choices?.[0];
      if (choice?.delta) {
        const thinkingDelta = choice.delta.reasoning_content ?? choice.delta.reasoning;
        if (thinkingDelta) {
          yield { type: 'delta', channel: 'thinking', delta: thinkingDelta };
        }
        if (choice.delta.content) {
          yield { type: 'delta', channel: 'text', delta: choice.delta.content };
        }
      }
      if (choice?.finish_reason) {
        stopReason = choice.finish_reason;
      }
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

  private async *streamAnthropic(
    req: DirectStreamRequest,
    apiKey: string
  ): AsyncGenerator<DirectStreamDeltaEvent, void, undefined> {
    const rawBase =
      req.credential.baseUrl || req.model.baseUrl || DEFAULT_VENDOR_BASE_URLS.anthropic;
    const base = stripTrailingSlash(rawBase);
    const endpoint = base.endsWith('/v1/messages')
      ? base
      : base.endsWith('/v1')
        ? `${base}/messages`
        : `${base}/v1/messages`;

    const messages: Array<Record<string, unknown>> = [];
    for (const msg of req.messages) {
      if (msg.role === 'system') {
        continue;
      }
      if (msg.role === 'user' && msg.attachments && msg.attachments.length > 0) {
        const contentBlocks: Array<Record<string, unknown>> = [];
        for (const img of msg.attachments) {
          contentBlocks.push({
            type: 'image',
            source: {
              type: 'base64',
              media_type: img.mimeType,
              data: img.dataBase64
            }
          });
        }
        const textWithFiles = buildUserPromptWithFiles(msg);
        if (textWithFiles) {
          contentBlocks.push({ type: 'text', text: textWithFiles });
        }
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
        body.thinking = {
          type: 'enabled',
          budget_tokens: budget
        };
      }
    }

    const res = await this.fetchImpl(endpoint, {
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
        delta?: {
          type?: string;
          text?: string;
          thinking?: string;
          stop_reason?: string;
        };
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
        if (payload.delta?.stop_reason) {
          stopReason = payload.delta.stop_reason;
        }
        if (payload.usage?.output_tokens !== undefined) {
          outputTokens = payload.usage.output_tokens;
        }
      }
    }

    if (inputTokens > 0 || outputTokens > 0) {
      yield {
        type: 'usage',
        usage: {
          inputTokens,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          outputTokens
        }
      };
    }
    yield { type: 'done', stopReason };
  }

  private async *streamGemini(
    req: DirectStreamRequest,
    apiKey: string
  ): AsyncGenerator<DirectStreamDeltaEvent, void, undefined> {
    const rawBase =
      req.credential.baseUrl || req.model.baseUrl || DEFAULT_VENDOR_BASE_URLS.gemini;
    const base = stripTrailingSlash(rawBase);
    const cleanModelId = req.model.modelId.replace(/^models\//, '');
    const endpoint = `${base}/models/${cleanModelId}:streamGenerateContent?alt=sse`;

    const contents: Array<Record<string, unknown>> = [];
    for (const msg of req.messages) {
      if (msg.role === 'system') {
        continue;
      }
      const parts: Array<Record<string, unknown>> = [];
      if (msg.role === 'user' && msg.attachments) {
        for (const img of msg.attachments) {
          parts.push({
            inlineData: {
              mimeType: img.mimeType,
              data: img.dataBase64
            }
          });
        }
      }
      const textContent = msg.role === 'user' ? buildUserPromptWithFiles(msg) : msg.text;
      if (textContent) {
        parts.push({ text: textContent });
      }
      contents.push({
        role: msg.role === 'assistant' ? 'model' : 'user',
        parts
      });
    }

    const body: Record<string, unknown> = { contents };
    if (req.systemInstruction?.trim()) {
      body.systemInstruction = {
        parts: [{ text: req.systemInstruction.trim() }]
      };
    }
    if (req.model.supportsThinking) {
      body.generationConfig = {
        thinkingConfig: {
          includeThoughts: true
        }
      };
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
          content?: {
            parts?: Array<{ text?: string; thought?: boolean }>;
          };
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
      if (payload.error?.message) {
        throw new Error(payload.error.message);
      }
      const cand = payload.candidates?.[0];
      const parts = cand?.content?.parts ?? [];
      for (const part of parts) {
        if (!part.text) {
          continue;
        }
        yield {
          type: 'delta',
          channel: part.thought ? 'thinking' : 'text',
          delta: part.text
        };
      }
      if (cand?.finishReason) {
        stopReason = cand.finishReason;
      }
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

export function inferDirectModelSpec(params: {
  modelId: string;
  slotId: DirectVendorSlotId;
  displayName?: string;
  baseUrl?: string;
}): MobileDirectModelSpec {
  const provider: ProviderFamily =
    params.slotId === 'anthropic'
      ? 'anthropic'
      : params.slotId === 'gemini'
        ? 'gemini'
        : 'openai-compat';
  const lower = params.modelId.toLowerCase();
  const dialect: ProviderDialect =
    provider === 'anthropic'
      ? 'anthropic-messages'
      : provider === 'gemini'
        ? 'gemini-native'
        : lower.includes('reasoner') || lower.includes('r1')
          ? 'deepseek-reasoning'
          : 'openai-standard';
  const supportsThinking =
    dialect === 'deepseek-reasoning' ||
    lower.includes('o1') ||
    lower.includes('o3') ||
    lower.includes('o4') ||
    lower.includes('sonnet-4') ||
    lower.includes('opus-4') ||
    lower.includes('gemini-2.5') ||
    lower.includes('gemini-3');

  return {
    modelId: params.modelId.trim(),
    displayName: params.displayName?.trim() || params.modelId.trim(),
    slotId: params.slotId,
    provider,
    dialect,
    baseUrl: params.baseUrl?.trim() || DEFAULT_VENDOR_BASE_URLS[params.slotId],
    supportsThinking,
    supportsVision: provider !== 'openai-compat' || !lower.includes('deepseek'),
    enabled: true
  };
}
