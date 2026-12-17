import type {
  SandboxedTool,
  ToolExecutionContext,
  ToolExecutionResult
} from '@fugue/protocol';
import {
  detectBrowserGateFromSignals,
  detectSensitiveActTarget,
  formatGateAdvisory,
  formatGateRefusalMessage,
  VALID_BROWSER_ACT_ACTIONS,
  validateBrowserUrl
} from './guards.js';
import type { BrowserActAction, BrowserBridgeDriver } from './types.js';

export function createBrowserOpenTool(driver: BrowserBridgeDriver): SandboxedTool {
  return {
    definition: {
      name: 'browser_open',
      description:
        'Open or navigate the integrated visible Fugue browser preview tab to an http:// or https:// URL (including localhost dev servers).',
      defaultPermission: 'auto_allow',
      readOnly: true,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          url: {
            type: 'string',
            description: 'Target http:// or https:// URL to open in the visible browser pane.'
          },
          tabId: {
            type: 'string',
            description: 'Optional existing browser tab ID to reuse.'
          },
          title: {
            type: 'string',
            description: 'Optional human-readable label for the browser tab.'
          }
        },
        required: ['url']
      }
    },
    async execute(
      args: Record<string, unknown>,
      ctx: ToolExecutionContext
    ): Promise<ToolExecutionResult> {
      const rawUrl = typeof args['url'] === 'string' ? args['url'] : '';
      const validated = validateBrowserUrl(rawUrl);
      if (!validated.ok) {
        return {
          ok: false,
          output: `BROWSER_INVALID_URL: ${validated.reason}`
        };
      }

      const tabId =
        typeof args['tabId'] === 'string' && args['tabId'].trim().length > 0
          ? args['tabId'].trim()
          : undefined;
      const title =
        typeof args['title'] === 'string' && args['title'].trim().length > 0
          ? args['title'].trim()
          : undefined;

      try {
        const res = await driver.open({
          url: validated.url,
          ...(tabId !== undefined ? { tabId } : {}),
          ...(title !== undefined ? { title } : {}),
          projectId: ctx.projectId,
          agentId: ctx.agentId
        });

        const effectiveGate = res.gate?.blocked
          ? res.gate
          : detectBrowserGateFromSignals({ url: res.url, title: res.title });
        const advisory = formatGateAdvisory(effectiveGate);

        const lines = [
          `Opened browser tab "${res.tabId}": ${res.url}`,
          ...(res.title ? [`Title: ${res.title}`] : []),
          ...(advisory ? [`\n${advisory}`] : [])
        ];
        return {
          ok: true,
          output: lines.join('\n')
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          output: `BROWSER_OPEN_FAILED: ${message}`
        };
      }
    }
  };
}

export function createBrowserActTool(driver: BrowserBridgeDriver): SandboxedTool {
  return {
    definition: {
      name: 'browser_act',
      description:
        'Perform an interaction (click, fill, scroll, back, reload) in the visible Fugue browser tab. ' +
        'Strictly refuses CAPTCHA, anti-bot, authentication/password/2FA, and payment/checkout interactions — ask the user to act directly in the browser pane for those.',
      defaultPermission: 'auto_allow',
      readOnly: false,
      inputSchema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          tabId: {
            type: 'string',
            description: 'Optional browser tab ID (defaults to active browser tab).'
          },
          action: {
            type: 'string',
            enum: ['click', 'fill', 'scroll', 'back', 'reload'],
            description: 'Browser interaction to perform.'
          },
          selector: {
            type: 'string',
            description: 'CSS selector required for "click" and "fill" actions.'
          },
          text: {
            type: 'string',
            description: 'Input text required for "fill" action.'
          },
          deltaY: {
            type: 'number',
            description:
              'Vertical scroll delta in pixels for "scroll" (positive = down, negative = up).'
          },
          deltaX: {
            type: 'number',
            description: 'Horizontal scroll delta in pixels for "scroll".'
          }
        },
        required: ['action']
      }
    },
    async execute(
      args: Record<string, unknown>,
      ctx: ToolExecutionContext
    ): Promise<ToolExecutionResult> {
      const rawAction = args['action'];
      if (
        typeof rawAction !== 'string' ||
        !VALID_BROWSER_ACT_ACTIONS.has(rawAction as BrowserActAction)
      ) {
        return {
          ok: false,
          output:
            'BROWSER_INVALID_ARGS: "action" must be one of click, fill, scroll, back, reload.'
        };
      }
      const action = rawAction as BrowserActAction;

      const tabId =
        typeof args['tabId'] === 'string' && args['tabId'].trim().length > 0
          ? args['tabId'].trim()
          : undefined;
      const selector = typeof args['selector'] === 'string' ? args['selector'].trim() : undefined;
      const text = typeof args['text'] === 'string' ? args['text'] : undefined;
      const deltaY =
        typeof args['deltaY'] === 'number' && Number.isFinite(args['deltaY'])
          ? args['deltaY']
          : undefined;
      const deltaX =
        typeof args['deltaX'] === 'number' && Number.isFinite(args['deltaX'])
          ? args['deltaX']
          : undefined;

      if ((action === 'click' || action === 'fill') && (!selector || selector.length === 0)) {
        return {
          ok: false,
          output: `BROWSER_INVALID_ARGS: action "${action}" requires a non-empty CSS "selector".`
        };
      }
      if (action === 'fill' && text === undefined) {
        return {
          ok: false,
          output: 'BROWSER_INVALID_ARGS: action "fill" requires a string "text" value.'
        };
      }

      // Layer-1 static pre-flight gate guardrail: never touch CAPTCHA, login/2FA, or payment controls.
      const staticGate = detectSensitiveActTarget(action, selector, text);
      if (staticGate.blocked) {
        return {
          ok: false,
          output: formatGateRefusalMessage(staticGate)
        };
      }

      try {
        const res = await driver.act({
          ...(tabId !== undefined ? { tabId } : {}),
          action,
          ...(selector !== undefined && selector.length > 0 ? { selector } : {}),
          ...(text !== undefined ? { text } : {}),
          ...(deltaY !== undefined ? { deltaY } : {}),
          ...(deltaX !== undefined ? { deltaX } : {}),
          projectId: ctx.projectId,
          agentId: ctx.agentId
        });

        // Layer-2 live DOM gate refusal reported by the Electron WebContentsView driver.
        if (res.gate?.blocked) {
          return {
            ok: false,
            output: formatGateRefusalMessage(res.gate)
          };
        }

        if (!res.ok) {
          return {
            ok: false,
            output: `BROWSER_ACT_FAILED: ${res.detail ?? `Action "${action}" failed on tab "${res.tabId}".`}`
          };
        }

        const detailNote = res.detail ? ` — ${res.detail}` : '';
        return {
          ok: true,
          output: `Performed browser "${action}" on tab "${res.tabId}" (${res.url})${detailNote}.`
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          ok: false,
          output: `BROWSER_ACT_FAILED: ${message}`
        };
      }
    }
  };
}
