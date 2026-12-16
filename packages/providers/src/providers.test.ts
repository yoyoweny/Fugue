import { describe, expect, it } from 'vitest';
import type {
  CanonicalMessage,
  InferenceRequest,
  ModelProfile,
  ProviderStreamChunk,
  SystemPromptSegment,
  ToolDefinition
} from '@fugue/protocol';
import {
  AnthropicAdapter,
  ApiKeyAuth,
  ContextOverflowError,
  createProviderAdapter,
  fetchProviderModels,
  GeminiAdapter,
  inferModelThinkingCapabilities,
  ModelRegistry,
  normalizeGeminiBaseUrl,
  normalizeOpenAICompatBaseUrl,
  OpenAICompatAdapter,
  PROVIDER_TOOL_INTERRUPTED_NOTICE,
  ProviderHttpError,
  readSseEvents,
  redactKeyFragments,
  repairUnpairedToolCallsForProvider,
  sanitizeToolSchemas,
  type FetchLike,
  type FetchRequestInit
} from './index.js';

function createSseResponse(chunks: readonly string[], status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    }
  });
  return new Response(stream, {
    status,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' }
  });
}

function createByteFragmentedSseResponse(fullPayload: string, byteChunkSize: number): Response {
  const bytes = new TextEncoder().encode(fullPayload);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let offset = 0; offset < bytes.length; offset += byteChunkSize) {
        controller.enqueue(bytes.subarray(offset, offset + byteChunkSize));
      }
      controller.close();
    }
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'text/event-stream; charset=utf-8' }
  });
}

async function collectChunks(
  stream: AsyncIterable<ProviderStreamChunk>
): Promise<ProviderStreamChunk[]> {
  const results: ProviderStreamChunk[] = [];
  for await (const chunk of stream) {
    results.push(chunk);
  }
  return results;
}

describe('@fugue/providers ModelRegistry & ApiKeyAuth', () => {
  it('preloads mainstream international and domestic models and validates sweet-spot limits', () => {
    const registry = new ModelRegistry();
    const ids = new Set(registry.list().map((profile) => profile.id));

    for (const requiredId of [
      'gpt-4.1',
      'gpt-4o',
      'deepseek-reasoner',
      'qwen3-coder-plus',
      'glm-4.5',
      'MiniMax-M1',
      'claude-sonnet-4-5',
      'gemini-2.5-pro'
    ]) {
      expect(ids.has(requiredId)).toBe(true);
    }

    for (const profile of registry.list()) {
      expect(profile.trustDomain).toBe('public_cloud');
    }

    const updated = registry.setEffectiveContextLimit('qwen3-coder-plus', 512_000);
    expect(updated.effectiveContextLimit).toBe(512_000);
    expect(registry.get('qwen3-coder-plus')?.effectiveContextLimit).toBe(512_000);

    // Rejects limit above physical maxContextWindow without corrupting stored profile
    expect(() => registry.setEffectiveContextLimit('qwen3-coder-plus', 1_500_000)).toThrow(
      RangeError
    );
    expect(registry.get('qwen3-coder-plus')?.effectiveContextLimit).toBe(512_000);

    // Rejects limit not exceeding outputReserve
    expect(() => registry.setEffectiveContextLimit('deepseek-reasoner', 16_384)).toThrow(
      RangeError
    );

    // Rejects unknown model id
    expect(() => registry.setEffectiveContextLimit('unknown-model', 64_000)).toThrow(Error);
  });

  it('registers custom profiles and validates sweet-spot invariants on register()', () => {
    const registry = new ModelRegistry([]);
    const customModel: ModelProfile = {
      id: 'local-coder-32b',
      displayName: 'Local Coder 32B',
      provider: 'openai-compat',
      dialect: 'qwen-compatible',
      baseUrl: 'http://127.0.0.1:8080/v1',
      maxContextWindow: 65_536,
      effectiveContextLimit: 48_000,
      maxOutputTokens: 8_192,
      capabilities: {
        tools: true,
        thinking: false,
        vision: false,
        promptCaching: false
      }
    };

    registry.register(customModel);
    expect(registry.get('local-coder-32b')?.effectiveContextLimit).toBe(48_000);

    expect(() =>
      registry.register({
        ...customModel,
        id: 'invalid-budget-model',
        effectiveContextLimit: 100_000
      })
    ).toThrow(RangeError);
  });

  it('resolves Authorization Bearer header by default and supports custom headers', async () => {
    const defaultAuth = new ApiKeyAuth('demo-bearer-credential-001');
    expect(defaultAuth.kind).toBe('api_key');
    await expect(defaultAuth.resolveHeaders()).resolves.toEqual({
      Authorization: 'Bearer demo-bearer-credential-001'
    });

    const customHeaderAuth = new ApiKeyAuth('demo-custom-key-002', {
      headerName: 'x-api-key',
      extraHeaders: { 'X-Client-Name': 'fugue' }
    });
    await expect(customHeaderAuth.resolveHeaders()).resolves.toEqual({
      'X-Client-Name': 'fugue',
      'x-api-key': 'demo-custom-key-002'
    });

    const customPrefixAuth = new ApiKeyAuth({
      apiKey: 'demo-token-003',
      headerName: 'X-Custom-Auth',
      prefix: 'Token'
    });
    await expect(customPrefixAuth.resolveHeaders()).resolves.toEqual({
      'X-Custom-Auth': 'Token demo-token-003'
    });

    expect(() => new ApiKeyAuth('   ')).toThrow(Error);
  });
});

describe('@fugue/providers sanitizeToolSchemas', () => {
  it('produces byte-identical JSON regardless of input key ordering and cleans incompatible dialect fields', () => {
    const toolOrderA: ToolDefinition = {
      name: 'read_file',
      description: 'Read a file slice',
      defaultPermission: 'auto_allow',
      readOnly: true,
      inputSchema: {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        $defs: {
          LineNumber: {
            type: 'integer',
            minimum: 1
          }
        },
        required: ['path', 'startLine'],
        additionalProperties: false,
        type: 'object',
        properties: {
          startLine: {
            $ref: '#/$defs/LineNumber',
            description: '1-based start line'
          },
          path: {
            anyOf: [{ type: 'string' }, { type: 'null' }],
            description: 'Relative file path',
            examples: ['src/index.ts']
          },
          mode: {
            const: 'utf8'
          }
        }
      }
    };

    const toolOrderB: ToolDefinition = {
      name: 'read_file',
      description: 'Read a file slice',
      defaultPermission: 'auto_allow',
      readOnly: true,
      inputSchema: {
        type: 'object',
        properties: {
          mode: {
            const: 'utf8'
          },
          path: {
            examples: ['src/index.ts'],
            description: 'Relative file path',
            anyOf: [{ type: 'string' }, { type: 'null' }]
          },
          startLine: {
            description: '1-based start line',
            $ref: '#/$defs/LineNumber'
          }
        },
        additionalProperties: false,
        required: ['startLine', 'path'],
        $defs: {
          LineNumber: {
            minimum: 1,
            type: 'integer'
          }
        },
        $schema: 'https://json-schema.org/draft/2020-12/schema'
      }
    };

    const sanitizedA = sanitizeToolSchemas([toolOrderA], 'qwen-compatible');
    const sanitizedB = sanitizeToolSchemas([toolOrderB], 'qwen-compatible');

    expect(JSON.stringify(sanitizedA)).toBe(JSON.stringify(sanitizedB));

    const schema = sanitizedA[0]?.inputSchema;
    expect(schema).toBeDefined();
    expect('$schema' in (schema ?? {})).toBe(false);
    expect('$defs' in (schema ?? {})).toBe(false);
    expect('additionalProperties' in (schema ?? {})).toBe(false);
    expect(schema?.required).toEqual(['path', 'startLine']);

    const props = schema?.properties as Record<string, Record<string, unknown>>;
    expect(Object.keys(props)).toEqual(['mode', 'path', 'startLine']);
    expect(props.path).toEqual({
      description: 'Relative file path',
      type: 'string'
    });
    expect(props.startLine).toEqual({
      description: '1-based start line',
      minimum: 1,
      type: 'integer'
    });
    expect(props.mode).toEqual({
      enum: ['utf8'],
      type: 'string'
    });
  });

  it('safely breaks recursive $ref cycles without overflowing the call stack', () => {
    const recursiveTool: ToolDefinition = {
      name: 'tree_query',
      description: 'Query nested node tree',
      defaultPermission: 'auto_allow',
      readOnly: true,
      inputSchema: {
        type: 'object',
        $defs: {
          Node: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              child: { $ref: '#/$defs/Node' }
            }
          }
        },
        properties: {
          root: { $ref: '#/$defs/Node' }
        }
      }
    };

    const [sanitized] = sanitizeToolSchemas([recursiveTool], 'gemini-native');
    expect(sanitized?.inputSchema).toBeDefined();
    expect(JSON.stringify(sanitized?.inputSchema)).not.toContain('$ref');
  });
});

describe('@fugue/providers OpenAICompatAdapter', () => {
  const registry = new ModelRegistry();

  it('emits redacted request_snapshot first, injects stream_options, and parses fragmented SSE with thinking, tool_calls, and cached usage', async () => {
    const capturedCalls: Array<{ url: string; init?: FetchRequestInit }> = [];
    const secretCredential = 'demo-live-credential-999';

    const ssePayload = [
      ': keep-alive comment\n\n',
      'data: {"choices":[{"index":0,"delta":{"reasoning_content":"先检查目标文件内容"},"finish_reason":null}]}\n\n',
      'data: {"choices":[{"index":0,"delta":{"reasoning_content":"，再定位导出符号。"},"finish_reason":null}]}\n\n',
      'data: {"choices":[{"index":0,"delta":{"content":"正在读取源码"},"finish_reason":null}]}\n\n',
      'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_01","type":"function","function":{"name":"read_file","arguments":"{\\"pa"}}]},"finish_reason":null}]}\n\n',
      'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"th\\":\\"src/index.ts\\"}"}}]},"finish_reason":null}]}\n\n',
      'data: {"choices":[{"index":0,"delta":{"tool_calls":[{"index":1,"id":"call_02","type":"function","function":{"name":"grep_code","arguments":"{\\"q\\":\\"ModelRegistry\\"}"}}]},"finish_reason":null}]}\n\n',
      'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n',
      'data: {"choices":[],"usage":{"prompt_tokens":1200,"completion_tokens":340,"prompt_tokens_details":{"cached_tokens":900},"completion_tokens_details":{"reasoning_tokens":180}}}\n\n',
      'data: [DONE]\n\n'
    ].join('');

    const fetchImpl: FetchLike = async (url, init) => {
      capturedCalls.push({ url, init });
      // Split into tiny 13-byte chunks to cut across UTF-8 CJK characters and JSON boundaries!
      return createByteFragmentedSseResponse(ssePayload, 13);
    };

    const adapter = new OpenAICompatAdapter({
      auth: new ApiKeyAuth(secretCredential),
      fetchImpl
    });

    const model = registry.get('deepseek-reasoner');
    expect(model).toBeDefined();

    const messages: CanonicalMessage[] = [
      {
        id: 'm1',
        role: 'user',
        turnIndex: 0,
        createdAt: 1_700_000_000_000,
        blocks: [{ type: 'text', text: 'Inspect src/index.ts' }]
      },
      {
        id: 'm2',
        role: 'assistant',
        turnIndex: 0,
        createdAt: 1_700_000_000_100,
        blocks: [
          { type: 'thinking', thinking: 'Active sub-turn thought' },
          {
            type: 'tool_call',
            callId: 'call_prev',
            toolName: 'list_files',
            args: { dir: 'src' }
          }
        ]
      },
      {
        id: 'm3',
        role: 'tool',
        turnIndex: 0,
        createdAt: 1_700_000_000_200,
        blocks: [
          {
            type: 'tool_result',
            callId: 'call_prev',
            toolName: 'list_files',
            content: 'index.ts',
            isError: false
          }
        ]
      }
    ];

    const request: InferenceRequest = {
      model: model!,
      systemPrompt: 'You are a careful software engineer.',
      messages,
      tools: [
        {
          name: 'read_file',
          description: 'Read a workspace file',
          defaultPermission: 'auto_allow',
          readOnly: true,
          inputSchema: {
            type: 'object',
            additionalProperties: false,
            properties: {
              path: { type: 'string' }
            },
            required: ['path']
          }
        }
      ],
      temperature: 0.2,
      maxOutputTokens: 4096
    };

    const chunks = await collectChunks(adapter.streamInference(request));

    // 1. Verify outbound HTTP request
    expect(capturedCalls).toHaveLength(1);
    const call = capturedCalls[0]!;
    expect(call.url).toBe('https://api.deepseek.com/v1/chat/completions');
    expect(call.init?.headers?.Authorization).toBe(`Bearer ${secretCredential}`);

    const sentBody = JSON.parse(call.init?.body ?? '{}') as Record<string, unknown>;
    expect(sentBody.stream).toBe(true);
    expect(sentBody.stream_options).toEqual({ include_usage: true });
    expect(sentBody.max_tokens).toBe(4096);
    const sentMessages = sentBody.messages as Array<Record<string, unknown>>;
    expect(sentMessages[2]?.reasoning_content).toBe('Active sub-turn thought');

    // 2. Verify first frame is redacted request_snapshot
    const firstChunk = chunks[0];
    expect(firstChunk?.type).toBe('request_snapshot');
    if (firstChunk?.type === 'request_snapshot') {
      expect(firstChunk.url).toBe('https://api.deepseek.com/v1/chat/completions');
      expect(firstChunk.headers.Authorization).toBe('Bearer [REDACTED]');
      expect(JSON.stringify(firstChunk)).not.toContain(secretCredential);
      expect(firstChunk.body.stream_options).toEqual({ include_usage: true });
    }

    // 3. Verify thinking and text chunks survived UTF-8 byte splitting cleanly
    const thinking = chunks
      .filter((c): c is Extract<ProviderStreamChunk, { type: 'thinking_delta' }> => c.type === 'thinking_delta')
      .map((c) => c.delta)
      .join('');
    expect(thinking).toBe('先检查目标文件内容，再定位导出符号。');

    const text = chunks
      .filter((c): c is Extract<ProviderStreamChunk, { type: 'text_delta' }> => c.type === 'text_delta')
      .map((c) => c.delta)
      .join('');
    expect(text).toBe('正在读取源码');

    // 4. Verify tool_call start/args/end assembly for both parallel tool calls
    const starts = chunks.filter(
      (c): c is Extract<ProviderStreamChunk, { type: 'tool_call_start' }> =>
        c.type === 'tool_call_start'
    );
    expect(starts).toEqual([
      { type: 'tool_call_start', index: 0, callId: 'call_01', toolName: 'read_file' },
      { type: 'tool_call_start', index: 1, callId: 'call_02', toolName: 'grep_code' }
    ]);

    const tool0Args = chunks
      .filter(
        (c): c is Extract<ProviderStreamChunk, { type: 'tool_call_args_delta' }> =>
          c.type === 'tool_call_args_delta' && c.index === 0
      )
      .map((c) => c.argsDelta)
      .join('');
    expect(JSON.parse(tool0Args)).toEqual({ path: 'src/index.ts' });

    const ends = chunks.filter(
      (c): c is Extract<ProviderStreamChunk, { type: 'tool_call_end' }> =>
        c.type === 'tool_call_end'
    );
    expect(ends).toEqual([
      { type: 'tool_call_end', index: 0 },
      { type: 'tool_call_end', index: 1 }
    ]);

    // 5. Verify trailing usage chunk (including cached_tokens) arrived BEFORE final done chunk
    const usageIndex = chunks.findIndex((c) => c.type === 'usage');
    const doneIndex = chunks.findIndex((c) => c.type === 'done');
    expect(usageIndex).toBeGreaterThan(0);
    expect(doneIndex).toBe(chunks.length - 1);
    expect(usageIndex).toBeLessThan(doneIndex);

    expect(chunks[usageIndex]).toEqual({
      type: 'usage',
      usage: {
        inputTokens: 1200,
        cacheReadTokens: 900,
        cacheWriteTokens: 0,
        outputTokens: 340,
        reasoningTokens: 180
      }
    });
    expect(chunks[doneIndex]).toEqual({
      type: 'done',
      stopReason: 'tool_calls'
    });
  });

  it('supports DeepSeek prompt_cache_hit_tokens usage fallback and standard stop finish_reason', async () => {
    const fetchImpl: FetchLike = async () =>
      createSseResponse([
        'data: {"choices":[{"index":0,"delta":{"content":"Done."},"finish_reason":"stop"}]}\n\n',
        'data: {"choices":[],"usage":{"prompt_tokens":500,"completion_tokens":20,"prompt_cache_hit_tokens":380}}\n\n',
        'data: [DONE]\n\n'
      ]);

    const adapter = new OpenAICompatAdapter({
      auth: new ApiKeyAuth('demo-key-cache-hit'),
      fetchImpl
    });

    const model = registry.get('deepseek-chat')!;
    const chunks = await collectChunks(
      adapter.streamInference({
        model,
        messages: [
          {
            id: 'u1',
            role: 'user',
            turnIndex: 0,
            createdAt: 1,
            blocks: [{ type: 'text', text: 'Hi' }]
          }
        ],
        tools: []
      })
    );

    const usageChunk = chunks.find((c) => c.type === 'usage');
    expect(usageChunk).toEqual({
      type: 'usage',
      usage: {
        inputTokens: 500,
        cacheReadTokens: 380,
        cacheWriteTokens: 0,
        outputTokens: 20
      }
    });
    expect(chunks[chunks.length - 1]).toEqual({
      type: 'done',
      stopReason: 'end_turn'
    });
  });

  it('throws ContextOverflowError on HTTP 413 and HTTP 400 context_length_exceeded responses', async () => {
    const model = registry.get('gpt-4o')!;
    const baseReq: InferenceRequest = {
      model,
      messages: [
        {
          id: 'u1',
          role: 'user',
          turnIndex: 0,
          createdAt: 1,
          blocks: [{ type: 'text', text: 'Very long context...' }]
        }
      ],
      tools: []
    };

    const adapter413 = new OpenAICompatAdapter({
      auth: new ApiKeyAuth('demo-key-413'),
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: { message: 'Request payload too large' } }), {
          status: 413,
          headers: { 'content-type': 'application/json' }
        })
    });

    await expect(collectChunks(adapter413.streamInference(baseReq))).rejects.toThrow(
      ContextOverflowError
    );

    const adapter400Overflow = new OpenAICompatAdapter({
      auth: new ApiKeyAuth('demo-key-400-overflow'),
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            error: {
              code: 'context_length_exceeded',
              message: "This model's maximum context length is 128000 tokens."
            }
          }),
          {
            status: 400,
            headers: { 'content-type': 'application/json' }
          }
        )
    });

    try {
      await collectChunks(adapter400Overflow.streamInference(baseReq));
      expect.unreachable('Expected ContextOverflowError');
    } catch (err) {
      expect(err).toBeInstanceOf(ContextOverflowError);
      if (err instanceof ContextOverflowError) {
        expect(err.statusCode).toBe(400);
        expect(err.providerBody).toContain('context_length_exceeded');
      }
    }

    // Non-overflow 400 error should NOT be misclassified as ContextOverflowError
    const adapter400Other = new OpenAICompatAdapter({
      auth: new ApiKeyAuth('demo-key-400-other'),
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            error: {
              code: 'invalid_model',
              message: 'Model parameter is malformed'
            }
          }),
          {
            status: 400,
            headers: { 'content-type': 'application/json' }
          }
        )
    });

    await expect(collectChunks(adapter400Other.streamInference(baseReq))).rejects.toThrow(
      ProviderHttpError
    );
  });

  it('deterministically concatenates systemSegments in order and prefers them over systemPrompt', async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const fetchImpl: FetchLike = async (_url, init) => {
      capturedBodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
      return createSseResponse([
        'data: {"choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\n',
        'data: [DONE]\n\n'
      ]);
    };

    const adapter = new OpenAICompatAdapter({
      auth: new ApiKeyAuth('demo-openai-segments-key'),
      fetchImpl
    });

    const segments: SystemPromptSegment[] = [
      { id: 'global_static', content: 'SEG1: Global Instructions', cacheable: true },
      { id: 'tier0_anchors', content: 'SEG2: Project Rules & Goal', cacheable: true },
      { id: 'tier2_state_card', content: 'SEG3: Compaction State Card', cacheable: true },
      { id: 'dynamic_tail', content: 'SEG4: Active Workspace Status', cacheable: false }
    ];

    const model = registry.get('gpt-4.1')!;
    await collectChunks(
      adapter.streamInference({
        model,
        systemPrompt: 'Legacy flat prompt that should be overridden',
        systemSegments: segments,
        messages: [
          {
            id: 'u1',
            role: 'user',
            turnIndex: 0,
            createdAt: 1,
            blocks: [{ type: 'text', text: 'Proceed' }]
          }
        ],
        tools: []
      })
    );

    const messages = capturedBodies[0]?.messages as Array<Record<string, unknown>>;
    expect(messages[0]).toEqual({
      role: 'system',
      content: [
        'SEG1: Global Instructions',
        'SEG2: Project Rules & Goal',
        'SEG3: Compaction State Card',
        'SEG4: Active Workspace Status'
      ].join('\n\n')
    });
  });
});

describe('@fugue/providers AnthropicAdapter', () => {
  const registry = new ModelRegistry();

  it('injects prompt-caching breakpoints, redacts x-api-key, round-trips thinking signatures, and parses fragmented SSE', async () => {
    const capturedCalls: Array<{ url: string; init?: FetchRequestInit }> = [];
    const secretKey = 'demo-anthropic-credential-001';

    const ssePayload = [
      'event: message_start\n',
      'data: {"type":"message_start","message":{"id":"msg_01","type":"message","role":"assistant","content":[],"model":"claude-sonnet-4-5","usage":{"input_tokens":120,"cache_creation_input_tokens":450,"cache_read_input_tokens":2800,"output_tokens":1}}}\n\n',
      'event: content_block_start\n',
      'data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":"","signature":""}}\n\n',
      'event: content_block_delta\n',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"先分析项目协议"}}\n\n',
      'event: content_block_delta\n',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"与缓存断点。"}}\n\n',
      'event: content_block_delta\n',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig_part_one_"}}\n\n',
      'event: content_block_delta\n',
      'data: {"type":"content_block_delta","index":0,"delta":{"type":"signature_delta","signature":"sig_part_two"}}\n\n',
      'event: content_block_stop\n',
      'data: {"type":"content_block_stop","index":0}\n\n',
      'event: content_block_start\n',
      'data: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}\n\n',
      'event: content_block_delta\n',
      'data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"正在调用工具读取文件。"}}\n\n',
      'event: content_block_stop\n',
      'data: {"type":"content_block_stop","index":1}\n\n',
      'event: content_block_start\n',
      'data: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"toolu_01","name":"read_file","input":{}}}\n\n',
      'event: content_block_delta\n',
      'data: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":"}}\n\n',
      'event: content_block_delta\n',
      'data: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"\\"src/anthropic-adapter.ts\\"}"}}\n\n',
      'event: content_block_stop\n',
      'data: {"type":"content_block_stop","index":2}\n\n',
      'event: message_delta\n',
      'data: {"type":"message_delta","delta":{"stop_reason":"tool_use","stop_sequence":null},"usage":{"output_tokens":195}}\n\n',
      'event: message_stop\n',
      'data: {"type":"message_stop"}\n\n'
    ].join('');

    const fetchImpl: FetchLike = async (url, init) => {
      capturedCalls.push({ url, init });
      return createByteFragmentedSseResponse(ssePayload, 11);
    };

    const adapter = new AnthropicAdapter({
      auth: new ApiKeyAuth(secretKey, { headerName: 'x-api-key' }),
      fetchImpl,
      thinkingBudgetTokens: 2048
    });

    const model = registry.get('claude-sonnet-4-5')!;
    const systemSegments: SystemPromptSegment[] = [
      { id: 'global_static', content: 'Core static prompt', cacheable: true },
      { id: 'tier0_anchors', content: 'Tier-0 rules & anchor', cacheable: true },
      { id: 'dynamic_tail', content: 'Ephemeral turn metadata', cacheable: false }
    ];

    const historyMessages: CanonicalMessage[] = [
      {
        id: 'u1',
        role: 'user',
        turnIndex: 0,
        createdAt: 1,
        blocks: [{ type: 'text', text: 'Inspect package layout' }]
      },
      {
        id: 'a1',
        role: 'assistant',
        turnIndex: 0,
        createdAt: 2,
        blocks: [
          {
            type: 'thinking',
            thinking: 'Need to list files first.',
            providerOpaqueMeta: { signature: 'sig_previous_turn_001' }
          },
          {
            type: 'tool_call',
            callId: 'toolu_prev',
            toolName: 'list_files',
            args: { b: 2, a: 1 }
          }
        ]
      },
      {
        id: 't1',
        role: 'tool',
        turnIndex: 0,
        createdAt: 3,
        blocks: [
          {
            type: 'tool_result',
            callId: 'toolu_prev',
            toolName: 'list_files',
            content: 'src/index.ts',
            isError: false
          }
        ]
      },
      {
        id: 'u2',
        role: 'user',
        turnIndex: 1,
        createdAt: 4,
        blocks: [{ type: 'text', text: 'Now read anthropic-adapter.ts' }]
      }
    ];

    const tools: ToolDefinition[] = [
      {
        name: 'list_files',
        description: 'List directory entries',
        defaultPermission: 'auto_allow',
        readOnly: true,
        inputSchema: {
          type: 'object',
          properties: { dir: { type: 'string' } }
        }
      },
      {
        name: 'read_file',
        description: 'Read a file',
        defaultPermission: 'auto_allow',
        readOnly: true,
        inputSchema: {
          $schema: 'https://json-schema.org/draft/2020-12/schema',
          type: 'object',
          properties: { path: { type: 'string' } },
          required: ['path']
        }
      }
    ];

    const chunks = await collectChunks(
      adapter.streamInference({
        model,
        systemSegments,
        messages: historyMessages,
        tools,
        maxOutputTokens: 4096
      })
    );

    // 1. Verify outbound HTTP request URL, headers, prompt caching, and signature round-trip
    expect(capturedCalls).toHaveLength(1);
    const call = capturedCalls[0]!;
    expect(call.url).toBe('https://api.anthropic.com/v1/messages');
    expect(call.init?.headers?.['anthropic-version']).toBe('2023-06-01');
    expect(call.init?.headers?.['x-api-key']).toBe(secretKey);

    const sentBody = JSON.parse(call.init?.body ?? '{}') as Record<string, unknown>;
    expect(sentBody.stream).toBe(true);
    expect(sentBody.max_tokens).toBe(4096);
    expect(sentBody.thinking).toEqual({ type: 'enabled', budget_tokens: 2048 });

    // System segments cache_control breakpoints
    expect(sentBody.system).toEqual([
      { type: 'text', text: 'Core static prompt', cache_control: { type: 'ephemeral' } },
      { type: 'text', text: 'Tier-0 rules & anchor', cache_control: { type: 'ephemeral' } },
      { type: 'text', text: 'Ephemeral turn metadata' }
    ]);

    // Only the LAST sanitized tool carries cache_control: { type: 'ephemeral' }
    const sentTools = sentBody.tools as Array<Record<string, unknown>>;
    expect(sentTools).toHaveLength(2);
    expect(sentTools[0]?.cache_control).toBeUndefined();
    expect(sentTools[1]?.cache_control).toEqual({ type: 'ephemeral' });
    expect('$schema' in ((sentTools[1]?.input_schema as Record<string, unknown>) ?? {})).toBe(false);

    // Assistant thinking block + signature restored verbatim, and tool_result + user coalesced
    const sentMessages = sentBody.messages as Array<{
      role: string;
      content: Array<Record<string, unknown>>;
    }>;
    expect(sentMessages).toHaveLength(3);
    expect(sentMessages[1]?.role).toBe('assistant');
    expect(sentMessages[1]?.content[0]).toEqual({
      type: 'thinking',
      thinking: 'Need to list files first.',
      signature: 'sig_previous_turn_001'
    });
    expect(sentMessages[1]?.content[1]).toEqual({
      type: 'tool_use',
      id: 'toolu_prev',
      name: 'list_files',
      input: { a: 1, b: 2 }
    });
    expect(sentMessages[2]?.role).toBe('user');
    expect(sentMessages[2]?.content).toEqual([
      {
        type: 'tool_result',
        tool_use_id: 'toolu_prev',
        content: 'src/index.ts'
      },
      {
        type: 'text',
        text: 'Now read anthropic-adapter.ts'
      }
    ]);

    // 2. Verify first frame is redacted request_snapshot
    const snapshot = chunks[0];
    expect(snapshot?.type).toBe('request_snapshot');
    if (snapshot?.type === 'request_snapshot') {
      expect(snapshot.headers['x-api-key']).toBe('[REDACTED]');
      expect(JSON.stringify(snapshot)).not.toContain(secretKey);
    }

    // 3. Verify streamed thinking text + reassembled cryptographic signature
    const thinkingChunks = chunks.filter(
      (c): c is Extract<ProviderStreamChunk, { type: 'thinking_delta' }> =>
        c.type === 'thinking_delta'
    );
    expect(thinkingChunks.map((c) => c.delta).join('')).toBe('先分析项目协议与缓存断点。');
    expect(thinkingChunks.find((c) => c.providerOpaqueMeta?.signature)?.providerOpaqueMeta).toEqual(
      { signature: 'sig_part_one_sig_part_two' }
    );

    // 4. Verify text and tool_use streaming
    const text = chunks
      .filter((c): c is Extract<ProviderStreamChunk, { type: 'text_delta' }> => c.type === 'text_delta')
      .map((c) => c.delta)
      .join('');
    expect(text).toBe('正在调用工具读取文件。');

    expect(chunks.find((c) => c.type === 'tool_call_start')).toEqual({
      type: 'tool_call_start',
      index: 0,
      callId: 'toolu_01',
      toolName: 'read_file'
    });
    const toolArgs = chunks
      .filter(
        (c): c is Extract<ProviderStreamChunk, { type: 'tool_call_args_delta' }> =>
          c.type === 'tool_call_args_delta'
      )
      .map((c) => c.argsDelta)
      .join('');
    expect(JSON.parse(toolArgs)).toEqual({ path: 'src/anthropic-adapter.ts' });
    expect(chunks.find((c) => c.type === 'tool_call_end')).toEqual({
      type: 'tool_call_end',
      index: 0
    });

    // 5. Verify cache token usage and terminal done chunk
    expect(chunks.find((c) => c.type === 'usage')).toEqual({
      type: 'usage',
      usage: {
        inputTokens: 120,
        cacheReadTokens: 2800,
        cacheWriteTokens: 450,
        outputTokens: 195
      }
    });
    expect(chunks[chunks.length - 1]).toEqual({
      type: 'done',
      stopReason: 'tool_calls'
    });
  });

  it('throws ContextOverflowError on Anthropic HTTP 413 and HTTP 400 prompt-too-long responses', async () => {
    const model = registry.get('claude-sonnet-4-5')!;
    const req: InferenceRequest = {
      model,
      messages: [
        {
          id: 'u1',
          role: 'user',
          turnIndex: 0,
          createdAt: 1,
          blocks: [{ type: 'text', text: 'Oversized prompt' }]
        }
      ],
      tools: []
    };

    const adapter413 = new AnthropicAdapter({
      auth: new ApiKeyAuth('demo-ant-413', { headerName: 'x-api-key' }),
      fetchImpl: async () =>
        new Response(
          JSON.stringify({ type: 'error', error: { type: 'request_too_large', message: 'Request exceeds limit' } }),
          { status: 413, headers: { 'content-type': 'application/json' } }
        )
    });
    await expect(collectChunks(adapter413.streamInference(req))).rejects.toThrow(
      ContextOverflowError
    );

    const adapter400Overflow = new AnthropicAdapter({
      auth: new ApiKeyAuth('demo-ant-400', { headerName: 'x-api-key' }),
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            type: 'error',
            error: {
              type: 'invalid_request_error',
              message: 'prompt is too long: 215432 tokens > 200000 maximum'
            }
          }),
          { status: 400, headers: { 'content-type': 'application/json' } }
        )
    });
    await expect(collectChunks(adapter400Overflow.streamInference(req))).rejects.toThrow(
      ContextOverflowError
    );

    const adapter400Other = new AnthropicAdapter({
      auth: new ApiKeyAuth('demo-ant-other', { headerName: 'x-api-key' }),
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            type: 'error',
            error: {
              type: 'invalid_request_error',
              message: 'messages: roles must alternate between user and assistant'
            }
          }),
          { status: 400, headers: { 'content-type': 'application/json' } }
        )
    });
    await expect(collectChunks(adapter400Other.streamInference(req))).rejects.toThrow(
      ProviderHttpError
    );
  });
});

describe('@fugue/providers createProviderAdapter', () => {
  const registry = new ModelRegistry();

  it('routes openai-compat, anthropic, and gemini models to their matching adapters with forwarded options', async () => {
    const capturedUrls: string[] = [];
    const capturedHeaders: Array<Record<string, string> | undefined> = [];

    const openaiModel = registry.get('deepseek-reasoner')!;
    const openaiAdapter = createProviderAdapter(openaiModel, {
      auth: new ApiKeyAuth('demo-factory-openai-key'),
      baseUrl: 'https://proxy.example.test/openai/v1',
      fetchImpl: async (url, init) => {
        capturedUrls.push(url);
        capturedHeaders.push(init?.headers);
        return createSseResponse([
          'data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
          'data: [DONE]\n\n'
        ]);
      }
    });
    expect(openaiAdapter).toBeInstanceOf(OpenAICompatAdapter);
    expect(openaiAdapter.family).toBe('openai-compat');

    await collectChunks(
      openaiAdapter.streamInference({
        model: openaiModel,
        messages: [
          { id: 'm1', role: 'user', turnIndex: 0, createdAt: 1, blocks: [{ type: 'text', text: 'hi' }] }
        ],
        tools: []
      })
    );
    expect(capturedUrls[0]).toBe('https://proxy.example.test/openai/v1/chat/completions');
    expect(capturedHeaders[0]?.Authorization).toBe('Bearer demo-factory-openai-key');

    const anthropicModel = registry.get('claude-sonnet-4-5')!;
    const anthropicAdapter = createProviderAdapter(anthropicModel, {
      apiKey: 'demo-factory-anthropic-key',
      baseUrl: 'https://proxy.example.test/anthropic',
      fetchImpl: async (url, init) => {
        capturedUrls.push(url);
        capturedHeaders.push(init?.headers);
        return createSseResponse([
          'event: message_delta\n',
          'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":3}}\n\n',
          'event: message_stop\n',
          'data: {"type":"message_stop"}\n\n'
        ]);
      }
    });
    expect(anthropicAdapter).toBeInstanceOf(AnthropicAdapter);
    expect(anthropicAdapter.family).toBe('anthropic');

    await collectChunks(
      anthropicAdapter.streamInference({
        model: anthropicModel,
        messages: [
          { id: 'm2', role: 'user', turnIndex: 0, createdAt: 2, blocks: [{ type: 'text', text: 'hi' }] }
        ],
        tools: []
      })
    );
    expect(capturedUrls[1]).toBe('https://proxy.example.test/anthropic/v1/messages');
    expect(capturedHeaders[1]?.['x-api-key']).toBe('demo-factory-anthropic-key');

    const geminiModel = registry.get('gemini-2.5-pro')!;
    const geminiAdapter = createProviderAdapter({
      model: geminiModel,
      apiKey: 'demo-factory-gemini-key',
      baseUrl: 'https://proxy.example.test/gemini/v1beta',
      fetchImpl: async (url, init) => {
        capturedUrls.push(url);
        capturedHeaders.push(init?.headers);
        return createSseResponse([
          'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"ok"}]},"finishReason":"STOP"}]}\n\n'
        ]);
      }
    });
    expect(geminiAdapter).toBeInstanceOf(GeminiAdapter);
    expect(geminiAdapter.family).toBe('gemini');

    await collectChunks(
      geminiAdapter.streamInference({
        model: geminiModel,
        messages: [
          { id: 'm3', role: 'user', turnIndex: 0, createdAt: 3, blocks: [{ type: 'text', text: 'hi' }] }
        ],
        tools: []
      })
    );
    expect(capturedUrls[2]).toBe(
      'https://proxy.example.test/gemini/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse'
    );
    expect(capturedHeaders[2]?.['x-goog-api-key']).toBe('demo-factory-gemini-key');
  });

  it('throws clear errors when auth/apiKey is missing for openai-compat or anthropic', () => {
    const openaiModel = registry.get('gpt-4o')!;
    const anthropicModel = registry.get('claude-sonnet-4-5')!;

    expect(() => createProviderAdapter(openaiModel)).toThrow(Error);
    expect(() => createProviderAdapter(anthropicModel)).toThrow(Error);

    // Gemini supports query-param auth without an AuthStrategy header
    const geminiModel = registry.get('gemini-2.5-flash')!;
    const geminiAdapter = createProviderAdapter(geminiModel, {
      apiKeyQueryParam: 'demo-gemini-query-only'
    });
    expect(geminiAdapter).toBeInstanceOf(GeminiAdapter);
  });
});

describe('@fugue/providers fetchProviderModels', () => {
  it('fetches and normalizes OpenAI-compatible models (including DeepSeek Base URL normalization, dialect inference, dedupe, and preset merge)', async () => {
    const capturedCalls: Array<{ url: string; init?: FetchRequestInit }> = [];

    const result = await fetchProviderModels({
      provider: 'openai-compat',
      apiKey: 'demo-deepseek-fetch-key',
      baseUrl: 'https://api.deepseek.com',
      fetchImpl: async (url, init) => {
        capturedCalls.push({ url, init });
        return new Response(
          JSON.stringify({
            object: 'list',
            data: [
              { id: 'qwen-turbo' },
              { id: 'deepseek-reasoner' },
              { id: 'deepseek-reasoner' },
              { id: 'deepseek-v3-custom' },
              { id: 'glm-4-air' },
              { id: 'MiniMax-Text-01' }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
    });

    expect(capturedCalls[0]?.url).toBe('https://api.deepseek.com/v1/models');
    expect(capturedCalls[0]?.init?.method).toBe('GET');
    expect(capturedCalls[0]?.init?.headers?.Authorization).toBe('Bearer demo-deepseek-fetch-key');

    expect(result.provider).toBe('openai-compat');
    expect(result.source).toBe('remote');
    expect(result.warning).toBeUndefined();
    expect(result.models.map((m) => m.id)).toEqual([
      'MiniMax-Text-01',
      'deepseek-reasoner',
      'deepseek-v3-custom',
      'glm-4-air',
      'qwen-turbo'
    ]);

    const reasoner = result.models.find((m) => m.id === 'deepseek-reasoner');
    expect(reasoner).toEqual({
      id: 'deepseek-reasoner',
      displayName: 'DeepSeek Reasoner',
      provider: 'openai-compat',
      dialect: 'deepseek-reasoning',
      maxContextWindow: 128_000,
      effectiveContextLimit: 128_000,
      maxOutputTokens: 16_384,
      thinkingSupport: 'always_on',
      thinkingMetadataSource: 'catalog'
    });

    const customDeepSeek = result.models.find((m) => m.id === 'deepseek-v3-custom');
    expect(customDeepSeek).toEqual({
      id: 'deepseek-v3-custom',
      displayName: 'deepseek-v3-custom',
      provider: 'openai-compat',
      dialect: 'deepseek-reasoning',
      maxContextWindow: 128_000,
      effectiveContextLimit: 128_000,
      maxOutputTokens: 8_192,
      thinkingSupport: 'none',
      thinkingMetadataSource: 'catalog'
    });

    expect(result.models.find((m) => m.id === 'qwen-turbo')?.dialect).toBe('qwen-compatible');
    expect(result.models.find((m) => m.id === 'glm-4-air')?.dialect).toBe('glm-compatible');
    expect(result.models.find((m) => m.id === 'MiniMax-Text-01')?.dialect).toBe(
      'minimax-compatible'
    );

    // Supports direct array payloads & stripping /chat/completions from pasted URLs
    let arrayUrl = '';
    const arrayResult = await fetchProviderModels({
      provider: 'openai-compat',
      apiKey: 'demo-custom-array-key',
      baseUrl: 'https://custom-gateway.example.test/v1/chat/completions',
      fetchImpl: async (url) => {
        arrayUrl = url;
        return new Response(JSON.stringify([{ id: 'my-custom-gpt' }]), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
    });
    expect(arrayUrl).toBe('https://custom-gateway.example.test/v1/models');
    expect(arrayResult.models).toEqual([
      {
        id: 'my-custom-gpt',
        displayName: 'my-custom-gpt',
        provider: 'openai-compat',
        dialect: 'openai-standard',
        maxContextWindow: 128_000,
        effectiveContextLimit: 128_000,
        maxOutputTokens: 8_192,
        thinkingSupport: 'none',
        thinkingMetadataSource: 'catalog'
      }
    ]);
  });

  it('fetches Anthropic /v1/models and merges built-in limits', async () => {
    const capturedCalls: Array<{ url: string; init?: FetchRequestInit }> = [];

    const result = await fetchProviderModels({
      provider: 'anthropic',
      apiKey: 'demo-anthropic-fetch-key',
      baseUrl: 'https://api.anthropic.com/',
      fetchImpl: async (url, init) => {
        capturedCalls.push({ url, init });
        return new Response(
          JSON.stringify({
            data: [
              { id: 'claude-sonnet-4-5', display_name: 'Claude Sonnet 4.5' },
              { id: 'claude-haiku-4-5', display_name: 'Claude Haiku 4.5' }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
    });

    expect(capturedCalls[0]?.url).toBe('https://api.anthropic.com/v1/models');
    expect(capturedCalls[0]?.init?.headers?.['x-api-key']).toBe('demo-anthropic-fetch-key');
    expect(capturedCalls[0]?.init?.headers?.['anthropic-version']).toBe('2023-06-01');

    expect(result.source).toBe('remote');
    expect(result.models).toEqual([
      {
        id: 'claude-haiku-4-5',
        displayName: 'Claude Haiku 4.5',
        provider: 'anthropic',
        dialect: 'anthropic-messages',
        maxContextWindow: 128_000,
        effectiveContextLimit: 128_000,
        maxOutputTokens: 8_192,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'max'],
        thinkingMetadataSource: 'catalog'
      },
      {
        id: 'claude-sonnet-4-5',
        displayName: 'Claude Sonnet 4.5',
        provider: 'anthropic',
        dialect: 'anthropic-messages',
        maxContextWindow: 200_000,
        effectiveContextLimit: 200_000,
        maxOutputTokens: 64_000,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'max'],
        thinkingMetadataSource: 'catalog'
      }
    ]);
  });

  it('fetches Gemini /v1beta/models, strips models/ prefix, skips non-generation models, and merges token limits', async () => {
    const capturedCalls: Array<{ url: string; init?: FetchRequestInit }> = [];

    const result = await fetchProviderModels({
      provider: 'gemini',
      apiKey: 'demo-gemini-fetch-key',
      baseUrl: 'https://generativelanguage.googleapis.com',
      fetchImpl: async (url, init) => {
        capturedCalls.push({ url, init });
        return new Response(
          JSON.stringify({
            models: [
              {
                name: 'models/gemini-2.5-pro',
                displayName: 'Gemini 2.5 Pro',
                inputTokenLimit: 1_048_576,
                outputTokenLimit: 65_536,
                supportedGenerationMethods: ['generateContent', 'countTokens']
              },
              {
                name: 'models/gemini-3.0-exp',
                displayName: 'Gemini 3.0 Exp',
                inputTokenLimit: 2_000_000,
                outputTokenLimit: 65_536
              },
              {
                name: 'models/text-embedding-004',
                displayName: 'Text Embedding 004',
                inputTokenLimit: 2_048,
                outputTokenLimit: 1,
                supportedGenerationMethods: ['embedContent']
              }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
    });

    expect(capturedCalls[0]?.url).toBe('https://generativelanguage.googleapis.com/v1beta/models');
    expect(capturedCalls[0]?.init?.headers?.['x-goog-api-key']).toBe('demo-gemini-fetch-key');

    expect(result.source).toBe('remote');
    expect(result.models).toEqual([
      {
        id: 'gemini-2.5-pro',
        displayName: 'Gemini 2.5 Pro',
        provider: 'gemini',
        dialect: 'gemini-native',
        maxContextWindow: 1_048_576,
        effectiveContextLimit: 512_000,
        maxOutputTokens: 65_536,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high'],
        thinkingMetadataSource: 'catalog'
      },
      {
        id: 'gemini-3.0-exp',
        displayName: 'Gemini 3.0 Exp',
        provider: 'gemini',
        dialect: 'gemini-native',
        maxContextWindow: 2_000_000,
        effectiveContextLimit: 512_000,
        maxOutputTokens: 65_536,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high'],
        thinkingMetadataSource: 'catalog'
      }
    ]);
  });

  it('falls back to provider catalog with warning on HTTP 404, and throws sanitized errors on 401 or timeout', async () => {
    const fallbackResult = await fetchProviderModels({
      provider: 'anthropic',
      apiKey: 'demo-404-key',
      baseUrl: 'https://legacy-proxy.example.test',
      fetchImpl: async () => new Response('Not Found', { status: 404 })
    });

    expect(fallbackResult.source).toBe('catalog');
    expect(fallbackResult.provider).toBe('anthropic');
    expect(fallbackResult.warning).toContain('HTTP 404');
    expect(fallbackResult.models.length).toBeGreaterThan(0);
    expect(fallbackResult.models.every((m) => m.provider === 'anthropic')).toBe(true);

    // HTTP 401 must throw sanitized ProviderHttpError without leaking the API key
    const secretKey = 'demo-leaked-secret-credential-777';
    try {
      await fetchProviderModels({
        provider: 'openai-compat',
        apiKey: secretKey,
        baseUrl: 'https://api.openai.com/v1',
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              error: { message: `Incorrect API key provided: ${secretKey}` }
            }),
            { status: 401, headers: { 'content-type': 'application/json' } }
          )
      });
      expect.unreachable('Expected ProviderHttpError');
    } catch (err) {
      expect(err).toBeInstanceOf(ProviderHttpError);
      if (err instanceof ProviderHttpError) {
        expect(err.statusCode).toBe(401);
        expect(err.message).not.toContain(secretKey);
        expect(err.message).toContain('[REDACTED]');
        expect(err.providerBody).not.toContain(secretKey);
      }
    }

    // Timeout throws clear Error without hanging
    await expect(
      fetchProviderModels({
        provider: 'gemini',
        apiKey: 'demo-timeout-key',
        timeoutMs: 20,
        fetchImpl: async (_url, init) =>
          await new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new Error('The operation was aborted'));
            });
          })
      })
    ).rejects.toThrow(/timed out/i);

    // Empty API key rejected cleanly
    await expect(
      fetchProviderModels({
        provider: 'openai-compat',
        apiKey: '   '
      })
    ).rejects.toThrow(/API key is required/i);
  });
});

describe('@fugue/providers GeminiAdapter', () => {
  const registry = new ModelRegistry();

  it('redacts x-goog-api-key and URL key param, round-trips thoughtSignature, maps tools & systemInstruction, and parses SSE + usageMetadata', async () => {
    const capturedCalls: Array<{ url: string; init?: FetchRequestInit }> = [];
    const headerSecret = 'demo-gemini-header-cred-001';
    const querySecret = 'demo-gemini-query-cred-002';

    const ssePayload = [
      'data: {"candidates":[{"content":{"role":"model","parts":[{"thought":true,"text":"先核对配置文件内容","thoughtSignature":"gem_sig_thought_01"}]}}],"usageMetadata":{"promptTokenCount":1600,"cachedContentTokenCount":1100,"candidatesTokenCount":10,"thoughtsTokenCount":60}}\n\n',
      'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"我将调用工具读取配置文件。"}]}}]}\n\n',
      'data: {"candidates":[{"content":{"role":"model","parts":[{"functionCall":{"id":"fc_01","name":"read_file","args":{"path":"tsconfig.base.json"}},"thoughtSignature":"gem_sig_fc_02"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":1600,"cachedContentTokenCount":1100,"candidatesTokenCount":85,"thoughtsTokenCount":140}}\n\n'
    ].join('');

    const fetchImpl: FetchLike = async (url, init) => {
      capturedCalls.push({ url, init });
      return createByteFragmentedSseResponse(ssePayload, 13);
    };

    const adapter = new GeminiAdapter({
      auth: new ApiKeyAuth(headerSecret, { headerName: 'x-goog-api-key' }),
      apiKeyQueryParam: querySecret,
      thinkingBudgetTokens: 1024,
      fetchImpl
    });

    const model = registry.get('gemini-2.5-pro')!;
    const systemSegments: SystemPromptSegment[] = [
      { id: 'global_static', content: 'Gemini static system prompt', cacheable: true },
      { id: 'tier0_anchors', content: 'Workspace rules', cacheable: true }
    ];

    const historyMessages: CanonicalMessage[] = [
      {
        id: 'u1',
        role: 'user',
        turnIndex: 0,
        createdAt: 1,
        blocks: [{ type: 'text', text: 'Check tsconfig' }]
      },
      {
        id: 'a1',
        role: 'assistant',
        turnIndex: 0,
        createdAt: 2,
        blocks: [
          {
            type: 'thinking',
            thinking: 'Check root files first.',
            providerOpaqueMeta: { thoughtSignature: 'gem_prev_sig_001' }
          },
          {
            type: 'thinking',
            thinking: '',
            providerOpaqueMeta: { thoughtSignature: 'gem_prev_fc_sig_002' }
          },
          {
            type: 'tool_call',
            callId: 'fc_prev',
            toolName: 'list_files',
            args: { dir: '.' }
          }
        ]
      },
      {
        id: 't1',
        role: 'tool',
        turnIndex: 0,
        createdAt: 3,
        blocks: [
          {
            type: 'tool_result',
            callId: 'fc_prev',
            toolName: 'list_files',
            content: 'tsconfig.base.json',
            isError: false
          }
        ]
      }
    ];

    const tools: ToolDefinition[] = [
      {
        name: 'read_file',
        description: 'Read a file from workspace',
        defaultPermission: 'auto_allow',
        readOnly: true,
        inputSchema: {
          $schema: 'https://json-schema.org/draft/2020-12/schema',
          type: 'object',
          additionalProperties: false,
          properties: {
            path: {
              anyOf: [{ type: 'string' }, { type: 'null' }],
              default: 'README.md'
            }
          },
          required: ['path']
        }
      }
    ];

    const chunks = await collectChunks(
      adapter.streamInference({
        model,
        systemSegments,
        messages: historyMessages,
        tools,
        temperature: 0.1,
        maxOutputTokens: 2048
      })
    );

    // 1. Verify outbound URL, headers, systemInstruction, sanitized functionDeclarations, and thoughtSignature round-trip
    expect(capturedCalls).toHaveLength(1);
    const call = capturedCalls[0]!;
    expect(call.url).toContain(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:streamGenerateContent'
    );
    expect(call.url).toContain('alt=sse');
    expect(call.url).toContain(`key=${querySecret}`);
    expect(call.init?.headers?.['x-goog-api-key']).toBe(headerSecret);

    const sentBody = JSON.parse(call.init?.body ?? '{}') as Record<string, unknown>;
    expect(sentBody.systemInstruction).toEqual({
      parts: [{ text: 'Gemini static system prompt' }, { text: 'Workspace rules' }]
    });
    expect(sentBody.generationConfig).toEqual({
      temperature: 0.1,
      maxOutputTokens: 2048,
      thinkingConfig: {
        includeThoughts: true,
        thinkingBudget: 1024
      }
    });

    const sentTools = sentBody.tools as Array<{
      functionDeclarations: Array<Record<string, unknown>>;
    }>;
    const declParams = sentTools[0]?.functionDeclarations[0]?.parameters as Record<string, unknown>;
    expect('$schema' in declParams).toBe(false);
    expect('additionalProperties' in declParams).toBe(false);
    expect(declParams.properties).toEqual({ path: { type: 'string' } });

    const sentContents = sentBody.contents as Array<{
      role: string;
      parts: Array<Record<string, unknown>>;
    }>;
    expect(sentContents[1]).toEqual({
      role: 'model',
      parts: [
        {
          thought: true,
          text: 'Check root files first.',
          thoughtSignature: 'gem_prev_sig_001'
        },
        {
          functionCall: {
            id: 'fc_prev',
            name: 'list_files',
            args: { dir: '.' }
          },
          thoughtSignature: 'gem_prev_fc_sig_002'
        }
      ]
    });
    expect(sentContents[2]).toEqual({
      role: 'user',
      parts: [
        {
          functionResponse: {
            id: 'fc_prev',
            name: 'list_files',
            response: { output: 'tsconfig.base.json' }
          }
        }
      ]
    });

    // 2. Verify first frame request_snapshot redacts BOTH x-goog-api-key and URL key query param
    const snapshot = chunks[0];
    expect(snapshot?.type).toBe('request_snapshot');
    if (snapshot?.type === 'request_snapshot') {
      expect(snapshot.headers['x-goog-api-key']).toBe('[REDACTED]');
      expect(snapshot.url).toContain('key=[REDACTED]');
      expect(JSON.stringify(snapshot)).not.toContain(headerSecret);
      expect(JSON.stringify(snapshot)).not.toContain(querySecret);
    }

    // 3. Verify parsed thinking chunks & thoughtSignature preservation
    const thinkingChunks = chunks.filter(
      (c): c is Extract<ProviderStreamChunk, { type: 'thinking_delta' }> =>
        c.type === 'thinking_delta'
    );
    expect(thinkingChunks).toEqual([
      {
        type: 'thinking_delta',
        delta: '先核对配置文件内容',
        providerOpaqueMeta: { thoughtSignature: 'gem_sig_thought_01' }
      },
      {
        type: 'thinking_delta',
        delta: '',
        providerOpaqueMeta: { thoughtSignature: 'gem_sig_fc_02' }
      }
    ]);

    // 4. Verify text and functionCall -> tool_call chunks
    const text = chunks
      .filter((c): c is Extract<ProviderStreamChunk, { type: 'text_delta' }> => c.type === 'text_delta')
      .map((c) => c.delta)
      .join('');
    expect(text).toBe('我将调用工具读取配置文件。');

    expect(chunks.find((c) => c.type === 'tool_call_start')).toEqual({
      type: 'tool_call_start',
      index: 0,
      callId: 'fc_01',
      toolName: 'read_file'
    });
    expect(chunks.find((c) => c.type === 'tool_call_args_delta')).toEqual({
      type: 'tool_call_args_delta',
      index: 0,
      argsDelta: '{"path":"tsconfig.base.json"}'
    });
    expect(chunks.find((c) => c.type === 'tool_call_end')).toEqual({
      type: 'tool_call_end',
      index: 0
    });

    // 5. Verify final usageMetadata and STOP+functionCall -> tool_calls stopReason
    expect(chunks.find((c) => c.type === 'usage')).toEqual({
      type: 'usage',
      usage: {
        inputTokens: 1600,
        cacheReadTokens: 1100,
        cacheWriteTokens: 0,
        outputTokens: 85,
        reasoningTokens: 140
      }
    });
    expect(chunks[chunks.length - 1]).toEqual({
      type: 'done',
      stopReason: 'tool_calls'
    });
  });

  it('maps Gemini plain STOP without functionCall to end_turn and throws ContextOverflowError on overflow responses', async () => {
    const model = registry.get('gemini-2.5-flash')!;
    const req: InferenceRequest = {
      model,
      systemPrompt: 'Concise assistant',
      messages: [
        {
          id: 'u1',
          role: 'user',
          turnIndex: 0,
          createdAt: 1,
          blocks: [{ type: 'text', text: 'Hello' }]
        }
      ],
      tools: []
    };

    const adapterOk = new GeminiAdapter({
      auth: new ApiKeyAuth('demo-gemini-ok', { headerName: 'x-goog-api-key' }),
      fetchImpl: async () =>
        createSseResponse([
          'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"Hi there!"}]},"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":25,"candidatesTokenCount":5}}\n\n'
        ])
    });

    const okChunks = await collectChunks(adapterOk.streamInference(req));
    expect(okChunks[okChunks.length - 1]).toEqual({
      type: 'done',
      stopReason: 'end_turn'
    });

    const adapter413 = new GeminiAdapter({
      apiKeyQueryParam: 'demo-gemini-413',
      fetchImpl: async () =>
        new Response(JSON.stringify({ error: { code: 413, message: 'Payload size exceeds limit' } }), {
          status: 413,
          headers: { 'content-type': 'application/json' }
        })
    });
    await expect(collectChunks(adapter413.streamInference(req))).rejects.toThrow(
      ContextOverflowError
    );

    const adapter400Overflow = new GeminiAdapter({
      apiKeyQueryParam: 'demo-gemini-400',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            error: {
              code: 400,
              status: 'INVALID_ARGUMENT',
              message:
                'The input token count (1050000) exceeds the maximum number of tokens allowed (1048576).'
            }
          }),
          { status: 400, headers: { 'content-type': 'application/json' } }
        )
    });
    await expect(collectChunks(adapter400Overflow.streamInference(req))).rejects.toThrow(
      ContextOverflowError
    );

    const adapter400Other = new GeminiAdapter({
      apiKeyQueryParam: 'demo-gemini-other',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            error: {
              code: 400,
              status: 'INVALID_ARGUMENT',
              message: 'API key not valid. Please pass a valid API key.'
            }
          }),
          { status: 400, headers: { 'content-type': 'application/json' } }
        )
    });
    await expect(collectChunks(adapter400Other.streamInference(req))).rejects.toThrow(
      ProviderHttpError
    );
  });
});

describe('@fugue/providers createProviderAdapter', () => {
  const registry = new ModelRegistry();

  it('routes openai-compat, anthropic, and gemini models to their matching adapters with forwarded options', async () => {
    const capturedUrls: string[] = [];
    const capturedHeaders: Array<Record<string, string> | undefined> = [];

    const openaiModel = registry.get('deepseek-reasoner')!;
    const openaiAdapter = createProviderAdapter(openaiModel, {
      auth: new ApiKeyAuth('demo-factory-openai-key'),
      baseUrl: 'https://proxy.example.test/openai/v1',
      fetchImpl: async (url, init) => {
        capturedUrls.push(url);
        capturedHeaders.push(init?.headers);
        return createSseResponse([
          'data: {"choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
          'data: [DONE]\n\n'
        ]);
      }
    });
    expect(openaiAdapter).toBeInstanceOf(OpenAICompatAdapter);
    expect(openaiAdapter.family).toBe('openai-compat');

    await collectChunks(
      openaiAdapter.streamInference({
        model: openaiModel,
        messages: [
          { id: 'm1', role: 'user', turnIndex: 0, createdAt: 1, blocks: [{ type: 'text', text: 'hi' }] }
        ],
        tools: []
      })
    );
    expect(capturedUrls[0]).toBe('https://proxy.example.test/openai/v1/chat/completions');
    expect(capturedHeaders[0]?.Authorization).toBe('Bearer demo-factory-openai-key');

    const anthropicModel = registry.get('claude-sonnet-4-5')!;
    const anthropicAdapter = createProviderAdapter(anthropicModel, {
      apiKey: 'demo-factory-anthropic-key',
      baseUrl: 'https://proxy.example.test/anthropic',
      fetchImpl: async (url, init) => {
        capturedUrls.push(url);
        capturedHeaders.push(init?.headers);
        return createSseResponse([
          'event: message_delta\n',
          'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":3}}\n\n',
          'event: message_stop\n',
          'data: {"type":"message_stop"}\n\n'
        ]);
      }
    });
    expect(anthropicAdapter).toBeInstanceOf(AnthropicAdapter);
    expect(anthropicAdapter.family).toBe('anthropic');

    await collectChunks(
      anthropicAdapter.streamInference({
        model: anthropicModel,
        messages: [
          { id: 'm2', role: 'user', turnIndex: 0, createdAt: 2, blocks: [{ type: 'text', text: 'hi' }] }
        ],
        tools: []
      })
    );
    expect(capturedUrls[1]).toBe('https://proxy.example.test/anthropic/v1/messages');
    expect(capturedHeaders[1]?.['x-api-key']).toBe('demo-factory-anthropic-key');

    const geminiModel = registry.get('gemini-2.5-pro')!;
    const geminiAdapter = createProviderAdapter({
      model: geminiModel,
      apiKey: 'demo-factory-gemini-key',
      baseUrl: 'https://proxy.example.test/gemini/v1beta',
      fetchImpl: async (url, init) => {
        capturedUrls.push(url);
        capturedHeaders.push(init?.headers);
        return createSseResponse([
          'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"ok"}]},"finishReason":"STOP"}]}\n\n'
        ]);
      }
    });
    expect(geminiAdapter).toBeInstanceOf(GeminiAdapter);
    expect(geminiAdapter.family).toBe('gemini');

    await collectChunks(
      geminiAdapter.streamInference({
        model: geminiModel,
        messages: [
          { id: 'm3', role: 'user', turnIndex: 0, createdAt: 3, blocks: [{ type: 'text', text: 'hi' }] }
        ],
        tools: []
      })
    );
    expect(capturedUrls[2]).toBe(
      'https://proxy.example.test/gemini/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse'
    );
    expect(capturedHeaders[2]?.['x-goog-api-key']).toBe('demo-factory-gemini-key');
  });

  it('throws clear errors when auth/apiKey is missing for openai-compat or anthropic', () => {
    const openaiModel = registry.get('gpt-4o')!;
    const anthropicModel = registry.get('claude-sonnet-4-5')!;

    expect(() => createProviderAdapter(openaiModel)).toThrow(Error);
    expect(() => createProviderAdapter(anthropicModel)).toThrow(Error);

    // Gemini supports query-param auth without an AuthStrategy header
    const geminiModel = registry.get('gemini-2.5-flash')!;
    const geminiAdapter = createProviderAdapter(geminiModel, {
      apiKeyQueryParam: 'demo-gemini-query-only'
    });
    expect(geminiAdapter).toBeInstanceOf(GeminiAdapter);
  });
});

describe('@fugue/providers fetchProviderModels', () => {
  it('fetches and normalizes OpenAI-compatible models (including DeepSeek Base URL normalization, dialect inference, dedupe, and preset merge)', async () => {
    const capturedCalls: Array<{ url: string; init?: FetchRequestInit }> = [];

    const result = await fetchProviderModels({
      provider: 'openai-compat',
      apiKey: 'demo-deepseek-fetch-key',
      baseUrl: 'https://api.deepseek.com',
      fetchImpl: async (url, init) => {
        capturedCalls.push({ url, init });
        return new Response(
          JSON.stringify({
            object: 'list',
            data: [
              { id: 'qwen-turbo' },
              { id: 'deepseek-reasoner' },
              { id: 'deepseek-reasoner' },
              { id: 'deepseek-v3-custom' },
              { id: 'glm-4-air' },
              { id: 'MiniMax-Text-01' }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
    });

    expect(capturedCalls[0]?.url).toBe('https://api.deepseek.com/v1/models');
    expect(capturedCalls[0]?.init?.method).toBe('GET');
    expect(capturedCalls[0]?.init?.headers?.Authorization).toBe('Bearer demo-deepseek-fetch-key');

    expect(result.provider).toBe('openai-compat');
    expect(result.source).toBe('remote');
    expect(result.warning).toBeUndefined();
    expect(result.models.map((m) => m.id)).toEqual([
      'MiniMax-Text-01',
      'deepseek-reasoner',
      'deepseek-v3-custom',
      'glm-4-air',
      'qwen-turbo'
    ]);

    const reasoner = result.models.find((m) => m.id === 'deepseek-reasoner');
    expect(reasoner).toEqual({
      id: 'deepseek-reasoner',
      displayName: 'DeepSeek Reasoner',
      provider: 'openai-compat',
      dialect: 'deepseek-reasoning',
      maxContextWindow: 128_000,
      effectiveContextLimit: 128_000,
      maxOutputTokens: 16_384,
      thinkingSupport: 'always_on',
      thinkingMetadataSource: 'catalog'
    });

    const customDeepSeek = result.models.find((m) => m.id === 'deepseek-v3-custom');
    expect(customDeepSeek).toEqual({
      id: 'deepseek-v3-custom',
      displayName: 'deepseek-v3-custom',
      provider: 'openai-compat',
      dialect: 'deepseek-reasoning',
      maxContextWindow: 128_000,
      effectiveContextLimit: 128_000,
      maxOutputTokens: 8_192,
      thinkingSupport: 'none',
      thinkingMetadataSource: 'catalog'
    });

    expect(result.models.find((m) => m.id === 'qwen-turbo')?.dialect).toBe('qwen-compatible');
    expect(result.models.find((m) => m.id === 'glm-4-air')?.dialect).toBe('glm-compatible');
    expect(result.models.find((m) => m.id === 'MiniMax-Text-01')?.dialect).toBe(
      'minimax-compatible'
    );

    // Supports direct array payloads & stripping /chat/completions from pasted URLs
    let arrayUrl = '';
    const arrayResult = await fetchProviderModels({
      provider: 'openai-compat',
      apiKey: 'demo-custom-array-key',
      baseUrl: 'https://custom-gateway.example.test/v1/chat/completions',
      fetchImpl: async (url) => {
        arrayUrl = url;
        return new Response(JSON.stringify([{ id: 'my-custom-gpt' }]), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        });
      }
    });
    expect(arrayUrl).toBe('https://custom-gateway.example.test/v1/models');
    expect(arrayResult.models).toEqual([
      {
        id: 'my-custom-gpt',
        displayName: 'my-custom-gpt',
        provider: 'openai-compat',
        dialect: 'openai-standard',
        maxContextWindow: 128_000,
        effectiveContextLimit: 128_000,
        maxOutputTokens: 8_192,
        thinkingSupport: 'none',
        thinkingMetadataSource: 'catalog'
      }
    ]);
  });

  it('fetches Anthropic /v1/models and merges built-in limits', async () => {
    const capturedCalls: Array<{ url: string; init?: FetchRequestInit }> = [];

    const result = await fetchProviderModels({
      provider: 'anthropic',
      apiKey: 'demo-anthropic-fetch-key',
      baseUrl: 'https://api.anthropic.com/',
      fetchImpl: async (url, init) => {
        capturedCalls.push({ url, init });
        return new Response(
          JSON.stringify({
            data: [
              { id: 'claude-sonnet-4-5', display_name: 'Claude Sonnet 4.5' },
              { id: 'claude-haiku-4-5', display_name: 'Claude Haiku 4.5' }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
    });

    expect(capturedCalls[0]?.url).toBe('https://api.anthropic.com/v1/models');
    expect(capturedCalls[0]?.init?.headers?.['x-api-key']).toBe('demo-anthropic-fetch-key');
    expect(capturedCalls[0]?.init?.headers?.['anthropic-version']).toBe('2023-06-01');

    expect(result.source).toBe('remote');
    expect(result.models).toEqual([
      {
        id: 'claude-haiku-4-5',
        displayName: 'Claude Haiku 4.5',
        provider: 'anthropic',
        dialect: 'anthropic-messages',
        maxContextWindow: 128_000,
        effectiveContextLimit: 128_000,
        maxOutputTokens: 8_192,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'max'],
        thinkingMetadataSource: 'catalog'
      },
      {
        id: 'claude-sonnet-4-5',
        displayName: 'Claude Sonnet 4.5',
        provider: 'anthropic',
        dialect: 'anthropic-messages',
        maxContextWindow: 200_000,
        effectiveContextLimit: 200_000,
        maxOutputTokens: 64_000,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'max'],
        thinkingMetadataSource: 'catalog'
      }
    ]);
  });

  it('fetches Gemini /v1beta/models, strips models/ prefix, skips non-generation models, and merges token limits', async () => {
    const capturedCalls: Array<{ url: string; init?: FetchRequestInit }> = [];

    const result = await fetchProviderModels({
      provider: 'gemini',
      apiKey: 'demo-gemini-fetch-key',
      baseUrl: 'https://generativelanguage.googleapis.com',
      fetchImpl: async (url, init) => {
        capturedCalls.push({ url, init });
        return new Response(
          JSON.stringify({
            models: [
              {
                name: 'models/gemini-2.5-pro',
                displayName: 'Gemini 2.5 Pro',
                inputTokenLimit: 1_048_576,
                outputTokenLimit: 65_536,
                supportedGenerationMethods: ['generateContent', 'countTokens']
              },
              {
                name: 'models/gemini-3.0-exp',
                displayName: 'Gemini 3.0 Exp',
                inputTokenLimit: 2_000_000,
                outputTokenLimit: 65_536
              },
              {
                name: 'models/text-embedding-004',
                displayName: 'Text Embedding 004',
                inputTokenLimit: 2_048,
                outputTokenLimit: 1,
                supportedGenerationMethods: ['embedContent']
              }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
    });

    expect(capturedCalls[0]?.url).toBe('https://generativelanguage.googleapis.com/v1beta/models');
    expect(capturedCalls[0]?.init?.headers?.['x-goog-api-key']).toBe('demo-gemini-fetch-key');

    expect(result.source).toBe('remote');
    expect(result.models).toEqual([
      {
        id: 'gemini-2.5-pro',
        displayName: 'Gemini 2.5 Pro',
        provider: 'gemini',
        dialect: 'gemini-native',
        maxContextWindow: 1_048_576,
        effectiveContextLimit: 512_000,
        maxOutputTokens: 65_536,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high'],
        thinkingMetadataSource: 'catalog'
      },
      {
        id: 'gemini-3.0-exp',
        displayName: 'Gemini 3.0 Exp',
        provider: 'gemini',
        dialect: 'gemini-native',
        maxContextWindow: 2_000_000,
        effectiveContextLimit: 512_000,
        maxOutputTokens: 65_536,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high'],
        thinkingMetadataSource: 'catalog'
      }
    ]);
  });

  it('falls back to provider catalog with warning on HTTP 404, and throws sanitized errors on 401 or timeout', async () => {
    const fallbackResult = await fetchProviderModels({
      provider: 'anthropic',
      apiKey: 'demo-404-key',
      baseUrl: 'https://legacy-proxy.example.test',
      fetchImpl: async () => new Response('Not Found', { status: 404 })
    });

    expect(fallbackResult.source).toBe('catalog');
    expect(fallbackResult.provider).toBe('anthropic');
    expect(fallbackResult.warning).toContain('HTTP 404');
    expect(fallbackResult.models.length).toBeGreaterThan(0);
    expect(fallbackResult.models.every((m) => m.provider === 'anthropic')).toBe(true);

    // HTTP 401 must throw sanitized ProviderHttpError without leaking the API key
    const secretKey = 'demo-leaked-secret-credential-777';
    try {
      await fetchProviderModels({
        provider: 'openai-compat',
        apiKey: secretKey,
        baseUrl: 'https://api.openai.com/v1',
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              error: { message: `Incorrect API key provided: ${secretKey}` }
            }),
            { status: 401, headers: { 'content-type': 'application/json' } }
          )
      });
      expect.unreachable('Expected ProviderHttpError');
    } catch (err) {
      expect(err).toBeInstanceOf(ProviderHttpError);
      if (err instanceof ProviderHttpError) {
        expect(err.statusCode).toBe(401);
        expect(err.message).not.toContain(secretKey);
        expect(err.message).toContain('[REDACTED]');
        expect(err.providerBody).not.toContain(secretKey);
      }
    }

    // Timeout throws clear Error without hanging
    await expect(
      fetchProviderModels({
        provider: 'gemini',
        apiKey: 'demo-timeout-key',
        timeoutMs: 20,
        fetchImpl: async (_url, init) =>
          await new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new Error('The operation was aborted'));
            });
          })
      })
    ).rejects.toThrow(/timed out/i);

    // Empty API key rejected cleanly
    await expect(
      fetchProviderModels({
        provider: 'openai-compat',
        apiKey: '   '
      })
    ).rejects.toThrow(/API key is required/i);
  });
});

describe('@fugue/providers capability-driven reasoningEffort forwarding', () => {
  const userMessage: CanonicalMessage[] = [
    {
      id: 'm1',
      role: 'user',
      turnIndex: 1,
      createdAt: 1,
      blocks: [{ type: 'text', text: 'Analyze this architecture.' }]
    }
  ];

  it('infers honest thinking capabilities across OpenAI, DeepSeek, Anthropic, Gemini, and unknown models', () => {
    expect(inferModelThinkingCapabilities('gpt-4.1', 'openai-compat')).toEqual({
      thinking: false,
      thinkingSupport: 'none'
    });
    expect(inferModelThinkingCapabilities('deepseek-reasoner', 'openai-compat')).toEqual({
      thinking: true,
      thinkingSupport: 'always_on'
    });
    expect(inferModelThinkingCapabilities('o3', 'openai-compat')).toEqual({
      thinking: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['low', 'medium', 'high']
    });
    expect(inferModelThinkingCapabilities('claude-sonnet-4-5', 'anthropic')).toEqual({
      thinking: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['low', 'medium', 'high', 'max']
    });
    expect(inferModelThinkingCapabilities('gemini-2.5-pro', 'gemini')).toEqual({
      thinking: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['low', 'medium', 'high']
    });
    expect(inferModelThinkingCapabilities('custom-plain-v1', 'openai-compat')).toEqual({
      thinking: false,
      thinkingSupport: 'none'
    });
  });

  it('sends reasoning_effort only for effort_levels models in OpenAICompatAdapter and omits on none/always_on/default', async () => {
    const registry = new ModelRegistry();
    const sentBodies: Array<Record<string, unknown>> = [];
    const fetchImpl: FetchLike = async (_url, init) => {
      sentBodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
      return createSseResponse([
        'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
        'data: [DONE]\n\n'
      ]);
    };
    const adapter = new OpenAICompatAdapter({
      auth: new ApiKeyAuth('demo-key'),
      fetchImpl
    });

    // 1. o3 with explicit 'high' -> sends reasoning_effort: 'high'
    await collectChunks(
      adapter.streamInference({
        model: registry.get('o3')!,
        messages: userMessage,
        tools: [],
        reasoningEffort: 'high'
      })
    );
    expect(sentBodies[0]?.reasoning_effort).toBe('high');

    // 2. o3 with 'max' -> clamps to 'high' because o3 only declares ['low', 'medium', 'high']
    await collectChunks(
      adapter.streamInference({
        model: registry.get('o3')!,
        messages: userMessage,
        tools: [],
        reasoningEffort: 'max'
      })
    );
    expect(sentBodies[1]?.reasoning_effort).toBe('high');

    // 3. o3 with 'default' -> omits reasoning_effort
    await collectChunks(
      adapter.streamInference({
        model: registry.get('o3')!,
        messages: userMessage,
        tools: [],
        reasoningEffort: 'default'
      })
    );
    expect(sentBodies[2]?.reasoning_effort).toBeUndefined();

    // 4. gpt-4.1 ('none') and deepseek-reasoner ('always_on') -> never send reasoning_effort
    await collectChunks(
      adapter.streamInference({
        model: registry.get('gpt-4.1')!,
        messages: userMessage,
        tools: [],
        reasoningEffort: 'high'
      })
    );
    await collectChunks(
      adapter.streamInference({
        model: registry.get('deepseek-reasoner')!,
        messages: userMessage,
        tools: [],
        reasoningEffort: 'high'
      })
    );
    expect(sentBodies[3]?.reasoning_effort).toBeUndefined();
    expect(sentBodies[4]?.reasoning_effort).toBeUndefined();
  });

  it('maps explicit reasoningEffort to Anthropic budget_tokens (omitting temperature & raising max_tokens) and Gemini thinkingConfig', async () => {
    const registry = new ModelRegistry();

    const anthropicBodies: Array<Record<string, unknown>> = [];
    const anthropicAdapter = new AnthropicAdapter({
      auth: new ApiKeyAuth('demo-key', { headerName: 'x-api-key' }),
      fetchImpl: async (_url, init) => {
        anthropicBodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
        return createSseResponse(['data: {"type":"message_stop"}\n\n']);
      }
    });

    await collectChunks(
      anthropicAdapter.streamInference({
        model: registry.get('claude-sonnet-4-5')!,
        messages: userMessage,
        tools: [],
        temperature: 0.3,
        maxOutputTokens: 4096,
        reasoningEffort: 'high'
      })
    );
    expect(anthropicBodies[0]?.thinking).toEqual({ type: 'enabled', budget_tokens: 16_384 });
    expect(anthropicBodies[0]?.max_tokens).toBe(16_384 + 1_024);
    expect(anthropicBodies[0]?.temperature).toBeUndefined();

    // 'default' preserves native default without forcing thinking override
    await collectChunks(
      anthropicAdapter.streamInference({
        model: registry.get('claude-sonnet-4-5')!,
        messages: userMessage,
        tools: [],
        temperature: 0.3,
        reasoningEffort: 'default'
      })
    );
    expect(anthropicBodies[1]?.thinking).toBeUndefined();
    expect(anthropicBodies[1]?.temperature).toBe(0.3);

    const geminiBodies: Array<Record<string, unknown>> = [];
    const geminiAdapter = new GeminiAdapter({
      auth: new ApiKeyAuth('demo-key', { headerName: 'x-goog-api-key' }),
      fetchImpl: async (_url, init) => {
        geminiBodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
        return createSseResponse([
          'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"ok"}]},"finishReason":"STOP"}]}\n\n'
        ]);
      }
    });

    await collectChunks(
      geminiAdapter.streamInference({
        model: registry.get('gemini-2.5-pro')!,
        messages: userMessage,
        tools: [],
        reasoningEffort: 'medium'
      })
    );
    expect(geminiBodies[0]?.generationConfig).toEqual({
      thinkingConfig: { includeThoughts: true, thinkingBudget: 8_192 }
    });

    await collectChunks(
      geminiAdapter.streamInference({
        model: registry.get('gemini-2.5-pro')!,
        messages: userMessage,
        tools: [],
        reasoningEffort: 'default'
      })
    );
    expect(geminiBodies[1]?.generationConfig).toEqual({
      thinkingConfig: { includeThoughts: true }
    });
  });

  it('parses DeepSeek official GET /models effort.supported_levels, default_level, and context_window and forwards exact effort values including none/max', async () => {
    const fetched = await fetchProviderModels({
      provider: 'openai-compat',
      apiKey: 'demo-ds-key',
      baseUrl: 'https://api.deepseek.com',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            object: 'list',
            data: [
              {
                id: 'deepseek-flash',
                object: 'model',
                owned_by: 'deepseek',
                name: 'DeepSeek-V4.1-Flash',
                context_window: 1_000_000,
                max_output_tokens: 393_216,
                effort: {
                  supported_levels: ['low', 'high', 'max'],
                  default_level: 'high'
                }
              },
              {
                id: 'deepseek-chat',
                object: 'model',
                owned_by: 'deepseek',
                context_window: 128_000,
                effort: {
                  supported_levels: ['low', 'high'],
                  default_level: 'low'
                }
              }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    });

    const flash = fetched.models.find((m) => m.id === 'deepseek-flash');
    expect(flash).toEqual({
      id: 'deepseek-flash',
      displayName: 'DeepSeek-V4.1-Flash',
      provider: 'openai-compat',
      dialect: 'deepseek-reasoning',
      maxContextWindow: 1_000_000,
      effectiveContextLimit: 512_000,
      maxOutputTokens: 393_216,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['none', 'low', 'high', 'max'],
      defaultReasoningEffort: 'high',
      thinkingMetadataSource: 'remote'
    });

    // Upstream `effort.supported_levels` overrides outdated builtin preset for deepseek-chat!
    const chat = fetched.models.find((m) => m.id === 'deepseek-chat');
    expect(chat?.thinkingSupport).toBe('effort_levels');
    expect(chat?.supportedReasoningEfforts).toEqual(['none', 'low', 'high']);
    expect(chat?.defaultReasoningEffort).toBe('low');

    // OpenAICompatAdapter forwards 'none', 'low', 'high', and 'max' verbatim when listed
    const sentBodies: Array<Record<string, unknown>> = [];
    const adapter = new OpenAICompatAdapter({
      auth: new ApiKeyAuth('demo-ds-key'),
      fetchImpl: async (_url, init) => {
        sentBodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
        return createSseResponse([
          'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
          'data: [DONE]\n\n'
        ]);
      }
    });
    const flashProfile: ModelProfile = {
      id: 'deepseek-flash',
      displayName: 'DeepSeek-V4.1-Flash',
      provider: 'openai-compat',
      dialect: 'deepseek-reasoning',
      maxContextWindow: 1_000_000,
      effectiveContextLimit: 256_000,
      maxOutputTokens: 393_216,
      capabilities: {
        tools: true,
        thinking: true,
        vision: true,
        promptCaching: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['none', 'low', 'high', 'max'],
        defaultReasoningEffort: 'high'
      }
    };

    for (const effort of ['default', 'none', 'low', 'high', 'max'] as const) {
      await collectChunks(
        adapter.streamInference({
          model: flashProfile,
          messages: userMessage,
          tools: [],
          reasoningEffort: effort
        })
      );
    }
    expect(sentBodies.map((b) => b.reasoning_effort)).toEqual([
      undefined,
      'none',
      'low',
      'high',
      'max'
    ]);
  });

  it('parses Anthropic 2026 /v1/models capabilities & limits and sends output_config.effort on Claude 5.x', async () => {
    const fetched = await fetchProviderModels({
      provider: 'anthropic',
      apiKey: 'demo-ant-key',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'claude-opus-5-5',
                type: 'model',
                display_name: 'Claude Opus 5.5',
                max_input_tokens: 1_000_000,
                max_tokens: 128_000,
                capabilities: {
                  thinking: {
                    types: {
                      disabled: { supported: false },
                      enabled: { supported: true }
                    }
                  },
                  effort: {
                    supported: true,
                    default: 'medium',
                    levels: ['low', 'medium', 'high', 'xhigh', 'max']
                  }
                }
              },
              {
                id: 'claude-fast-lite',
                type: 'model',
                display_name: 'Claude Fast Lite',
                max_input_tokens: 200_000,
                max_tokens: 16_384,
                capabilities: {
                  thinking: { supported: false },
                  effort: { supported: false }
                }
              }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    });

    const opus55 = fetched.models.find((m) => m.id === 'claude-opus-5-5');
    expect(opus55).toMatchObject({
      id: 'claude-opus-5-5',
      displayName: 'Claude Opus 5.5',
      maxContextWindow: 1_000_000,
      maxOutputTokens: 128_000,
      thinkingSupport: 'effort_levels',
      // disabled.supported === false so 'none' must NOT be injected
      supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultReasoningEffort: 'medium'
    });

    const lite = fetched.models.find((m) => m.id === 'claude-fast-lite');
    expect(lite?.thinkingSupport).toBe('none');
    expect(lite?.maxContextWindow).toBe(200_000);

    // Claude 5.5 uses adaptive thinking + output_config.effort instead of deprecated budget_tokens
    const sentBodies: Array<Record<string, unknown>> = [];
    const adapter = new AnthropicAdapter({
      auth: new ApiKeyAuth('demo-ant-key', { headerName: 'x-api-key', prefix: '' }),
      fetchImpl: async (_url, init) => {
        sentBodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
        return createSseResponse([
          'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":10,"output_tokens":1}}}\n\n',
          'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n',
          'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n'
        ]);
      }
    });
    const opus55Profile: ModelProfile = {
      id: 'claude-opus-5-5',
      displayName: 'Claude Opus 5.5',
      provider: 'anthropic',
      dialect: 'anthropic-messages',
      maxContextWindow: 1_000_000,
      effectiveContextLimit: 256_000,
      maxOutputTokens: 128_000,
      capabilities: {
        tools: true,
        thinking: true,
        vision: true,
        promptCaching: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        defaultReasoningEffort: 'medium'
      }
    };

    await collectChunks(
      adapter.streamInference({
        model: opus55Profile,
        messages: userMessage,
        tools: [],
        reasoningEffort: 'xhigh'
      })
    );
    expect(sentBodies[0]?.output_config).toEqual({ effort: 'xhigh' });
    expect(sentBodies[0]?.thinking).toEqual({ type: 'adaptive' });
  });

  it('parses Google Gemini /v1beta/models thinking boolean & limits and sends thinkingLevel on Gemini 4', async () => {
    const fetched = await fetchProviderModels({
      provider: 'gemini',
      apiKey: 'demo-gem-key',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            models: [
              {
                name: 'models/gemini-4-neon',
                displayName: 'Gemini 4 Neon',
                inputTokenLimit: 2_000_000,
                outputTokenLimit: 131_072,
                supportedGenerationMethods: ['generateContent'],
                thinking: true
              },
              {
                name: 'models/gemini-2.0-flash',
                displayName: 'Gemini 2.0 Flash',
                inputTokenLimit: 1_048_576,
                outputTokenLimit: 8_192,
                supportedGenerationMethods: ['generateContent'],
                thinking: false
              }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    });

    const neon = fetched.models.find((m) => m.id === 'gemini-4-neon');
    expect(neon).toMatchObject({
      maxContextWindow: 2_000_000,
      maxOutputTokens: 131_072,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
      defaultReasoningEffort: 'high'
    });
    const flash20 = fetched.models.find((m) => m.id === 'gemini-2.0-flash');
    expect(flash20?.thinkingSupport).toBe('none');

    // Gemini 4 sends thinkingConfig.thinkingLevel instead of legacy thinkingBudget
    const sentBodies: Array<Record<string, unknown>> = [];
    const adapter = new GeminiAdapter({
      auth: new ApiKeyAuth('demo-gem-key', { headerName: 'x-goog-api-key', prefix: '' }),
      fetchImpl: async (_url, init) => {
        sentBodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
        return createSseResponse([
          'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"ok"}]},"finishReason":"STOP"}]}\n\n'
        ]);
      }
    });
    const neonProfile: ModelProfile = {
      id: 'gemini-4-neon',
      displayName: 'Gemini 4 Neon',
      provider: 'gemini',
      dialect: 'gemini-native',
      maxContextWindow: 2_000_000,
      effectiveContextLimit: 256_000,
      maxOutputTokens: 131_072,
      capabilities: {
        tools: true,
        thinking: true,
        vision: true,
        promptCaching: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
        defaultReasoningEffort: 'high'
      }
    };

    await collectChunks(
      adapter.streamInference({
        model: neonProfile,
        messages: userMessage,
        tools: [],
        reasoningEffort: 'xhigh'
      })
    );
    const genCfg = sentBodies[0]?.generationConfig as Record<string, unknown> | undefined;
    expect(genCfg?.thinkingConfig).toEqual({
      thinkingLevel: 'XHIGH',
      includeThoughts: true
    });
  });

  it('parses OpenRouter, Ollama capability arrays, and guards anomalous output > context limits', async () => {
    const fetched = await fetchProviderModels({
      provider: 'openai-compat',
      apiKey: 'demo-or-key',
      baseUrl: 'https://openrouter.ai/api/v1',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'openai/gpt-5.4-mini',
                name: 'OpenAI GPT-5.4 Mini',
                context_length: 400_000,
                top_provider: { max_completion_tokens: 128_000 },
                supported_parameters: ['tools', 'reasoning'],
                reasoning: {
                  default_effort: 'medium',
                  default_enabled: true,
                  mandatory: false,
                  supported_efforts: ['high', 'medium', 'low', 'minimal']
                }
              },
              {
                id: 'x-ai/grok-4.6',
                name: 'Grok 4.6',
                context_length: 256_000,
                top_provider: { max_completion_tokens: 64_000 },
                supported_parameters: ['tools', 'reasoning'],
                reasoning: {
                  default_effort: 'high',
                  mandatory: true,
                  supported_efforts: ['xhigh', 'high', 'medium', 'low']
                }
              },
              {
                id: 'meta-llama/llama-4-scout',
                name: 'Llama 4 Scout',
                context_length: 131_072,
                supported_parameters: ['tools', 'temperature'],
                reasoning: null
              },
              {
                id: 'local/future-thinker',
                name: 'Local Future Thinker',
                context_length: 65_536,
                max_output_tokens: 393_216,
                capabilities: ['completion', 'tools', 'thinking']
              }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    });

    const gpt54 = fetched.models.find((m) => m.id === 'openai/gpt-5.4-mini');
    expect(gpt54).toMatchObject({
      maxContextWindow: 400_000,
      maxOutputTokens: 128_000,
      thinkingSupport: 'effort_levels',
      // Sorted canonically + 'none' prepended because mandatory === false
      supportedReasoningEfforts: ['none', 'minimal', 'low', 'medium', 'high'],
      defaultReasoningEffort: 'medium'
    });

    const grok = fetched.models.find((m) => m.id === 'x-ai/grok-4.6');
    expect(grok).toMatchObject({
      maxContextWindow: 256_000,
      maxOutputTokens: 64_000,
      thinkingSupport: 'effort_levels',
      // mandatory === true -> no 'none' injected, sorted canonically
      supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
      defaultReasoningEffort: 'high'
    });

    const llama = fetched.models.find((m) => m.id === 'meta-llama/llama-4-scout');
    expect(llama?.thinkingSupport).toBe('none');

    // Ollama capability array + anomalous max_output_tokens clamped safely below context_window
    const local = fetched.models.find((m) => m.id === 'local/future-thinker');
    expect(local?.thinkingSupport).toBe('effort_levels');
    expect(local?.supportedReasoningEfforts).toEqual(['low', 'medium', 'high']);
    expect(local?.maxContextWindow).toBe(65_536);
    expect(local?.maxOutputTokens).toBeLessThan(65_536);
  });
});

describe('@fugue/providers URL normalization, non-chat filtering, effort safety, and redaction', () => {
  const userMessage: CanonicalMessage[] = [
    {
      id: 'm_v027',
      role: 'user',
      turnIndex: 1,
      createdAt: 1,
      blocks: [{ type: 'text', text: 'Verify adapter wire contract.' }]
    }
  ];

  it('normalizes OpenAI-compatible and Gemini base URLs consistently across fetch and inference', () => {
    expect(normalizeOpenAICompatBaseUrl()).toBe('https://api.openai.com/v1');
    expect(normalizeOpenAICompatBaseUrl('https://api.deepseek.com')).toBe(
      'https://api.deepseek.com/v1'
    );
    expect(normalizeOpenAICompatBaseUrl('https://api.deepseek.com/v1/')).toBe(
      'https://api.deepseek.com/v1'
    );
    expect(normalizeOpenAICompatBaseUrl('https://api.deepseek.com/v1/chat/completions')).toBe(
      'https://api.deepseek.com/v1'
    );
    expect(normalizeOpenAICompatBaseUrl('https://api.deepseek.com/v1/models')).toBe(
      'https://api.deepseek.com/v1'
    );
    expect(normalizeOpenAICompatBaseUrl('https://open.bigmodel.cn/api/paas/v4/')).toBe(
      'https://open.bigmodel.cn/api/paas/v4'
    );

    expect(normalizeGeminiBaseUrl()).toBe('https://generativelanguage.googleapis.com/v1beta');
    expect(normalizeGeminiBaseUrl('https://generativelanguage.googleapis.com')).toBe(
      'https://generativelanguage.googleapis.com/v1beta'
    );
    expect(normalizeGeminiBaseUrl('https://generativelanguage.googleapis.com/v1beta/models')).toBe(
      'https://generativelanguage.googleapis.com/v1beta'
    );
    expect(normalizeGeminiBaseUrl('https://proxy.example.test/gemini/v1/')).toBe(
      'https://proxy.example.test/gemini/v1'
    );
  });

  it('filters non-chat OpenAI models, scopes 404 catalog fallback by providerId, and preserves 200K built-ins', async () => {
    const filtered = await fetchProviderModels({
      provider: 'openai-compat',
      providerId: 'openai',
      apiKey: 'demo-oai-filter-key',
      baseUrl: 'https://api.openai.com/v1/models',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            data: [
              { id: 'gpt-4.1' },
              { id: 'gpt-4o' },
              { id: 'text-embedding-3-large' },
              { id: 'tts-1-hd' },
              { id: 'whisper-1' },
              { id: 'dall-e-3' },
              { id: 'omni-moderation-latest' },
              { id: 'gpt-4o-realtime-preview' },
              { id: 'gpt-4o-audio-preview' },
              { id: 'gpt-image-1' },
              { id: 'babbage-002' },
              { id: 'davinci-002' },
              { id: 'gpt-4o-transcribe' }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    });

    expect(filtered.providerId).toBe('openai');
    expect(filtered.models.map((m) => m.id)).toEqual(['gpt-4.1', 'gpt-4o']);
    expect(filtered.models.find((m) => m.id === 'gpt-4.1')?.effectiveContextLimit).toBe(512_000);
    expect(filtered.models.every((m) => m.providerId === 'openai')).toBe(true);

    // 404 catalog fallback for DeepSeek must only return DeepSeek built-ins, never GPT-4.1/Qwen/GLM
    const dsCatalog = await fetchProviderModels({
      provider: 'openai-compat',
      providerId: 'deepseek',
      apiKey: 'demo-ds-404-key',
      baseUrl: 'https://api.deepseek.com',
      fetchImpl: async () => new Response('Not Found', { status: 404 })
    });
    expect(dsCatalog.source).toBe('catalog');
    expect(dsCatalog.providerId).toBe('deepseek');
    expect(dsCatalog.models.map((m) => m.id)).toEqual([
      'deepseek-chat',
      'deepseek-flash',
      'deepseek-reasoner',
      'deepseek-v4-pro'
    ]);
    expect(dsCatalog.models.find((m) => m.id === 'deepseek-flash')?.effectiveContextLimit).toBe(
      512_000
    );

    // Remote Anthropic response matching built-in 200K context window preserves 200K effectiveContextLimit
    const anthropic200k = await fetchProviderModels({
      provider: 'anthropic',
      apiKey: 'demo-ant-200k-key',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'claude-sonnet-4-5',
                display_name: 'Claude Sonnet 4.5',
                max_input_tokens: 200_000,
                max_tokens: 64_000
              }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    });
    expect(anthropic200k.models[0]?.effectiveContextLimit).toBe(200_000);
  });

  it('sends max_completion_tokens & omits temperature on OpenAI reasoning models and maps Qwen/GLM thinking dialects', async () => {
    const registry = new ModelRegistry();
    const sentBodies: Array<Record<string, unknown>> = [];
    const adapter = new OpenAICompatAdapter({
      auth: new ApiKeyAuth('demo-key'),
      fetchImpl: async (_url, init) => {
        sentBodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
        return createSseResponse([
          'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
          'data: [DONE]\n\n'
        ]);
      }
    });

    // OpenAI o3 -> max_completion_tokens, omits temperature when reasoning is active
    await collectChunks(
      adapter.streamInference({
        model: registry.get('o3')!,
        messages: userMessage,
        tools: [],
        temperature: 0.4,
        maxOutputTokens: 8_192,
        reasoningEffort: 'high'
      })
    );
    expect(sentBodies[0]?.max_completion_tokens).toBe(8_192);
    expect(sentBodies[0]?.max_tokens).toBeUndefined();
    expect(sentBodies[0]?.temperature).toBeUndefined();
    expect(sentBodies[0]?.reasoning_effort).toBe('high');

    // Qwen compatible -> enable_thinking + thinking_budget
    const qwenModel: ModelProfile = {
      ...registry.get('qwen3-coder-plus')!,
      capabilities: {
        ...registry.get('qwen3-coder-plus')!.capabilities,
        thinking: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['none', 'low', 'medium', 'high']
      }
    };
    await collectChunks(
      adapter.streamInference({
        model: qwenModel,
        messages: userMessage,
        tools: [],
        reasoningEffort: 'medium'
      })
    );
    expect(sentBodies[1]?.enable_thinking).toBe(true);
    expect(sentBodies[1]?.thinking_budget).toBe(8_192);
    expect(sentBodies[1]?.reasoning_effort).toBeUndefined();

    // GLM compatible -> thinking: { type: 'disabled' } for 'none'
    const glmModel: ModelProfile = {
      ...registry.get('glm-4.5')!,
      capabilities: {
        ...registry.get('glm-4.5')!.capabilities,
        thinking: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['none', 'low', 'medium', 'high']
      }
    };
    await collectChunks(
      adapter.streamInference({
        model: glmModel,
        messages: userMessage,
        tools: [],
        reasoningEffort: 'none'
      })
    );
    expect(sentBodies[2]?.thinking).toEqual({ type: 'disabled' });
    expect(sentBodies[2]?.reasoning_effort).toBeUndefined();
  });

  it('clamps legacy Anthropic budget_tokens safely under 32K maxOutputTokens and enables adaptive effort on Claude 4.6', async () => {
    const sentBodies: Array<Record<string, unknown>> = [];
    const sentUrls: string[] = [];
    const adapter = new AnthropicAdapter({
      auth: new ApiKeyAuth('demo-ant-key', { headerName: 'x-api-key', prefix: '' }),
      baseUrl: 'https://api.anthropic.com/v1/models',
      fetchImpl: async (url, init) => {
        sentUrls.push(url);
        sentBodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
        return createSseResponse(['data: {"type":"message_stop"}\n\n']);
      }
    });

    const opus41: ModelProfile = {
      id: 'claude-opus-4-1',
      displayName: 'Claude Opus 4.1',
      provider: 'anthropic',
      dialect: 'anthropic-messages',
      maxContextWindow: 200_000,
      effectiveContextLimit: 200_000,
      maxOutputTokens: 32_000,
      capabilities: {
        tools: true,
        thinking: true,
        vision: true,
        promptCaching: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'max']
      }
    };

    await collectChunks(
      adapter.streamInference({
        model: opus41,
        messages: userMessage,
        tools: [],
        maxOutputTokens: 4_096,
        reasoningEffort: 'max'
      })
    );
    expect(sentUrls[0]).toBe('https://api.anthropic.com/v1/messages');
    expect(sentBodies[0]?.thinking).toEqual({ type: 'enabled', budget_tokens: 30_976 });
    expect(sentBodies[0]?.max_tokens).toBe(32_000);

    // Claude 4.6 uses adaptive thinking with output_config.effort
    const sonnet46: ModelProfile = {
      id: 'claude-sonnet-4-6',
      displayName: 'Claude Sonnet 4.6',
      provider: 'anthropic',
      dialect: 'anthropic-messages',
      maxContextWindow: 200_000,
      effectiveContextLimit: 200_000,
      maxOutputTokens: 64_000,
      capabilities: {
        tools: true,
        thinking: true,
        vision: true,
        promptCaching: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max']
      }
    };
    await collectChunks(
      adapter.streamInference({
        model: sonnet46,
        messages: userMessage,
        tools: [],
        reasoningEffort: 'high'
      })
    );
    expect(sentBodies[1]?.thinking).toEqual({ type: 'adaptive' });
    expect(sentBodies[1]?.output_config).toEqual({ effort: 'high' });
  });

  it('never emits thinkingBudget: 0 on gemini-2.5-pro or Gemini 3/4 while enabling includeThoughts on default', async () => {
    const registry = new ModelRegistry();
    const sentBodies: Array<Record<string, unknown>> = [];
    const adapter = new GeminiAdapter({
      auth: new ApiKeyAuth('demo-gem-key', { headerName: 'x-goog-api-key', prefix: '' }),
      fetchImpl: async (_url, init) => {
        sentBodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
        return createSseResponse([
          'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"ok"}]},"finishReason":"STOP"}]}\n\n'
        ]);
      }
    });

    await collectChunks(
      adapter.streamInference({
        model: registry.get('gemini-2.5-pro')!,
        messages: userMessage,
        tools: [],
        reasoningEffort: 'none'
      })
    );
    expect(sentBodies[0]?.generationConfig).toEqual({
      thinkingConfig: { includeThoughts: true }
    });

    const gemini3Pro: ModelProfile = {
      id: 'gemini-3-pro',
      displayName: 'Gemini 3 Pro',
      provider: 'gemini',
      dialect: 'gemini-native',
      maxContextWindow: 1_048_576,
      effectiveContextLimit: 512_000,
      maxOutputTokens: 65_536,
      capabilities: {
        tools: true,
        thinking: true,
        vision: true,
        promptCaching: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high']
      }
    };
    await collectChunks(
      adapter.streamInference({
        model: gemini3Pro,
        messages: userMessage,
        tools: [],
        reasoningEffort: 'none'
      })
    );
    expect(sentBodies[1]?.generationConfig).toEqual({
      thinkingConfig: { includeThoughts: true }
    });

    // gemini-2.5-flash declaring 'none' can explicitly disable thinking with thinkingBudget: 0
    const gemini25Flash: ModelProfile = {
      ...registry.get('gemini-2.5-flash')!,
      capabilities: {
        ...registry.get('gemini-2.5-flash')!.capabilities,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['none', 'low', 'medium', 'high']
      }
    };
    await collectChunks(
      adapter.streamInference({
        model: gemini25Flash,
        messages: userMessage,
        tools: [],
        reasoningEffort: 'none'
      })
    );
    expect(sentBodies[2]?.generationConfig).toEqual({
      thinkingConfig: { includeThoughts: false, thinkingBudget: 0 }
    });
  });

  it('redacts masked and raw provider key fragments without corrupting unrelated identifiers', async () => {
    const sample =
      'Incorrect API key provided: sk-96b2f***********************31d8 for task-contracts and AIzaSyA1234567890abcdefg or Bearer eyJhbGciOiJIUzI1NiJ9.payload.';
    const redacted = redactKeyFragments(sample);
    expect(redacted).not.toContain('sk-96b2f');
    expect(redacted).not.toContain('31d8');
    expect(redacted).not.toContain('AIzaSyA');
    expect(redacted).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(redacted).toContain('task-contracts');
    expect(redacted).toContain('[REDACTED]');

    // OpenAICompatAdapter scrubs masked key fragments in HTTP 401 responses
    const adapter = new OpenAICompatAdapter({
      auth: new ApiKeyAuth('sk-demo-actual-key-1234567890'),
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            error: {
              message: 'Incorrect API key provided: sk-demo***********************7890.'
            }
          }),
          { status: 401, headers: { 'content-type': 'application/json' } }
        )
    });
    const registry = new ModelRegistry();
    try {
      await collectChunks(
        adapter.streamInference({
          model: registry.get('gpt-4.1')!,
          messages: userMessage,
          tools: []
        })
      );
      expect.unreachable('Expected ProviderHttpError');
    } catch (err) {
      expect(err).toBeInstanceOf(ProviderHttpError);
      if (err instanceof ProviderHttpError) {
        expect(err.message).not.toContain('sk-demo');
        expect(err.message).not.toContain('7890');
        expect(err.message).toContain('[REDACTED]');
        expect(err.providerBody).not.toContain('sk-demo');
      }
    }
  });

  it('filters non-chat Gemini models, enables none effort on gemini-2.5-flash/lite, and stamps thinkingMetadataSource provenance', async () => {
    const fetchedGemini = await fetchProviderModels({
      provider: 'gemini',
      providerId: 'gemini',
      apiKey: 'demo-gem-filter-key',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            models: [
              {
                name: 'models/gemini-4-neon',
                displayName: 'Gemini 4 Neon',
                inputTokenLimit: 2_000_000,
                outputTokenLimit: 131_072,
                supportedGenerationMethods: ['generateContent'],
                thinking: true
              },
              {
                name: 'models/gemini-2.5-flash',
                displayName: 'Gemini 2.5 Flash',
                inputTokenLimit: 1_048_576,
                outputTokenLimit: 65_536,
                supportedGenerationMethods: ['generateContent'],
                thinking: true
              },
              {
                name: 'models/gemini-2.5-flash-lite',
                displayName: 'Gemini 2.5 Flash-Lite',
                inputTokenLimit: 1_048_576,
                outputTokenLimit: 65_536,
                supportedGenerationMethods: ['generateContent'],
                thinking: true
              },
              {
                name: 'models/gemini-2.5-pro',
                displayName: 'Gemini 2.5 Pro',
                inputTokenLimit: 1_048_576,
                outputTokenLimit: 65_536,
                supportedGenerationMethods: ['generateContent'],
                thinking: true
              },
              {
                name: 'models/gemini-2.0-flash',
                displayName: 'Gemini 2.0 Flash',
                inputTokenLimit: 1_048_576,
                outputTokenLimit: 8_192,
                supportedGenerationMethods: ['generateContent'],
                thinking: false
              },
              // Non-chat Gemini models that must be excluded
              {
                name: 'models/gemini-nano-banana-2.1',
                supportedGenerationMethods: ['generateContent']
              },
              {
                name: 'models/gemini-3.1-flash-image',
                supportedGenerationMethods: ['generateContent']
              },
              {
                name: 'models/gemini-3.8-flash-tts',
                supportedGenerationMethods: ['generateContent']
              },
              {
                name: 'models/gemini-2.5-flash-native-audio-dialog',
                supportedGenerationMethods: ['generateContent']
              },
              {
                name: 'models/gemini-2.0-flash-live-001',
                supportedGenerationMethods: ['generateContent']
              },
              {
                name: 'models/gemini-robotics-er-1.5-preview',
                supportedGenerationMethods: ['generateContent']
              },
              {
                name: 'models/gemini-2.5-computer-use-preview',
                supportedGenerationMethods: ['generateContent']
              },
              {
                name: 'models/imagen-3.0-generate-002',
                supportedGenerationMethods: ['generateContent']
              },
              {
                name: 'models/lyria-realtime-exp',
                supportedGenerationMethods: ['generateContent']
              },
              {
                name: 'models/veo-3.0',
                supportedGenerationMethods: ['generateContent']
              },
              {
                name: 'models/aqa',
                supportedGenerationMethods: ['generateContent']
              },
              {
                name: 'models/gemini-embedding-001',
                supportedGenerationMethods: ['generateContent']
              }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    });

    expect(fetchedGemini.models.map((m) => m.id)).toEqual([
      'gemini-2.0-flash',
      'gemini-2.5-flash',
      'gemini-2.5-flash-lite',
      'gemini-2.5-pro',
      'gemini-4-neon'
    ]);

    const flash25 = fetchedGemini.models.find((m) => m.id === 'gemini-2.5-flash');
    expect(flash25?.supportedReasoningEfforts).toEqual(['none', 'low', 'medium', 'high']);
    expect(flash25?.thinkingMetadataSource).toBe('catalog');

    const flash25Lite = fetchedGemini.models.find((m) => m.id === 'gemini-2.5-flash-lite');
    expect(flash25Lite?.supportedReasoningEfforts).toEqual(['none', 'low', 'medium', 'high']);
    expect(flash25Lite?.thinkingMetadataSource).toBe('catalog');

    const pro25 = fetchedGemini.models.find((m) => m.id === 'gemini-2.5-pro');
    expect(pro25?.supportedReasoningEfforts).toEqual(['low', 'medium', 'high']);
    expect(pro25?.thinkingMetadataSource).toBe('catalog');

    const neon = fetchedGemini.models.find((m) => m.id === 'gemini-4-neon');
    expect(neon?.thinkingMetadataSource).toBe('catalog');

    const flash20 = fetchedGemini.models.find((m) => m.id === 'gemini-2.0-flash');
    expect(flash20?.thinkingSupport).toBe('none');
    expect(flash20?.thinkingMetadataSource).toBe('remote');

    // Verify builtin profile for gemini-2.5-flash matches directly via ModelRegistry
    const registry = new ModelRegistry();
    expect(registry.get('gemini-2.5-flash')?.capabilities.supportedReasoningEfforts).toEqual([
      'none',
      'low',
      'medium',
      'high'
    ]);
    expect(registry.get('gemini-2.5-pro')?.capabilities.supportedReasoningEfforts).toEqual([
      'low',
      'medium',
      'high'
    ]);

    // Verify explicit upstream effort tiers vs catalog fallback provenance on OpenAI-compat
    const fetchedOpenAICompat = await fetchProviderModels({
      provider: 'openai-compat',
      apiKey: 'demo-prov-key',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            data: [
              {
                id: 'deepseek-flash',
                context_window: 1_048_576,
                effort: { supported_levels: ['low', 'high', 'max'], default_level: 'high' }
              },
              {
                id: 'o3'
              }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    });
    expect(
      fetchedOpenAICompat.models.find((m) => m.id === 'deepseek-flash')?.thinkingMetadataSource
    ).toBe('remote');
    expect(fetchedOpenAICompat.models.find((m) => m.id === 'o3')?.thinkingMetadataSource).toBe(
      'catalog'
    );
  });

  it('sanitizes cross-provider replay across DeepSeek, Gemini 3/4, Anthropic, and OpenAI-compat including foreign thinking stripping and deterministic callIds', async () => {
    const registry = new ModelRegistry();
    const oddCallId = 'gemini.call:read/file#with-spaces-' + 'x'.repeat(60);
    const secondOddCallId = 'ds/tool.call:2';
    const validIdPattern = /^[a-zA-Z0-9_-]{1,64}$/;

    const mixedHistory: CanonicalMessage[] = [
      {
        id: 'u1',
        role: 'user',
        turnIndex: 1,
        createdAt: 1,
        blocks: [{ type: 'text', text: 'Inspect README and summarize' }]
      },
      // Turn produced by DeepSeek (openai-compat) with thinking + odd callId
      {
        id: 'a_ds',
        role: 'assistant',
        turnIndex: 1,
        createdAt: 2,
        originProvider: 'openai-compat',
        originModelId: 'deepseek-flash',
        blocks: [
          {
            type: 'thinking',
            thinking: 'DeepSeek internal reasoning chain',
            originProvider: 'openai-compat'
          },
          {
            type: 'tool_call',
            callId: secondOddCallId,
            toolName: 'read_file',
            args: { path: 'README.md' }
          }
        ]
      },
      {
        id: 't_ds',
        role: 'tool',
        turnIndex: 1,
        createdAt: 3,
        blocks: [
          {
            type: 'tool_result',
            callId: secondOddCallId,
            toolName: 'read_file',
            content: '# Fugue',
            isError: false
          }
        ]
      },
      // Turn produced by Anthropic with thinking-only foreign block + valid signature
      {
        id: 'a_claude_only_thinking',
        role: 'assistant',
        turnIndex: 1,
        createdAt: 4,
        originProvider: 'anthropic',
        originModelId: 'claude-sonnet-4-5',
        blocks: [
          {
            type: 'thinking',
            thinking: 'Claude-only reasoning block',
            originProvider: 'anthropic',
            providerOpaqueMeta: { signature: 'sig_claude_123' }
          }
        ]
      },
      // Turn produced by Gemini with native thoughtSignature + oversized odd callId
      {
        id: 'a_gem',
        role: 'assistant',
        turnIndex: 1,
        createdAt: 5,
        originProvider: 'gemini',
        originModelId: 'gemini-4-neon',
        blocks: [
          {
            type: 'thinking',
            thinking: 'Gemini internal thought',
            originProvider: 'gemini',
            providerOpaqueMeta: { thoughtSignature: 'gem_sig_real_999' }
          },
          {
            type: 'tool_call',
            callId: oddCallId,
            toolName: 'list_dir',
            args: { path: '.' }
          }
        ]
      },
      {
        id: 't_gem',
        role: 'tool',
        turnIndex: 1,
        createdAt: 6,
        blocks: [
          {
            type: 'tool_result',
            callId: oddCallId,
            toolName: 'list_dir',
            content: 'README.md',
            isError: false
          }
        ]
      }
    ];

    // 1. Replay into Gemini 4: strips DeepSeek & Claude thinking, keeps Gemini thoughtSignature,
    // attaches skip_thought_signature_validator on foreign DeepSeek functionCall, and pairs sanitized callIds.
    const geminiBodies: Array<Record<string, unknown>> = [];
    const geminiAdapter = new GeminiAdapter({
      auth: new ApiKeyAuth('demo-gem-replay', { headerName: 'x-goog-api-key', prefix: '' }),
      fetchImpl: async (_url, init) => {
        geminiBodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
        return createSseResponse([
          'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"done"}]},"finishReason":"STOP"}]}\n\n'
        ]);
      }
    });
    const gemini4Model: ModelProfile = {
      ...registry.get('gemini-2.5-pro')!,
      id: 'gemini-4-neon',
      displayName: 'Gemini 4 Neon'
    };
    await collectChunks(
      geminiAdapter.streamInference({
        model: gemini4Model,
        messages: mixedHistory,
        tools: []
      })
    );
    const geminiContents = (geminiBodies[0]?.contents ?? []) as Array<{
      role: string;
      parts: Array<Record<string, unknown>>;
    }>;
    const allGeminiParts = geminiContents.flatMap((c) => c.parts);
    const geminiThoughtParts = allGeminiParts.filter((p) => p.thought === true);
    expect(geminiThoughtParts).toHaveLength(1);
    expect(geminiThoughtParts[0]).toEqual({
      thought: true,
      text: 'Gemini internal thought',
      thoughtSignature: 'gem_sig_real_999'
    });
    const dsFnCallPart = allGeminiParts.find(
      (p) => (p.functionCall as Record<string, unknown> | undefined)?.name === 'read_file'
    );
    expect(dsFnCallPart?.thoughtSignature).toBe('skip_thought_signature_validator');
    const dsFnCallId = (dsFnCallPart?.functionCall as Record<string, unknown>)?.id as string;
    const dsFnRespPart = allGeminiParts.find(
      (p) => (p.functionResponse as Record<string, unknown> | undefined)?.name === 'read_file'
    );
    expect(dsFnCallId).toMatch(validIdPattern);
    expect((dsFnRespPart?.functionResponse as Record<string, unknown>)?.id).toBe(dsFnCallId);

    // 2. Replay into Anthropic Claude: strips DeepSeek & Gemini thinking, preserves Anthropic thinking w/ signature,
    // drops empty thinking-only foreign turns, and sanitizes all tool_use / tool_result IDs deterministically.
    const anthropicBodies: Array<Record<string, unknown>> = [];
    const anthropicAdapter = new AnthropicAdapter({
      auth: new ApiKeyAuth('demo-ant-replay', { headerName: 'x-api-key', prefix: '' }),
      fetchImpl: async (_url, init) => {
        anthropicBodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
        return createSseResponse(['data: {"type":"message_stop"}\n\n']);
      }
    });
    await collectChunks(
      anthropicAdapter.streamInference({
        model: registry.get('claude-sonnet-4-5')!,
        messages: mixedHistory,
        tools: []
      })
    );
    const antMessages = (anthropicBodies[0]?.messages ?? []) as Array<{
      role: string;
      content: Array<Record<string, unknown>>;
    }>;
    const antBlocks = antMessages.flatMap((m) => m.content);
    const antThinking = antBlocks.filter((b) => b.type === 'thinking');
    expect(antThinking).toEqual([
      {
        type: 'thinking',
        thinking: 'Claude-only reasoning block',
        signature: 'sig_claude_123'
      }
    ]);
    const antToolUses = antBlocks.filter((b) => b.type === 'tool_use');
    const antToolResults = antBlocks.filter((b) => b.type === 'tool_result');
    expect(antToolUses).toHaveLength(2);
    expect(antToolResults).toHaveLength(2);
    for (let idx = 0; idx < antToolUses.length; idx += 1) {
      const useId = antToolUses[idx]?.id as string;
      const resId = antToolResults[idx]?.tool_use_id as string;
      expect(useId).toMatch(validIdPattern);
      expect(resId).toBe(useId);
    }

    // 3. Replay into OpenAI-Compat (DeepSeek): round-trips DeepSeek subturn reasoning_content ONLY,
    // never injects Claude/Gemini thinking chains, drops thinking-only foreign Claude turn, and sanitizes callIds.
    const openaiBodies: Array<Record<string, unknown>> = [];
    const openaiAdapter = new OpenAICompatAdapter({
      auth: new ApiKeyAuth('demo-oai-replay'),
      fetchImpl: async (_url, init) => {
        openaiBodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
        return createSseResponse([
          'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
          'data: [DONE]\n\n'
        ]);
      }
    });
    await collectChunks(
      openaiAdapter.streamInference({
        model: registry.get('deepseek-flash')!,
        messages: mixedHistory,
        tools: []
      })
    );
    const oaiMessages = (openaiBodies[0]?.messages ?? []) as Array<Record<string, unknown>>;
    // Foreign Claude thinking-only assistant turn must be dropped completely
    const serializedOai = JSON.stringify(oaiMessages);
    expect(serializedOai).not.toContain('Claude-only reasoning block');
    expect(serializedOai).not.toContain('Gemini internal thought');
    // DeepSeek turn retains its own reasoning_content, while Gemini turn does NOT get reasoning_content
    const dsAssistantMsg = oaiMessages.find(
      (m) =>
        m.role === 'assistant' &&
        Array.isArray(m.tool_calls) &&
        ((m.tool_calls[0] as Record<string, unknown>).function as Record<string, unknown>).name ===
          'read_file'
    );
    const gemAssistantMsg = oaiMessages.find(
      (m) =>
        m.role === 'assistant' &&
        Array.isArray(m.tool_calls) &&
        ((m.tool_calls[0] as Record<string, unknown>).function as Record<string, unknown>).name ===
          'list_dir'
    );
    expect(dsAssistantMsg?.reasoning_content).toBe('DeepSeek internal reasoning chain');
    expect(gemAssistantMsg?.reasoning_content).toBeUndefined();
    const oaiGemCallId = ((gemAssistantMsg?.tool_calls as Array<Record<string, unknown>>)[0]?.id ??
      '') as string;
    const oaiGemToolMsg = oaiMessages.find(
      (m) => m.role === 'tool' && m.content === 'README.md'
    );
    expect(oaiGemCallId).toMatch(validIdPattern);
    expect(oaiGemToolMsg?.tool_call_id).toBe(oaiGemCallId);
  });

  it('readSseEvents cancels immediately on AbortSignal and times out cleanly on a stalled stream', async () => {
    // 1. Immediate cancellation on AbortSignal + underlying stream cancel() called
    let abortedStreamCancelled = false;
    const encoder = new TextEncoder();
    const abortableStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"chunk":1}\n\n'));
      },
      cancel() {
        abortedStreamCancelled = true;
      }
    });

    const abortController = new AbortController();
    const receivedBeforeAbort: string[] = [];
    let abortCaught: unknown;
    try {
      for await (const ev of readSseEvents(abortableStream, {
        signal: abortController.signal,
        idleTimeoutMs: 10_000
      })) {
        receivedBeforeAbort.push(ev.data);
        abortController.abort();
      }
    } catch (err) {
      abortCaught = err;
    }

    expect(receivedBeforeAbort).toEqual(['{"chunk":1}']);
    expect(abortCaught).toBeInstanceOf(Error);
    expect((abortCaught as Error).name).toBe('AbortError');
    expect(abortedStreamCancelled).toBe(true);

    // 2. Idle-chunk timeout aborts a stalled upstream stream cleanly and cancels reader
    let stalledStreamCancelled = false;
    const stalledStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode('data: {"chunk":"first"}\n\n'));
        // Never enqueue another chunk and never close -> simulates silent upstream hang
      },
      cancel() {
        stalledStreamCancelled = true;
      }
    });

    const receivedBeforeTimeout: string[] = [];
    let timeoutCaught: unknown;
    try {
      for await (const ev of readSseEvents(stalledStream, { idleTimeoutMs: 40 })) {
        receivedBeforeTimeout.push(ev.data);
      }
    } catch (err) {
      timeoutCaught = err;
    }

    expect(receivedBeforeTimeout).toEqual(['{"chunk":"first"}']);
    expect(timeoutCaught).toBeInstanceOf(Error);
    expect((timeoutCaught as Error).message).toMatch(/stalled.*40ms/i);
    expect(stalledStreamCancelled).toBe(true);
  });

  it('serializes canonical image blocks natively across OpenAI, Anthropic, and Gemini adapters (UX-03)', async () => {
    const imageMessage: CanonicalMessage = {
      id: 'u_img',
      role: 'user',
      turnIndex: 1,
      blocks: [
        { type: 'text', text: 'Describe this diagram.' },
        {
          type: 'image',
          mimeType: 'image/png',
          dataBase64: 'iVBORw0KGgoAAAANSUhEUg==',
          fileName: 'arch.png'
        }
      ],
      createdAt: 1
    };

    const openaiBodies: Array<Record<string, unknown>> = [];
    const openaiAdapter = new OpenAICompatAdapter({
      auth: new ApiKeyAuth('fixture-openai-key'),
      fetchImpl: async (_url, init) => {
        openaiBodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
        return createSseResponse([
          'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
          'data: [DONE]\n\n'
        ]);
      }
    });
    const registry = new ModelRegistry();
    await collectChunks(
      openaiAdapter.streamInference({
        model: registry.get('gpt-4o')!,
        messages: [imageMessage],
        tools: []
      })
    );
    const openaiMessages = openaiBodies[0]?.messages as Array<{ role: string; content: unknown }>;
    expect(openaiMessages[0]?.content).toEqual([
      { type: 'text', text: 'Describe this diagram.' },
      {
        type: 'image_url',
        image_url: { url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==' }
      }
    ]);

    const anthropicBodies: Array<Record<string, unknown>> = [];
    const anthropicAdapter = new AnthropicAdapter({
      auth: new ApiKeyAuth('fixture-ant-key', { headerName: 'x-api-key', prefix: '' }),
      fetchImpl: async (_url, init) => {
        anthropicBodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
        return createSseResponse([
          'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n'
        ]);
      }
    });
    await collectChunks(
      anthropicAdapter.streamInference({
        model: registry.get('claude-sonnet-4-5')!,
        messages: [imageMessage],
        tools: []
      })
    );
    const antMessages = anthropicBodies[0]?.messages as Array<{ role: string; content: unknown }>;
    expect(antMessages[0]?.content).toEqual([
      { type: 'text', text: 'Describe this diagram.' },
      {
        type: 'image',
        source: {
          type: 'base64',
          media_type: 'image/png',
          data: 'iVBORw0KGgoAAAANSUhEUg=='
        }
      }
    ]);

    const geminiBodies: Array<Record<string, unknown>> = [];
    const geminiAdapter = new GeminiAdapter({
      auth: new ApiKeyAuth('fixture-gem-key', { headerName: 'x-goog-api-key', prefix: '' }),
      fetchImpl: async (_url, init) => {
        geminiBodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
        return createSseResponse([
          'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"ok"}]},"finishReason":"STOP"}]}\n\n'
        ]);
      }
    });
    await collectChunks(
      geminiAdapter.streamInference({
        model: registry.get('gemini-2.5-pro')!,
        messages: [imageMessage],
        tools: []
      })
    );
    const gemContents = geminiBodies[0]?.contents as Array<{ role: string; parts: unknown }>;
    expect(gemContents[0]?.parts).toEqual([
      { text: 'Describe this diagram.' },
      {
        inlineData: {
          mimeType: 'image/png',
          data: 'iVBORw0KGgoAAAANSUhEUg=='
        }
      }
    ]);
  });

  it('rejects HTTP 200 HTML gateway errors and flags premature EOF as interrupted across adapters (P1-14)', async () => {
    const registry = new ModelRegistry();
    const baseMsg: CanonicalMessage[] = [
      { id: 'u1', role: 'user', turnIndex: 1, blocks: [{ type: 'text', text: 'hi' }], createdAt: 1 }
    ];

    // 1. OpenAI: HTTP 200 text/html rejected as ProviderHttpError
    const openaiHtml = new OpenAICompatAdapter({
      auth: new ApiKeyAuth('fixture-key'),
      fetchImpl: async () =>
        new Response('<!DOCTYPE html><html><body>502 Bad Gateway</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' }
        })
    });
    await expect(
      collectChunks(
        openaiHtml.streamInference({ model: registry.get('gpt-4o')!, messages: baseMsg, tools: [] })
      )
    ).rejects.toThrow(ProviderHttpError);

    // 2. OpenAI: HTTP 200 disguised HTML body under text/event-stream also rejected
    const openaiDisguisedHtml = new OpenAICompatAdapter({
      auth: new ApiKeyAuth('fixture-key'),
      fetchImpl: async () =>
        createSseResponse(['<!DOCTYPE html><html><body>Gateway Login</body></html>'])
    });
    await expect(
      collectChunks(
        openaiDisguisedHtml.streamInference({
          model: registry.get('gpt-4o')!,
          messages: baseMsg,
          tools: []
        })
      )
    ).rejects.toThrow(ProviderHttpError);

    // 3. OpenAI: Premature EOF without [DONE] or finish_reason yields stopReason: 'interrupted'
    const openaiTruncated = new OpenAICompatAdapter({
      auth: new ApiKeyAuth('fixture-key'),
      fetchImpl: async () =>
        createSseResponse([
          'data: {"choices":[{"index":0,"delta":{"content":"Halfway answer"},"finish_reason":null}]}\n\n'
        ])
    });
    const openaiChunks = await collectChunks(
      openaiTruncated.streamInference({
        model: registry.get('gpt-4o')!,
        messages: baseMsg,
        tools: []
      })
    );
    const openaiDone = openaiChunks.at(-1);
    expect(openaiDone?.type).toBe('done');
    if (openaiDone?.type === 'done') {
      expect(openaiDone.stopReason).toBe('interrupted');
      expect(openaiDone.error).toContain('[DONE]');
    }

    // 4. Anthropic: Premature EOF without message_stop yields stopReason: 'interrupted'
    const antTruncated = new AnthropicAdapter({
      auth: new ApiKeyAuth('fixture-ant-key', { headerName: 'x-api-key', prefix: '' }),
      fetchImpl: async () =>
        createSseResponse([
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Cut off"}}\n\n'
        ])
    });
    const antChunks = await collectChunks(
      antTruncated.streamInference({
        model: registry.get('claude-sonnet-4-5')!,
        messages: baseMsg,
        tools: []
      })
    );
    const antDone = antChunks.at(-1);
    expect(antDone?.type).toBe('done');
    if (antDone?.type === 'done') {
      expect(antDone.stopReason).toBe('interrupted');
      expect(antDone.error).toContain('message_stop');
    }

    // 5. Gemini: Premature EOF without finishReason yields stopReason: 'interrupted'
    const gemTruncated = new GeminiAdapter({
      auth: new ApiKeyAuth('fixture-gem-key', { headerName: 'x-goog-api-key', prefix: '' }),
      fetchImpl: async () =>
        createSseResponse([
          'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"Cut off"}]}}]}\n\n'
        ])
    });
    const gemChunks = await collectChunks(
      gemTruncated.streamInference({
        model: registry.get('gemini-2.5-pro')!,
        messages: baseMsg,
        tools: []
      })
    );
    const gemDone = gemChunks.at(-1);
    expect(gemDone?.type).toBe('done');
    if (gemDone?.type === 'done') {
      expect(gemDone.stopReason).toBe('interrupted');
      expect(gemDone.error).toContain('finishReason');
    }
  });

  it('generates collision-free UUID-backed fallback tool call IDs in GeminiAdapter (P1-11)', async () => {
    const registry = new ModelRegistry();
    const adapter = new GeminiAdapter({
      auth: new ApiKeyAuth('fixture-gem-key', { headerName: 'x-goog-api-key', prefix: '' }),
      fetchImpl: async () =>
        createSseResponse([
          'data: {"candidates":[{"content":{"role":"model","parts":[{"functionCall":{"name":"read_file","args":{"path":"a.ts"}}}]},"finishReason":"STOP"}]}\n\n'
        ])
    });
    const req: InferenceRequest = {
      model: registry.get('gemini-2.5-pro')!,
      messages: [
        { id: 'u1', role: 'user', turnIndex: 1, blocks: [{ type: 'text', text: 'read' }], createdAt: 1 }
      ],
      tools: []
    };

    const run1 = await collectChunks(adapter.streamInference(req));
    const run2 = await collectChunks(adapter.streamInference(req));
    const call1 = run1.find((c) => c.type === 'tool_call_start');
    const call2 = run2.find((c) => c.type === 'tool_call_start');

    expect(call1?.type).toBe('tool_call_start');
    expect(call2?.type).toBe('tool_call_start');
    if (call1?.type === 'tool_call_start' && call2?.type === 'tool_call_start') {
      expect(call1.callId).toMatch(/^gemini_call_[0-9a-f]{8}_0$/);
      expect(call2.callId).toMatch(/^gemini_call_[0-9a-f]{8}_0$/);
      expect(call1.callId).not.toBe(call2.callId);
    }
  });

  it('isolates custom endpoints via composite (accountId, baseUrl, modelId) lookup in ModelRegistry (P1-16)', () => {
    const registry = new ModelRegistry();
    const official = registry.getScoped({
      accountId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      modelId: 'gpt-4o'
    });
    expect(official?.trustDomain).toBe('public_cloud');

    // Unregistered third-party relay sharing modelId 'gpt-4o' MUST NOT inherit official profile
    const unknownRelay = registry.getScoped({
      accountId: 'custom',
      baseUrl: 'https://relay.example.invalid/v1',
      modelId: 'gpt-4o'
    });
    expect(unknownRelay).toBeUndefined();

    // Explicitly registering a private local endpoint under 'gpt-4o' isolates cleanly without clobbering official OpenAI
    registry.registerScoped({
      id: 'gpt-4o',
      displayName: 'Local Enterprise Proxy GPT-4o',
      provider: 'openai-compat',
      providerId: 'enterprise-local',
      dialect: 'openai-standard',
      baseUrl: 'http://127.0.0.1:8080/v1',
      maxContextWindow: 128_000,
      effectiveContextLimit: 100_000,
      maxOutputTokens: 16_384,
      capabilities: { tools: true, thinking: false, vision: true, promptCaching: false },
      trustDomain: 'private_local'
    });

    const localScoped = registry.getScoped({
      accountId: 'enterprise-local',
      baseUrl: 'http://127.0.0.1:8080/v1/',
      modelId: 'gpt-4o'
    });
    expect(localScoped?.trustDomain).toBe('private_local');
    expect(localScoped?.effectiveContextLimit).toBe(100_000);

    // Official OpenAI gpt-4o remains intact and unaffected
    const officialAfter = registry.getScoped({
      accountId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      modelId: 'gpt-4o'
    });
    expect(officialAfter?.trustDomain).toBe('public_cloud');
    expect(officialAfter?.effectiveContextLimit).toBe(128_000);
  });

  it('repairs orphan tool_calls and coalesces consecutive user turns across OpenAI, Anthropic, and Gemini adapters', async () => {
    const registry = new ModelRegistry();
    const corruptedHistory: CanonicalMessage[] = [
      {
        id: 'u_init',
        role: 'user',
        turnIndex: 1,
        createdAt: 100,
        blocks: [{ type: 'text', text: 'Inspect workspace' }]
      },
      {
        id: 'a_orphan',
        role: 'assistant',
        turnIndex: 1,
        createdAt: 200,
        originProvider: 'openai-compat',
        blocks: [
          {
            type: 'thinking',
            thinking: 'Old reasoning before restart',
            originProvider: 'openai-compat'
          },
          {
            type: 'tool_call',
            callId: 'call_orphan_restart_1',
            toolName: 'run_shell',
            args: { command: 'git status' }
          }
        ]
      },
      {
        id: 'u_continue_1',
        role: 'user',
        turnIndex: 2,
        createdAt: 300,
        blocks: [{ type: 'text', text: '继续' }]
      },
      {
        id: 'u_continue_2',
        role: 'user',
        turnIndex: 3,
        createdAt: 400,
        blocks: [{ type: 'text', text: '继续' }]
      }
    ];

    // 1. OpenAI-compat (DeepSeek dialect): injects synthetic tool message AND coalesces consecutive user turns
    const openaiBodies: Array<Record<string, unknown>> = [];
    const openaiAdapter = new OpenAICompatAdapter({
      auth: new ApiKeyAuth('fixture-oai-key'),
      fetchImpl: async (_url, init) => {
        openaiBodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
        return createSseResponse([
          'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
          'data: [DONE]\n\n'
        ]);
      }
    });
    await collectChunks(
      openaiAdapter.streamInference({
        model: registry.get('deepseek-flash')!,
        messages: corruptedHistory,
        tools: []
      })
    );
    const oaiMessages = (openaiBodies[0]?.messages ?? []) as Array<Record<string, unknown>>;
    expect(oaiMessages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'user']);
    expect(oaiMessages[1]?.reasoning_content).toBeUndefined();
    expect(oaiMessages[2]).toEqual({
      role: 'tool',
      tool_call_id: 'call_orphan_restart_1',
      content: PROVIDER_TOOL_INTERRUPTED_NOTICE
    });
    expect(oaiMessages[3]).toEqual({
      role: 'user',
      content: '继续\n\n继续'
    });

    // 1b. OpenAI-compat multimodal + text consecutive user coalescing
    const multimodalBodies: Array<Record<string, unknown>> = [];
    const multimodalAdapter = new OpenAICompatAdapter({
      auth: new ApiKeyAuth('fixture-oai-key'),
      fetchImpl: async (_url, init) => {
        multimodalBodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
        return createSseResponse([
          'data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\n',
          'data: [DONE]\n\n'
        ]);
      }
    });
    await collectChunks(
      multimodalAdapter.streamInference({
        model: registry.get('gpt-4o')!,
        messages: [
          {
            id: 'u_text_first',
            role: 'user',
            turnIndex: 1,
            createdAt: 1,
            blocks: [{ type: 'text', text: 'First context' }]
          },
          {
            id: 'u_img_second',
            role: 'user',
            turnIndex: 2,
            createdAt: 2,
            blocks: [
              { type: 'text', text: 'See screenshot' },
              { type: 'image', mimeType: 'image/png', dataBase64: 'AAAA' }
            ]
          },
          {
            id: 'u_text_third',
            role: 'user',
            turnIndex: 3,
            createdAt: 3,
            blocks: [{ type: 'text', text: '继续' }]
          }
        ],
        tools: []
      })
    );
    const mmMessages = (multimodalBodies[0]?.messages ?? []) as Array<Record<string, unknown>>;
    expect(mmMessages).toHaveLength(1);
    expect(mmMessages[0]?.role).toBe('user');
    expect(mmMessages[0]?.content).toEqual([
      { type: 'text', text: 'First context' },
      { type: 'text', text: 'See screenshot' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } },
      { type: 'text', text: '继续' }
    ]);

    // 2. Anthropic: strictly alternating user/assistant/user with tool_result BEFORE coalesced user texts
    const anthropicBodies: Array<Record<string, unknown>> = [];
    const anthropicAdapter = new AnthropicAdapter({
      auth: new ApiKeyAuth('fixture-ant-key', { headerName: 'x-api-key', prefix: '' }),
      fetchImpl: async (_url, init) => {
        anthropicBodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
        return createSseResponse([
          'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":10,"output_tokens":1}}}\n\n',
          'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ok"}}\n\n',
          'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}\n\n',
          'event: message_stop\ndata: {"type":"message_stop"}\n\n'
        ]);
      }
    });
    await collectChunks(
      anthropicAdapter.streamInference({
        model: registry.get('claude-sonnet-4-5')!,
        messages: corruptedHistory,
        tools: []
      })
    );
    const antMessages = (anthropicBodies[0]?.messages ?? []) as Array<{
      role: string;
      content: Array<Record<string, unknown>>;
    }>;
    expect(antMessages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
    expect(antMessages[2]?.content).toEqual([
      {
        type: 'tool_result',
        tool_use_id: 'call_orphan_restart_1',
        content: PROVIDER_TOOL_INTERRUPTED_NOTICE,
        is_error: true
      },
      { type: 'text', text: '继续' },
      { type: 'text', text: '继续' }
    ]);

    // 3. Gemini: strictly alternating user/model/user with functionResponse BEFORE coalesced user texts
    const geminiBodies: Array<Record<string, unknown>> = [];
    const geminiAdapter = new GeminiAdapter({
      auth: new ApiKeyAuth('fixture-gem-key', { headerName: 'x-goog-api-key', prefix: '' }),
      fetchImpl: async (_url, init) => {
        geminiBodies.push(JSON.parse(init?.body ?? '{}') as Record<string, unknown>);
        return createSseResponse([
          'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"ok"}]},"finishReason":"STOP"}]}\n\n'
        ]);
      }
    });
    await collectChunks(
      geminiAdapter.streamInference({
        model: registry.get('gemini-2.5-pro')!,
        messages: corruptedHistory,
        tools: []
      })
    );
    const gemContents = (geminiBodies[0]?.contents ?? []) as Array<{
      role: string;
      parts: Array<Record<string, unknown>>;
    }>;
    expect(gemContents.map((c) => c.role)).toEqual(['user', 'model', 'user']);
    expect(gemContents[2]?.parts).toEqual([
      {
        functionResponse: {
          id: 'call_orphan_restart_1',
          name: 'run_shell',
          response: { error: PROVIDER_TOOL_INTERRUPTED_NOTICE }
        }
      },
      { text: '继续' },
      { text: '继续' }
    ]);

    // 4. Partial tool execution helper never mutates caller's tool message
    const originalToolMsg: CanonicalMessage = {
      id: 't_part',
      role: 'tool',
      turnIndex: 1,
      createdAt: 210,
      blocks: [
        {
          type: 'tool_result',
          callId: 'c_done',
          toolName: 'read_file',
          content: 'file contents',
          isError: false
        }
      ]
    };
    const partialRepaired = repairUnpairedToolCallsForProvider([
      corruptedHistory[0]!,
      {
        id: 'a_two_calls',
        role: 'assistant',
        turnIndex: 1,
        createdAt: 200,
        blocks: [
          { type: 'tool_call', callId: 'c_done', toolName: 'read_file', args: { path: 'a.ts' } },
          { type: 'tool_call', callId: 'c_lost', toolName: 'run_shell', args: { command: 'pwd' } }
        ]
      },
      originalToolMsg,
      corruptedHistory[2]!
    ]);
    expect(originalToolMsg.blocks).toHaveLength(1);
    expect(partialRepaired.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'user']);
    expect(partialRepaired[2]?.blocks).toHaveLength(2);
    expect(partialRepaired[2]?.blocks[1]).toEqual({
      type: 'tool_result',
      callId: 'c_lost',
      toolName: 'run_shell',
      content: PROVIDER_TOOL_INTERRUPTED_NOTICE,
      isError: true
    });
  });
});
