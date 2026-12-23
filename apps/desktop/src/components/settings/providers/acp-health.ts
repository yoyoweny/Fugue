import type { AcpAgentDescriptor, AcpPresetId } from '@fugue/protocol';
import type { EffectiveLocale } from '../../../i18n';
import {
  deriveAcpAgentHealth,
  type AcpPresetHealthStatus,
  type AcpPresetHealthView
} from '../../../state/workbench-store';

export interface AcpHealthBadgeMeta {
  status: AcpPresetHealthStatus;
  label: string;
  compactLabel: string;
  pillClass: string;
  textClass: string;
}

export function resolveAcpHealth(options: {
  acpHealthById?: Readonly<Record<string, AcpPresetHealthView>>;
  id: string;
  presetId: AcpPresetId | 'custom';
  engineType: AcpAgentDescriptor['engineType'];
  displayName: string;
  command: string;
  descriptor?: AcpAgentDescriptor;
}): AcpPresetHealthView {
  const { acpHealthById, id, presetId, engineType, displayName, command, descriptor } = options;

  if (acpHealthById) {
    const direct =
      (Object.hasOwn(acpHealthById, id) ? acpHealthById[id] : undefined) ??
      (Object.hasOwn(acpHealthById, engineType) ? acpHealthById[engineType] : undefined);
    if (direct) {
      return direct;
    }
    const matched = Object.values(acpHealthById).find(
      (item) => item.id === id || item.engineType === engineType
    );
    if (matched) {
      return matched;
    }
  }

  if (descriptor) {
    return deriveAcpAgentHealth(descriptor);
  }

  return {
    id,
    presetId,
    engineType,
    displayName,
    command,
    status: 'disabled',
    ready: false,
    detail: '',
    quotaExhausted: false
  };
}

export function getAcpHealthBadgeMeta(
  health: AcpPresetHealthView,
  locale: EffectiveLocale
): AcpHealthBadgeMeta {
  const zh = locale === 'zh-CN';

  if (health.status === 'available' && health.quotaExhausted) {
    return {
      status: 'available',
      label: zh ? '配额已满' : 'Quota reached',
      compactLabel: zh ? '配额满' : 'Quota',
      pillClass: 'bg-[var(--tone-amber-soft)] text-[var(--tone-amber)]',
      textClass: 'text-[var(--tone-amber)]'
    };
  }

  switch (health.status) {
    case 'available':
      return {
        status: 'available',
        label: zh ? '已就绪' : 'Ready',
        compactLabel: zh ? '已就绪' : 'Ready',
        pillClass: 'bg-[var(--tone-emerald-soft)] text-[var(--tone-emerald)]',
        textClass: 'text-[var(--tone-emerald)]'
      };
    case 'missing_binary':
      return {
        status: 'missing_binary',
        label: zh ? '未安装' : 'Not installed',
        compactLabel: zh ? '未安装' : 'Missing',
        pillClass: 'bg-[var(--tone-amber-soft)] text-[var(--tone-amber)]',
        textClass: 'text-[var(--tone-amber)]'
      };
    case 'auth_required':
      return {
        status: 'auth_required',
        label: zh ? '需登录' : 'Sign-in required',
        compactLabel: zh ? '需登录' : 'Sign in',
        pillClass: 'bg-[var(--tone-amber-soft)] text-[var(--tone-amber)]',
        textClass: 'text-[var(--tone-amber)]'
      };
    case 'error':
      return {
        status: 'error',
        label: zh ? '检测异常' : 'Check failed',
        compactLabel: zh ? '异常' : 'Error',
        pillClass: 'bg-[var(--tone-rose-soft)] text-[var(--tone-rose)]',
        textClass: 'text-[var(--tone-rose)]'
      };
    case 'disabled':
    default:
      return {
        status: 'disabled',
        label: zh ? '已停用' : 'Disabled',
        compactLabel: zh ? '已停用' : 'Off',
        pillClass: 'bg-[var(--surface-field)] text-[var(--ink-muted)]',
        textClass: 'text-[var(--ink-muted)]'
      };
  }
}

function resolveAuthCommand(presetId: AcpPresetId | 'custom', command: string): string {
  switch (presetId) {
    case 'gemini':
      return 'gemini auth';
    case 'opencode':
      return 'opencode auth login';
    case 'claude-code':
      return 'claude login';
    case 'codex':
      return 'codex login';
    case 'dsh':
      return 'dsh login';
    default:
      return `${command} login`;
  }
}

/**
 * Builds an immediately runnable sign-in command for an ACP agent.
 * For Fugue-managed installations (not on global system PATH), resolves to the quoted managed
 * executable path (or `node "<jsEntry>"`) plus the preset's sign-in subcommand.
 */
export function buildRunnableAcpLoginCommand(options: {
  descriptor?: AcpAgentDescriptor;
  authHint?: string;
  defaultCommand?: string;
  agentId: string;
}): string {
  const { descriptor, authHint, defaultCommand, agentId } = options;
  const fallback = authHint?.trim() || `${defaultCommand || descriptor?.command || agentId} login`;
  if (descriptor?.installState !== 'installed_managed') {
    return fallback;
  }
  const resolvedBin = descriptor.resolvedBinaryPath?.trim();
  if (!resolvedBin) {
    return fallback;
  }
  const tokens = fallback.split(/\s+/).filter(Boolean);
  const subArgs = tokens.length > 1 ? tokens.slice(1).join(' ') : 'login';
  const quotedBin = `"${resolvedBin.replace(/"/g, '\\"')}"`;
  if (/\.(?:c?m?js)$/i.test(resolvedBin)) {
    return `node ${quotedBin} ${subArgs}`;
  }
  return `${quotedBin} ${subArgs}`;
}

export function getActionableAcpHint(
  health: AcpPresetHealthView,
  locale: EffectiveLocale
): string | null {
  const zh = locale === 'zh-CN';
  const customGuidance = health.guidance?.trim();

  if (health.status === 'missing_binary') {
    if (zh) {
      switch (health.presetId) {
        case 'claude-code':
          return '安装提示：运行 `npm i -g @anthropic-ai/claude-code` 安装并确认 `claude` 在 PATH 中，然后点击重新检测。';
        case 'codex':
          return '安装提示：运行 `npm i -g @openai/codex` 安装并确认 `codex` 在 PATH 中，然后点击重新检测。';
        case 'gemini':
          return '安装提示：运行 `npm i -g @google/gemini-cli` 安装并确认 `gemini` 在 PATH 中，然后点击重新检测。';
        case 'dsh':
          return '安装提示：安装 `dsh` 命令行工具并确认已加入 PATH，或在下方高级命令中指定绝对路径。';
        case 'opencode':
          return '安装提示：安装 OpenCode 并确认 `opencode` 在 PATH 中，然后点击重新检测。';
        default:
          return `安装提示：请确认命令「${health.command}」已安装并加入 PATH，或在下方指定绝对路径。`;
      }
    }
    return (
      customGuidance ||
      `Install "${health.command}" and make sure it is available on PATH, then click Re-check.`
    );
  }

  if (health.status === 'auth_required') {
    const authCmd = resolveAuthCommand(health.presetId, health.command);
    if (zh) {
      return `登录提示：请在终端运行 \`${authCmd}\` 完成账号登录后，返回此处点击「重新检测」。`;
    }
    return (
      customGuidance ||
      `Run \`${authCmd}\` in your terminal to authenticate, then click Re-check.`
    );
  }

  if (health.status === 'error') {
    if (zh) {
      return `排查提示：请检查命令「${health.command}」的安装与执行权限后点击「重新检测」。`;
    }
    return (
      customGuidance ||
      `Verify "${health.command}" installation and executable permissions, then click Re-check.`
    );
  }

  if (health.status === 'available' && health.quotaExhausted) {
    return zh
      ? '当前订阅额度已达上限；配置下方备用模型后将在限流时自动切换模型继续任务。'
      : 'Subscription quota reached; configure a backup model below to switch models automatically.';
  }

  return null;
}

export function getPresetNaturalDescription(
  presetId: AcpPresetId,
  locale: EffectiveLocale
): string {
  const zh = locale === 'zh-CN';
  switch (presetId) {
    case 'claude-code':
      return zh
        ? '直接复用本机 Claude 订阅与本地代码工具，无需额外配置 API Key。'
        : 'Reuses your local Claude subscription and coding tools with no separate API key.';
    case 'codex':
      return zh
        ? '直接复用本机 ChatGPT / Codex 订阅与工作区能力，额度用尽时可自动切换备用模型。'
        : 'Reuses your local ChatGPT / Codex subscription and workspace tools, with auto-switch backup support.';
    case 'gemini':
      return zh
        ? '直接连接本机 Gemini 订阅与本地搜索、代码编辑能力。'
        : 'Connects directly to your local Gemini subscription and built-in workspace tools.';
    case 'dsh':
      return zh
        ? '直接复用本机 DSH 智能体与工作区执行环境，免配置 API 密钥。'
        : 'Reuses your local DSH agent and workspace tools with no API key required.';
    case 'opencode':
      return zh
        ? '直接复用本机 OpenCode 多模型智能体与本地工作区工具。'
        : 'Reuses your local OpenCode agent setup and native workspace tools.';
  }
}
