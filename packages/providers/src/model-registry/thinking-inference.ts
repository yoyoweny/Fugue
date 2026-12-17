import {
  ALL_REASONING_EFFORTS,
  DEFAULT_REASONING_EFFORTS,
  resolveModelThinkingSupport,
  type ExplicitReasoningEffort,
  type ProviderDialect,
  type ProviderFamily,
  type ThinkingSupportMode
} from '@fugue/protocol';
import { BUILTIN_MODEL_PROFILES } from './builtin-profiles.js';

/**
 * Infers honest thinking capability metadata for a model ID when the upstream `/models`
 * endpoint does not publish a reasoning-tier schema. Built-in profiles take exact precedence;
 * unknown models default to `'none'` and can be explicitly overridden by the user.
 */
export function inferModelThinkingCapabilities(
  modelId: string,
  provider: ProviderFamily,
  _dialect?: ProviderDialect
): {
  thinking: boolean;
  thinkingSupport: ThinkingSupportMode;
  supportedReasoningEfforts?: ExplicitReasoningEffort[];
  defaultReasoningEffort?: ExplicitReasoningEffort;
} {
  const trimmed = modelId.trim();
  const preset = BUILTIN_MODEL_PROFILES.find((p) => p.id === trimmed);
  if (preset) {
    const resolved = resolveModelThinkingSupport(preset.capabilities);
    return {
      thinking: resolved.mode !== 'none',
      thinkingSupport: resolved.mode,
      ...(resolved.mode === 'effort_levels'
        ? { supportedReasoningEfforts: [...resolved.efforts] }
        : {}),
      ...(resolved.defaultEffort !== undefined
        ? { defaultReasoningEffort: resolved.defaultEffort }
        : {})
    };
  }

  const normalized = trimmed.toLowerCase();

  if (
    /(?:^|\/)(?:deepseek-reasoner|deepseek-r1|qwq|minimax-m[12])(?:[-._:]|$)/.test(normalized) ||
    /(?:^|[-/_])reasoner(?:$|[-._])/.test(normalized) ||
    /(?:^|\/)kimi-k2-thinking(?:[-._]|$)/.test(normalized)
  ) {
    return {
      thinking: true,
      thinkingSupport: 'always_on'
    };
  }

  if (provider === 'anthropic' || /(?:^|\/)claude/.test(normalized)) {
    if (
      /claude-(?:(?:opus|sonnet|haiku|fable|mythos)-)?(?:5|6|4[.-][6789])/.test(normalized)
    ) {
      return {
        thinking: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max']
      };
    }
    if (/claude-(?:3[.-]7|4|sonnet-4|opus-4|haiku-4)/.test(normalized)) {
      return {
        thinking: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: [...ALL_REASONING_EFFORTS]
      };
    }
    return { thinking: false, thinkingSupport: 'none' };
  }

  if (provider === 'gemini' || /(?:^|\/)gemini/.test(normalized)) {
    if (/gemini-4-(?:neon|hydrogen)/.test(normalized)) {
      return {
        thinking: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
        defaultReasoningEffort: 'high'
      };
    }
    if (/gemini-4(?:[-._]|$)/.test(normalized)) {
      return {
        thinking: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'medium', 'high'],
        defaultReasoningEffort: 'medium'
      };
    }
    if (/gemini-3[.-]1-flash-lite-image/.test(normalized)) {
      return {
        thinking: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['minimal', 'high'],
        defaultReasoningEffort: 'minimal'
      };
    }
    if (
      /gemini-(?:3[.-]6-flash|3[.-]5-flash-lite|3[.-]1-flash-lite|3-flash|robotics-er)/.test(
        normalized
      )
    ) {
      return {
        thinking: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['minimal', 'low', 'medium', 'high']
      };
    }
    if (/gemini-3-pro/.test(normalized)) {
      return {
        thinking: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['low', 'high'],
        defaultReasoningEffort: 'high'
      };
    }
    if (/gemini-2[.-]5-flash(?:-lite)?(?:[-._]|$)/.test(normalized)) {
      return {
        thinking: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: ['none', 'low', 'medium', 'high']
      };
    }
    if (/gemini-(?:2\.5|3|2\.0-flash-thinking)/.test(normalized)) {
      return {
        thinking: true,
        thinkingSupport: 'effort_levels',
        supportedReasoningEfforts: [...DEFAULT_REASONING_EFFORTS]
      };
    }
    return { thinking: false, thinkingSupport: 'none' };
  }

  if (/(?:^|\/)deepseek-(?:flash|v4)(?:[-._]|$)/.test(normalized)) {
    return {
      thinking: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['none', 'low', 'high', 'max'],
      defaultReasoningEffort: 'high'
    };
  }

  if (/(?:^|\/)gpt-6/.test(normalized) || /codex/.test(normalized)) {
    return {
      thinking: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh', 'max']
    };
  }
  if (/(?:^|\/)gpt-5(?:[-._]|$)/.test(normalized)) {
    return {
      thinking: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['minimal', 'low', 'medium', 'high'],
      defaultReasoningEffort: 'medium'
    };
  }
  if (/(?:^|\/)(?:o1|o3|o4)(?:[-._]|$)/.test(normalized)) {
    return {
      thinking: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: [...DEFAULT_REASONING_EFFORTS]
    };
  }

  if (/(?:^|\/)grok-4(?:[-._]|$)/.test(normalized)) {
    return {
      thinking: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh']
    };
  }
  if (/(?:^|\/)grok-3-mini(?:[-._]|$)/.test(normalized)) {
    return {
      thinking: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['low', 'high']
    };
  }

  if (/(?:^|\/)qwen3(?:[-._]|$)/.test(normalized) && !/instruct/.test(normalized)) {
    return {
      thinking: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: [...DEFAULT_REASONING_EFFORTS]
    };
  }

  if (/(?:^|\/)glm-5(?:[-._]|$)/.test(normalized)) {
    return {
      thinking: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['low', 'high', 'max'],
      defaultReasoningEffort: 'max'
    };
  }
  if (/(?:^|\/)glm-(?:4\.5|4\.6|4\.7|z1)/.test(normalized)) {
    return {
      thinking: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: [...DEFAULT_REASONING_EFFORTS]
    };
  }

  if (/(?:^|\/)kimi-k3(?:[-._]|$)/.test(normalized)) {
    return {
      thinking: true,
      thinkingSupport: 'effort_levels',
      supportedReasoningEfforts: ['low', 'high', 'max'],
      defaultReasoningEffort: 'max'
    };
  }

  if (/(?:^|[-/_])thinking(?:$|[-._])/.test(normalized)) {
    return {
      thinking: true,
      thinkingSupport: 'always_on'
    };
  }

  return { thinking: false, thinkingSupport: 'none' };
}
