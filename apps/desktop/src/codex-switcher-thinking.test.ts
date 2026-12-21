import React, { isValidElement, type ReactElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { AcpAgentDescriptor, ProviderModelConfigItem } from '@fugue/protocol';
import { EngineSwitcherRightPane } from './components/chat/composer/EngineSwitcherRightPane';
import { UnifiedEngineSwitcher } from './components/chat/composer/UnifiedEngineSwitcher';
import { getMessages } from './i18n';
import { resolveActiveThinkingCapability } from './state/helpers/model-capabilities';

type ElementProps = Record<string, unknown> & { children?: ReactNode };

function findByTestId(node: ReactNode, testId: string): ReactElement<ElementProps> | undefined {
  if (!node || typeof node === 'boolean' || typeof node === 'string' || typeof node === 'number') {
    return undefined;
  }
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findByTestId(child, testId);
      if (hit) return hit;
    }
    return undefined;
  }
  if (isValidElement<ElementProps>(node)) {
    if (node.props['data-testid'] === testId) return node;
    if (typeof node.type === 'function') {
      return findByTestId((node.type as (props: ElementProps) => ReactNode)(node.props), testId);
    }
    return findByTestId(node.props.children, testId);
  }
  return undefined;
}

function mountSwitcher(props: Parameters<typeof UnifiedEngineSwitcher>[0]) {
  const internals = (
    React as unknown as {
      __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE?: { H: unknown };
    }
  ).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const states: unknown[] = [];
  const refs: Array<{ current: unknown }> = [];
  const memos: Array<{ value: unknown; deps: readonly unknown[] | undefined }> = [];

  const renderTree = (overrideProps?: Partial<Parameters<typeof UnifiedEngineSwitcher>[0]>): ReactNode => {
    let stateIdx = 0;
    let refIdx = 0;
    let memoIdx = 0;
    let idIdx = 0;
    const prevH = internals!.H;
    internals!.H = {
      useState: (initial: unknown) => {
        const idx = stateIdx++;
        if (!(idx in states)) {
          states[idx] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
        }
        const setState = (next: unknown) => {
          states[idx] = typeof next === 'function' ? (next as (prev: unknown) => unknown)(states[idx]) : next;
        };
        return [states[idx], setState];
      },
      useRef: (initial: unknown) => {
        const idx = refIdx++;
        if (!(idx in refs)) refs[idx] = { current: initial };
        return refs[idx];
      },
      useId: () => `:codex-test-id-${idIdx++}:`,
      useMemo: (factory: () => unknown, deps: readonly unknown[] | undefined) => {
        const idx = memoIdx++;
        const prev = memos[idx];
        const sameDeps =
          prev &&
          deps &&
          prev.deps &&
          deps.length === prev.deps.length &&
          deps.every((d, i) => Object.is(d, prev.deps![i]));
        if (sameDeps) return prev.value;
        const value = factory();
        memos[idx] = { value, deps };
        return value;
      },
      useEffect: () => {}
    };
    try {
      return UnifiedEngineSwitcher({ ...props, ...overrideProps });
    } finally {
      internals!.H = prevH;
    }
  };

  return { renderTree };
}

const CODEX_DESC: AcpAgentDescriptor = {
  id: 'codex',
  presetId: 'codex',
  engineType: 'acp:codex',
  displayName: 'Codex',
  enabled: true,
  available: true,
  healthStatus: 'ready',
  command: 'codex',
  args: ['--acp'],
  defaultModel: 'gpt-6.3-astra',
  discoveredModels: [
    {
      modelId: 'gpt-6.3-astra',
      name: 'GPT-6.3-Astra',
      supportedReasoningEfforts: ['low', 'medium', 'high', 'xhigh'],
      defaultReasoningEffort: 'high'
    },
    {
      modelId: 'gpt-6.2-astra',
      name: 'GPT-6.2-Astra',
      supportedReasoningEfforts: ['low', 'high']
    },
    {
      modelId: 'gpt-fast-plain',
      name: 'GPT Fast Plain'
    }
  ],
  capabilities: {
    supportsInteractiveApproval: true,
    supportsSessionHistory: false,
    supportsMidRunModelSwitch: false,
    supportsTokenUsage: true
  }
};

const DIRECT_MODELS: ProviderModelConfigItem[] = [
  {
    modelId: 'gpt-5',
    displayName: 'GPT-5',
    provider: 'openai-compat',
    providerId: 'openai',
    dialect: 'openai-standard',
    enabled: true,
    maxContextWindow: 200_000,
    effectiveContextLimit: 128_000,
    maxOutputTokens: 16_384,
    trustDomain: 'public_cloud'
  }
];

describe('Model-first thinking capability & UnifiedEngineSwitcher Codex UX', () => {
  it('hides thinking controls whenever no concrete model is selected and derives exact per-model efforts once selected', () => {
    // 1. Generic aliases / empty model IDs MUST return mode: 'none'
    for (const bad of ['', '   ', 'acp:codex', 'codex', 'codex-default', 'bridge:codex']) {
      expect(
        resolveActiveThinkingCapability('acp:codex', bad, [], [], [CODEX_DESC])
      ).toEqual({ mode: 'none', efforts: [] });
      expect(
        resolveActiveThinkingCapability('bridge:codex', bad, [], [], [CODEX_DESC])
      ).toEqual({ mode: 'none', efforts: [] });
    }

    // 2. Concrete Codex model uses exact discovered supportedReasoningEfforts & defaultReasoningEffort
    expect(
      resolveActiveThinkingCapability('acp:codex', 'gpt-6.3-astra', [], [], [CODEX_DESC])
    ).toEqual({
      mode: 'effort_levels',
      efforts: ['low', 'medium', 'high', 'xhigh'],
      defaultEffort: 'high'
    });
    expect(
      resolveActiveThinkingCapability('acp:codex', 'gpt-6.2-astra', [], [], [CODEX_DESC])
    ).toEqual({
      mode: 'effort_levels',
      efforts: ['low', 'high']
    });

    // 3. Discovered model without reasoning support returns mode: 'none' (no fake picker)
    expect(
      resolveActiveThinkingCapability('acp:codex', 'gpt-fast-plain', [], [], [CODEX_DESC])
    ).toEqual({ mode: 'none', efforts: [] });

    // 4. ACP engine with thought_level configOptions respects model-first rule
    const dshDesc: AcpAgentDescriptor = {
      ...CODEX_DESC,
      id: 'dsh',
      presetId: 'dsh',
      engineType: 'acp:dsh',
      displayName: 'DSH',
      discoveredModels: [{ modelId: 'deepseek-v3.2', name: 'DeepSeek V3.2' }],
      discoveredConfigOptions: [
        {
          id: 'thought_level',
          name: 'Reasoning',
          category: 'thought_level',
          currentValue: 'medium',
          options: [
            { value: 'low', name: 'Low' },
            { value: 'medium', name: 'Medium' },
            { value: 'high', name: 'High' }
          ]
        }
      ]
    };
    expect(resolveActiveThinkingCapability('acp:dsh', 'acp:dsh', [], [], [dshDesc])).toEqual({
      mode: 'none',
      efforts: []
    });
    expect(resolveActiveThinkingCapability('acp:dsh', 'deepseek-v3.2', [], [], [dshDesc])).toEqual({
      mode: 'effort_levels',
      efforts: ['low', 'medium', 'high'],
      defaultEffort: 'medium'
    });
  });

  it('keeps UnifiedEngineSwitcher popover open on left-column Codex click, lists real models on the right, and closes only after selecting a concrete model', () => {
    const onSelectEngineModel = vi.fn();
    const switcher = mountSwitcher({
      locale: 'zh-CN',
      m: getMessages('zh-CN'),
      effectiveEngineType: 'native',
      effectiveModelId: 'gpt-5',
      acpAgents: [CODEX_DESC],
      enabledBridges: [],
      enabledModels: DIRECT_MODELS,
      models: [],
      activeRemoteTarget: null,
      thinkingCapability: { mode: 'none', efforts: [] },
      validEffortValue: 'default',
      availableEffortOptions: [],
      onSelectEngineModel,
      onOpenSettings: vi.fn()
    });

    // Open popover
    (findByTestId(switcher.renderTree(), 'unified-engine-switcher-trigger')!.props.onClick as () => void)();
    const openTree = switcher.renderTree();
    const codexLeftBtn = findByTestId(openTree, 'switcher-engine-codex');
    expect(codexLeftBtn).toBeDefined();

    // Click Codex on left column -> syncs defaultModel, KEEPS POPOVER OPEN, and shows right-pane models!
    (codexLeftBtn!.props.onClick as () => void)();
    expect(onSelectEngineModel).toHaveBeenCalledWith('acp:codex', 'gpt-6.3-astra');

    const afterLeftClickTree = switcher.renderTree({
      effectiveEngineType: 'acp:codex',
      effectiveModelId: 'gpt-6.3-astra'
    });
    expect(findByTestId(afterLeftClickTree, 'unified-engine-switcher-popover')).toBeDefined();
    expect(findByTestId(afterLeftClickTree, 'switcher-model-gpt-6.3-astra')).toBeDefined();
    const model62Btn = findByTestId(afterLeftClickTree, 'switcher-model-gpt-6.2-astra');
    expect(model62Btn).toBeDefined();

    // Click a specific model on the right -> commits selection AND closes popover!
    (model62Btn!.props.onClick as () => void)();
    expect(onSelectEngineModel).toHaveBeenLastCalledWith('acp:codex', 'gpt-6.2-astra');
    expect(findByTestId(switcher.renderTree(), 'unified-engine-switcher-popover')).toBeUndefined();
  });

  it('hides right-pane effort pills when Codex has no concrete model selected, and shows them once concrete model is selected', () => {
    const previewCodex = {
      key: 'acp:codex' as const,
      id: 'codex',
      displayName: 'Codex',
      command: 'codex',
      ready: true,
      status: 'available' as const,
      quotaExhausted: false,
      defaultModel: 'gpt-6.3-astra',
      models: CODEX_DESC.discoveredModels!,
      configOptions: []
    };

    // Generic alias selected -> effort pills MUST NOT render
    const noModelTree = EngineSwitcherRightPane({
      paneRef: { current: null },
      locale: 'en',
      m: getMessages('en'),
      hoveredKey: 'acp:codex',
      effectiveEngineType: 'acp:codex',
      effectiveModelId: 'acp:codex',
      previewLocalAgent: previewCodex,
      directGroups: [],
      remoteItems: [],
      activeRemoteTarget: null,
      thinkingCapability: { mode: 'effort_levels', efforts: ['low', 'high'] },
      validEffortValue: 'default',
      availableEffortOptions: ['default', 'low', 'high'],
      onSelectEngineModel: vi.fn(),
      onEffortChange: vi.fn(),
      onOpenSettings: vi.fn(),
      onClose: vi.fn(),
      onKeyDown: vi.fn()
    });
    expect(findByTestId(noModelTree, 'switcher-effort-high')).toBeUndefined();

    // Concrete model selected -> effort pills render cleanly
    const withModelTree = EngineSwitcherRightPane({
      paneRef: { current: null },
      locale: 'en',
      m: getMessages('en'),
      hoveredKey: 'acp:codex',
      effectiveEngineType: 'acp:codex',
      effectiveModelId: 'gpt-6.3-astra',
      previewLocalAgent: previewCodex,
      directGroups: [],
      remoteItems: [],
      activeRemoteTarget: null,
      thinkingCapability: {
        mode: 'effort_levels',
        efforts: ['low', 'medium', 'high', 'xhigh'],
        defaultEffort: 'high'
      },
      validEffortValue: 'default',
      availableEffortOptions: ['default', 'low', 'medium', 'high', 'xhigh'],
      onSelectEngineModel: vi.fn(),
      onEffortChange: vi.fn(),
      onOpenSettings: vi.fn(),
      onClose: vi.fn(),
      onKeyDown: vi.fn()
    });
    expect(findByTestId(withModelTree, 'switcher-effort-xhigh')).toBeDefined();
  });
});
