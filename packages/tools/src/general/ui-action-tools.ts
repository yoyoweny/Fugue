import type {
  SandboxedTool,
  ToolExecutionContext,
  ToolExecutionResult,
  UiOpenUrlAction,
  UserChoiceOption
} from '@fugue/protocol';
import { validateOpenableHttpUrl } from './url-ssrf.js';

export function createOpenUrlTool(): SandboxedTool {
  return {
    definition: {
      name: 'open_url',
      description:
        'Open a validated http:// or https:// URL in the user’s external browser or in-app Preview panel.',
      readOnly: false,
      defaultPermission: 'auto_allow',
      inputSchema: {
        type: 'object',
        properties: {
          url: {
            type: 'string',
            description: 'Target http:// or https:// URL to open.'
          },
          target: {
            type: 'string',
            enum: ['external_browser', 'preview_panel'],
            description:
              'Where to open the URL: "external_browser" (default) opens the OS default browser; "preview_panel" opens the in-app Preview tab.'
          },
          title: {
            type: 'string',
            description: 'Optional human-readable label for the destination.'
          }
        },
        required: ['url'],
        additionalProperties: false
      }
    },

    async execute(
      args: Record<string, unknown>,
      ctx: ToolExecutionContext
    ): Promise<ToolExecutionResult> {
      const rawUrl = typeof args['url'] === 'string' ? args['url'].trim() : '';
      const validated = validateOpenableHttpUrl(rawUrl);
      if (!validated.ok) {
        return {
          ok: false,
          output: `INVALID_URL: ${validated.reason}`
        };
      }

      const rawTarget = args['target'];
      let target: UiOpenUrlAction['target'] = 'external_browser';
      if (rawTarget !== undefined) {
        if (rawTarget === 'external_browser' || rawTarget === 'preview_panel') {
          target = rawTarget;
        } else {
          return {
            ok: false,
            output:
              'INVALID_ARGUMENT: "target" must be either "external_browser" or "preview_panel".'
          };
        }
      }

      const cleanTitle =
        typeof args['title'] === 'string' && args['title'].trim().length > 0
          ? args['title'].trim()
          : undefined;

      const action: UiOpenUrlAction = {
        url: validated.url.toString(),
        target,
        ...(cleanTitle !== undefined ? { title: cleanTitle } : {})
      };

      try {
        await ctx.emitUiAction?.(action);
      } catch (err) {
        return {
          ok: false,
          output: `OPEN_URL_FAILED: ${err instanceof Error ? err.message : String(err)}`
        };
      }

      const destination =
        target === 'preview_panel' ? 'in-app Preview panel' : 'external browser';
      return {
        ok: true,
        output: `Opened ${action.url}${cleanTitle ? ` ("${cleanTitle}")` : ''} in ${destination}.`
      };
    }
  };
}

export function createAskUserChoiceTool(): SandboxedTool {
  return {
    definition: {
      name: 'ask_user_choice',
      description:
        'Ask the user an interactive single-select or multi-select clarification question with clickable options and optional custom text input.',
      readOnly: true,
      defaultPermission: 'auto_allow',
      inputSchema: {
        type: 'object',
        properties: {
          question: {
            type: 'string',
            description: 'Clear, concise question presented to the user.'
          },
          options: {
            type: 'array',
            description: 'Ordered list of selectable choices (at least 1).',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', description: 'Stable option identifier.' },
                label: { type: 'string', description: 'Short clickable label.' },
                description: {
                  type: 'string',
                  description: 'Optional one-line explanation for this option.'
                }
              },
              required: ['id', 'label'],
              additionalProperties: false
            }
          },
          allowMultiple: {
            type: 'boolean',
            description: 'When true, allows selecting multiple options (default false).'
          },
          allowCustomInput: {
            type: 'boolean',
            description: 'When true, allows the user to enter custom free-form text (default true).'
          }
        },
        required: ['question', 'options'],
        additionalProperties: false
      }
    },

    async execute(
      args: Record<string, unknown>,
      ctx: ToolExecutionContext
    ): Promise<ToolExecutionResult> {
      const question = typeof args['question'] === 'string' ? args['question'].trim() : '';
      if (!question) {
        return {
          ok: false,
          output: 'INVALID_ARGUMENT: "question" must be a non-empty string.'
        };
      }

      if (!Array.isArray(args['options']) || args['options'].length === 0) {
        return {
          ok: false,
          output: 'INVALID_ARGUMENT: "options" must be a non-empty array of { id, label } objects.'
        };
      }

      const normalizedOptions: UserChoiceOption[] = [];
      const seenOptionIds = new Set<string>();
      for (const rawItem of args['options']) {
        if (typeof rawItem !== 'object' || rawItem === null || Array.isArray(rawItem)) {
          return {
            ok: false,
            output: 'INVALID_ARGUMENT: Each option must be an object with non-empty "id" and "label".'
          };
        }
        const record = rawItem as Record<string, unknown>;
        const id = typeof record['id'] === 'string' ? record['id'].trim() : '';
        const label = typeof record['label'] === 'string' ? record['label'].trim() : '';
        const description =
          typeof record['description'] === 'string' && record['description'].trim().length > 0
            ? record['description'].trim()
            : undefined;
        if (!id || !label) {
          return {
            ok: false,
            output: 'INVALID_ARGUMENT: Each option must provide non-empty "id" and "label".'
          };
        }
        if (seenOptionIds.has(id)) {
          continue;
        }
        seenOptionIds.add(id);
        normalizedOptions.push({
          id,
          label,
          ...(description !== undefined ? { description } : {})
        });
      }

      if (normalizedOptions.length === 0) {
        return {
          ok: false,
          output: 'INVALID_ARGUMENT: At least one valid option is required.'
        };
      }

      if (!ctx.askUserChoice) {
        return {
          ok: false,
          output:
            'INTERACTIVE_CHOICE_UNAVAILABLE: Interactive user choices are not supported in this execution context.'
        };
      }

      const allowMultiple = args['allowMultiple'] === true;
      const allowCustomInput = args['allowCustomInput'] !== false;

      try {
        const answer = await ctx.askUserChoice({
          question,
          options: normalizedOptions,
          allowMultiple,
          allowCustomInput
        });

        const labelById = new Map(normalizedOptions.map((opt) => [opt.id, opt.label]));
        const selectedOptionIds = Array.isArray(answer.selectedOptionIds)
          ? answer.selectedOptionIds.filter((id): id is string => typeof id === 'string')
          : [];
        const selectedLabels = selectedOptionIds.map((id) => labelById.get(id) ?? id);
        const customText =
          typeof answer.customText === 'string' && answer.customText.trim().length > 0
            ? answer.customText.trim()
            : undefined;
        const cancelled = Boolean(answer.cancelled);

        return {
          ok: true,
          output: JSON.stringify({
            selectedOptionIds,
            selectedLabels,
            ...(customText !== undefined ? { customText } : {}),
            cancelled
          })
        };
      } catch (err) {
        return {
          ok: false,
          output: `ASK_USER_CHOICE_FAILED: ${err instanceof Error ? err.message : String(err)}`
        };
      }
    }
  };
}
