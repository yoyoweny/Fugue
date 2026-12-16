import type { CanonicalMessage, ContentBlock, ToolDefinition } from '@fugue/protocol';

export const DEFAULT_TOKEN_ALPHA = 1.05;
export const DEFAULT_TOKEN_SMOOTHING = 0.7;
const DEFAULT_MIN_ALPHA = 0.1;
const DEFAULT_MAX_ALPHA = 10.0;

const SYSTEM_PROMPT_OVERHEAD_TOKENS = 4;
const MESSAGE_OVERHEAD_TOKENS = 4;
const TOOL_DEFINITION_OVERHEAD_TOKENS = 12;
const TOOL_BLOCK_OVERHEAD_TOKENS = 8;
/** Fixed conservative token estimate per canonical multimodal image block (independent of base64 byte length). */
export const DEFAULT_IMAGE_BLOCK_TOKENS = 800;

export interface TokenEstimatorOptions {
  /** Initial EMA calibration multiplier (default: 1.05). */
  initialAlpha?: number;
  /** Weight applied to newest actual/raw ratio in EMA (default: 0.7). */
  smoothingFactor?: number;
  /** Safety lower bound for calibrated alpha (default: 0.1). */
  minAlpha?: number;
  /** Safety upper bound for calibrated alpha (default: 10.0). */
  maxAlpha?: number;
}

function isCjkOrFullwidth(code: number): boolean {
  return (
    (code >= 0x3000 && code <= 0x30ff) || // CJK symbols, Hiragana, Katakana
    (code >= 0x3400 && code <= 0x4dbf) || // CJK Unified Ideographs Extension A
    (code >= 0x4e00 && code <= 0x9fff) || // CJK Unified Ideographs
    (code >= 0xac00 && code <= 0xd7af) || // Hangul Syllables
    (code >= 0xf900 && code <= 0xfaff) || // CJK Compatibility Ideographs
    (code >= 0xff00 && code <= 0xffef) // Halfwidth and Fullwidth Forms
  );
}

function isAsciiAlphanumeric(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) || // 0-9
    (code >= 0x41 && code <= 0x5a) || // A-Z
    (code >= 0x61 && code <= 0x7a) // a-z
  );
}

function safeJsonStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return String(value);
  }
}

/**
 * Zero-vocab, microsecond-level token estimator with per-session
 * Exponential Moving Average (EMA) calibration against provider-reported usage.
 */
export class DynamicTokenEstimator {
  private _alpha: number;
  private readonly initialAlpha: number;
  private readonly smoothingFactor: number;
  private readonly minAlpha: number;
  private readonly maxAlpha: number;

  constructor(options: TokenEstimatorOptions = {}) {
    this.initialAlpha = options.initialAlpha ?? DEFAULT_TOKEN_ALPHA;
    this.smoothingFactor = options.smoothingFactor ?? DEFAULT_TOKEN_SMOOTHING;
    this.minAlpha = options.minAlpha ?? DEFAULT_MIN_ALPHA;
    this.maxAlpha = options.maxAlpha ?? DEFAULT_MAX_ALPHA;

    if (!Number.isFinite(this.initialAlpha) || this.initialAlpha <= 0) {
      throw new RangeError(`initialAlpha must be a positive finite number, got ${this.initialAlpha}`);
    }
    if (!Number.isFinite(this.smoothingFactor) || this.smoothingFactor <= 0 || this.smoothingFactor > 1) {
      throw new RangeError(`smoothingFactor must be in (0, 1], got ${this.smoothingFactor}`);
    }
    this._alpha = this.clampAlpha(this.initialAlpha);
  }

  get alpha(): number {
    return this._alpha;
  }

  reset(alpha?: number): void {
    const target = alpha ?? this.initialAlpha;
    if (!Number.isFinite(target) || target <= 0) {
      throw new RangeError(`alpha must be a positive finite number, got ${target}`);
    }
    this._alpha = this.clampAlpha(target);
  }

  /**
   * Single-pass byte/CJK classification heuristic returning uncalibrated raw token estimate.
   */
  estimateRaw(text: string): number {
    if (text.length === 0) {
      return 0;
    }

    let weighted = 0;
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);

      // Handle UTF-16 surrogate pairs (e.g. astral CJK / emoji)
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
        const next = text.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          weighted += 1.25;
          i += 1;
          continue;
        }
      }

      if (code <= 0x7f) {
        if (isAsciiAlphanumeric(code)) {
          weighted += 0.25;
        } else if (code === 0x0a || code === 0x0d) {
          weighted += 0.35;
        } else if (code === 0x20 || code === 0x09) {
          weighted += 0.15;
        } else {
          // ASCII code punctuation and operators tokenize denser than prose
          weighted += 0.55;
        }
      } else if (isCjkOrFullwidth(code)) {
        weighted += 0.85;
      } else {
        weighted += 0.6;
      }
    }

    return Math.max(1, Math.ceil(weighted));
  }

  /**
   * Calibrated token estimate for a single text string.
   */
  estimate(text: string): number {
    const raw = this.estimateRaw(text);
    return raw === 0 ? 0 : Math.ceil(raw * this._alpha);
  }

  /**
   * Updates EMA calibration factor:
   * alpha = 0.7 * (actualInputTokens / rawEstimate) + 0.3 * prevAlpha
   */
  calibrate(rawEstimate: number, actualInputTokens: number): number {
    if (
      !Number.isFinite(rawEstimate) ||
      !Number.isFinite(actualInputTokens) ||
      rawEstimate <= 0 ||
      actualInputTokens <= 0
    ) {
      return this._alpha;
    }

    const observedRatio = actualInputTokens / rawEstimate;
    const updated = this.smoothingFactor * observedRatio + (1 - this.smoothingFactor) * this._alpha;
    this._alpha = this.clampAlpha(updated);
    return this._alpha;
  }

  /**
   * Uncalibrated raw token estimate across system prompt, tool definitions, and canonical messages.
   */
  estimateMessagesRaw(
    messages: readonly CanonicalMessage[],
    systemPrompt?: string,
    tools?: readonly ToolDefinition[]
  ): number {
    let rawTotal = 0;

    if (systemPrompt && systemPrompt.length > 0) {
      rawTotal += SYSTEM_PROMPT_OVERHEAD_TOKENS + this.estimateRaw(systemPrompt);
    }

    if (tools && tools.length > 0) {
      for (const tool of tools) {
        rawTotal +=
          TOOL_DEFINITION_OVERHEAD_TOKENS +
          this.estimateRaw(tool.name) +
          this.estimateRaw(tool.description) +
          this.estimateRaw(safeJsonStringify(tool.inputSchema));
      }
    }

    for (const message of messages) {
      rawTotal += MESSAGE_OVERHEAD_TOKENS;
      for (const block of message.blocks) {
        rawTotal += this.estimateBlockRaw(block);
      }
    }

    return rawTotal;
  }

  /**
   * Calibrated token estimate across system prompt, tool definitions, and canonical messages.
   */
  estimateMessages(
    messages: readonly CanonicalMessage[],
    systemPrompt?: string,
    tools?: readonly ToolDefinition[]
  ): number {
    const rawTotal = this.estimateMessagesRaw(messages, systemPrompt, tools);
    return rawTotal === 0 ? 0 : Math.ceil(rawTotal * this._alpha);
  }

  private estimateBlockRaw(block: ContentBlock): number {
    switch (block.type) {
      case 'text':
        return this.estimateRaw(block.text);
      case 'thinking':
        return this.estimateRaw(block.thinking);
      case 'image':
        return DEFAULT_IMAGE_BLOCK_TOKENS;
      case 'tool_call': {
        const serializedArgs =
          block.rawArgumentsJson !== undefined
            ? block.rawArgumentsJson
            : safeJsonStringify(block.args);
        return (
          TOOL_BLOCK_OVERHEAD_TOKENS +
          this.estimateRaw(block.callId) +
          this.estimateRaw(block.toolName) +
          this.estimateRaw(serializedArgs)
        );
      }
      case 'tool_result':
        return (
          TOOL_BLOCK_OVERHEAD_TOKENS +
          this.estimateRaw(block.callId) +
          this.estimateRaw(block.toolName) +
          this.estimateRaw(block.content)
        );
    }
  }

  private clampAlpha(value: number): number {
    return Math.min(this.maxAlpha, Math.max(this.minAlpha, value));
  }
}
