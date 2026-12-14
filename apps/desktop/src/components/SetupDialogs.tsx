import {
  useEffect,
  useId,
  useRef,
  useState,
  type DialogHTMLAttributes,
  type FormEvent,
  type RefObject
} from 'react';
import type {
  AgentEngineType,
  BridgeStatusSummary,
  ModelProfile,
  ProviderCredentialStatus,
  ProviderFamily,
  WorkspaceIsolationMode
} from '@consumagent/protocol';
import type { CreateWorkbenchAgentInput } from '../state/workbench-store';

function useNativeModalDialog(
  dialogRef: RefObject<HTMLDialogElement | null>,
  open: boolean,
  onClose: () => void
): void {
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [dialogRef, open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return;
    }

    const handleClose = () => {
      dialog.returnValue = '';
      onClose();
    };
    dialog.addEventListener('close', handleClose);

    // Fallback light-dismiss for browsers without native `closedBy` support.
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const isOutside = (e: PointerEvent) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      let pressedOutside = false;
      const onPointerDown = (e: PointerEvent) => {
        pressedOutside = isOutside(e);
      };
      const onPointerUp = (e: PointerEvent) => {
        if (pressedOutside && isOutside(e)) {
          dialog.close();
        }
        pressedOutside = false;
      };
      dialog.addEventListener('pointerdown', onPointerDown);
      dialog.addEventListener('pointerup', onPointerUp);
      return () => {
        dialog.removeEventListener('close', handleClose);
        dialog.removeEventListener('pointerdown', onPointerDown);
        dialog.removeEventListener('pointerup', onPointerUp);
      };
    }

    return () => {
      dialog.removeEventListener('close', handleClose);
    };
  }, [dialogRef, onClose]);
}

// -----------------------------------------------------------------------------
// 1. Register Local Project Workspace Dialog
// -----------------------------------------------------------------------------

export interface RegisterProjectDialogProps {
  open: boolean;
  onClose: () => void;
  onSubmit: (name: string, workspaceRoot: string) => Promise<void>;
}

export function RegisterProjectDialog({
  open,
  onClose,
  onSubmit
}: RegisterProjectDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const nameId = useId();
  const pathId = useId();

  const [name, setName] = useState('');
  const [workspaceRoot, setWorkspaceRoot] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useNativeModalDialog(dialogRef, open, onClose);

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await onSubmit(name, workspaceRoot);
      setName('');
      setWorkspaceRoot('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="wb-dialog"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as unknown as DialogHTMLAttributes<HTMLDialogElement>)}
    >
      {open && (
        <>
          <div className="dialog-header">
            <div className="stack-sm" style={{ gap: '4px' }}>
              <h1 id={titleId} className="dialog-title">
                Register Local Project Workspace
              </h1>
              <p className="muted">
                Each project runs in a strictly isolated canonical sandbox with its own agents,
                event log, and project-scoped knowledge collections.
              </p>
            </div>
            <form method="dialog">
              <button type="submit" className="btn" value="cancel">
                Close
              </button>
            </form>
          </div>

          <form className="dialog-body" onSubmit={handleSubmit}>
            {error && (
              <div role="alert" className="dialog-error">
                {error}
              </div>
            )}

            <div className="field-group">
              <label htmlFor={nameId}>Project Display Name</label>
              <input
                id={nameId}
                type="text"
                className="text-input"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., ConsumAgent Core"
                required
                autoFocus
              />
            </div>

            <div className="field-group">
              <label htmlFor={pathId}>Absolute Local Workspace Folder Path</label>
              <input
                id={pathId}
                type="text"
                className="text-input mono"
                value={workspaceRoot}
                onChange={(e) => setWorkspaceRoot(e.target.value)}
                placeholder="/path/to/your/repository"
                required
              />
              <span className="muted">
                Must point to an existing local directory; verified via canonical realpath sandbox checks.
              </span>
            </div>

            <div className="row-wrap" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn" onClick={onClose} disabled={submitting}>
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={submitting || !name.trim() || !workspaceRoot.trim()}
              >
                {submitting ? 'Registering...' : 'Register Workspace'}
              </button>
            </div>
          </form>
        </>
      )}
    </dialog>
  );
}

// -----------------------------------------------------------------------------
// 2. Create Agent Dialog (Native / Codex GPT-6.3-Astra + Fallback / OpenCode)
// -----------------------------------------------------------------------------

export interface CreateAgentDialogProps {
  open: boolean;
  projectName?: string;
  models: ModelProfile[];
  bridgeStatuses: BridgeStatusSummary[];
  onClose: () => void;
  onSubmit: (input: CreateWorkbenchAgentInput) => Promise<void>;
}

export function CreateAgentDialog({
  open,
  projectName,
  models,
  bridgeStatuses,
  onClose,
  onSubmit
}: CreateAgentDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const nameId = useId();
  const engineId = useId();
  const modelIdField = useId();
  const isolationId = useId();

  const defaultModelId = models[0]?.id ?? 'gpt-4.1';
  const [displayName, setDisplayName] = useState('');
  const [engineType, setEngineType] = useState<AgentEngineType>('bridge:codex');
  const [modelId, setModelId] = useState(defaultModelId);
  const [isolationMode, setIsolationMode] = useState<WorkspaceIsolationMode>('shared_tree');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useNativeModalDialog(dialogRef, open, onClose);

  useEffect(() => {
    if (open && models.length > 0 && !models.some((m) => m.id === modelId)) {
      setModelId(models[0]?.id ?? 'gpt-4.1');
    }
  }, [open, models, modelId]);

  const selectedBridge =
    engineType !== 'native'
      ? bridgeStatuses.find((b) => b.engineType === engineType)
      : undefined;

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await onSubmit({
        displayName,
        engineType,
        modelId,
        isolationMode
      });
      setDisplayName('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="wb-dialog"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as unknown as DialogHTMLAttributes<HTMLDialogElement>)}
    >
      {open && (
        <>
          <div className="dialog-header">
            <div className="stack-sm" style={{ gap: '4px' }}>
              <h1 id={titleId} className="dialog-title">
                Create Agent {projectName ? `in ${projectName}` : ''}
              </h1>
              <p className="muted">
                Every new agent starts as an independent standalone peer. Form an Ad-Hoc
                CollabGroup anytime via natural language.
              </p>
            </div>
            <form method="dialog">
              <button type="submit" className="btn" value="cancel">
                Close
              </button>
            </form>
          </div>

          <form className="dialog-body" onSubmit={handleSubmit}>
            {error && (
              <div role="alert" className="dialog-error">
                {error}
              </div>
            )}

            <div className="field-group">
              <label htmlFor={nameId}>Agent Name</label>
              <input
                id={nameId}
                type="text"
                className="text-input"
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                placeholder="e.g., Codex Architect or Backend Reviewer"
                required
                autoFocus
              />
            </div>

            <div className="field-group">
              <label htmlFor={engineId}>Execution Engine</label>
              <select
                id={engineId}
                className="select-input"
                value={engineType}
                onChange={(e) => setEngineType(e.target.value as AgentEngineType)}
              >
                <option value="bridge:codex">
                  Codex CLI (GPT-6.3-Astra · Dynamic Reasoning Effort + Auto Fallback)
                </option>
                <option value="native">Native Model Runtime (Direct Provider API)</option>
                <option value="bridge:opencode">OpenCode Bridge (Local ACP Server)</option>
              </select>
            </div>

            {engineType !== 'native' && (
              <div className="card-subtle stack-sm" style={{ gap: '6px' }}>
                <div className="row-wrap" style={{ justifyContent: 'space-between' }}>
                  <span className="mono" style={{ fontWeight: 600 }}>
                    {engineType === 'bridge:codex'
                      ? 'Codex Subscription Bridge (gpt-6.3-astra · effort=auto)'
                      : 'OpenCode Local Bridge'}
                  </span>
                  {selectedBridge ? (
                    <span
                      className={
                        selectedBridge.quotaExhausted
                          ? 'pill pill-amber'
                          : selectedBridge.available
                            ? 'pill pill-emerald'
                            : 'pill pill-rose'
                      }
                    >
                      {selectedBridge.quotaExhausted
                        ? 'Quota Exhausted (Will Fallback)'
                        : selectedBridge.available
                          ? 'Available'
                          : 'Unavailable'}
                    </span>
                  ) : (
                    <span className="pill">Status pending</span>
                  )}
                </div>
                <p className="muted">
                  {selectedBridge?.detail ??
                    'If the external bridge hits weekly quota limits or is unavailable, the daemon transparently falls back to your selected native model below and emits a bridge.fallback notice.'}
                </p>
              </div>
            )}

            <div className="field-group">
              <label htmlFor={modelIdField}>
                {engineType === 'native'
                  ? 'Native Model Profile'
                  : 'Automatic Fallback Native Model'}
              </label>
              <select
                id={modelIdField}
                className="select-input mono"
                value={modelId}
                onChange={(e) => setModelId(e.target.value)}
              >
                {models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName} ({m.id})
                  </option>
                ))}
              </select>
            </div>

            <div className="field-group">
              <label htmlFor={isolationId}>Workspace Isolation</label>
              <select
                id={isolationId}
                className="select-input"
                value={isolationMode}
                onChange={(e) => setIsolationMode(e.target.value as WorkspaceIsolationMode)}
              >
                <option value="shared_tree">Shared Workspace Tree (OCC File Lease)</option>
                <option value="git_worktree">Isolated Git Worktree Branch</option>
              </select>
            </div>

            <div className="row-wrap" style={{ justifyContent: 'flex-end' }}>
              <button type="button" className="btn" onClick={onClose} disabled={submitting}>
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={submitting || !displayName.trim()}
              >
                {submitting ? 'Creating...' : 'Create Agent'}
              </button>
            </div>
          </form>
        </>
      )}
    </dialog>
  );
}

// -----------------------------------------------------------------------------
// 3. Settings / API Keys & Bridges Dialog
// -----------------------------------------------------------------------------

export interface RuntimeSettingsDialogProps {
  open: boolean;
  credentials: ProviderCredentialStatus[];
  bridges: BridgeStatusSummary[];
  connectionMode: 'connecting' | 'live' | 'demo';
  onClose: () => void;
  onSaveCredential: (provider: ProviderFamily, apiKey: string, baseUrl?: string) => Promise<void>;
  onClearCredential: (provider: ProviderFamily) => Promise<void>;
  onRefresh: () => Promise<void>;
}

const PROVIDER_META: ReadonlyArray<{
  provider: ProviderFamily;
  title: string;
  defaultBaseUrlHint: string;
}> = [
  {
    provider: 'openai-compat',
    title: 'OpenAI / DeepSeek / Qwen / Compatible',
    defaultBaseUrlHint: 'https://api.openai.com/v1 (optional custom endpoint)'
  },
  {
    provider: 'anthropic',
    title: 'Anthropic Claude',
    defaultBaseUrlHint: 'https://api.anthropic.com/v1 (optional)'
  },
  {
    provider: 'gemini',
    title: 'Google Gemini',
    defaultBaseUrlHint: 'https://generativelanguage.googleapis.com/v1beta (optional)'
  }
];

export function RuntimeSettingsDialog({
  open,
  credentials,
  bridges,
  connectionMode,
  onClose,
  onSaveCredential,
  onClearCredential,
  onRefresh
}: RuntimeSettingsDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  const [keyDrafts, setKeyDrafts] = useState<Partial<Record<ProviderFamily, string>>>({});
  const [urlDrafts, setUrlDrafts] = useState<Partial<Record<ProviderFamily, string>>>({});
  const [busyProvider, setBusyProvider] = useState<ProviderFamily | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useNativeModalDialog(dialogRef, open, onClose);

  const handleSave = async (provider: ProviderFamily) => {
    const apiKey = (keyDrafts[provider] ?? '').trim();
    if (!apiKey) {
      setError(`Enter an API key for ${provider} before saving.`);
      return;
    }
    setError(null);
    setBusyProvider(provider);
    try {
      await onSaveCredential(provider, apiKey, urlDrafts[provider]);
      setKeyDrafts((prev) => ({ ...prev, [provider]: '' }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyProvider(null);
    }
  };

  const handleClear = async (provider: ProviderFamily) => {
    setError(null);
    setBusyProvider(provider);
    try {
      await onClearCredential(provider);
      setKeyDrafts((prev) => ({ ...prev, [provider]: '' }));
      setUrlDrafts((prev) => ({ ...prev, [provider]: '' }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyProvider(null);
    }
  };

  const handleRefresh = async () => {
    setError(null);
    setRefreshing(true);
    try {
      await onRefresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="wb-dialog wb-dialog-wide"
      aria-labelledby={titleId}
      {...({ closedby: 'any' } as unknown as DialogHTMLAttributes<HTMLDialogElement>)}
    >
      {open && (
        <>
          <div className="dialog-header">
            <div className="stack-sm" style={{ gap: '4px' }}>
              <h1 id={titleId} className="dialog-title">
                Runtime Settings · API Keys &amp; External Bridges
              </h1>
              <p className="muted">
                Keys are stored strictly inside your local daemon data directory (
                <code className="mono">0o600</code> permissions) and never echoed in plaintext.
              </p>
            </div>
            <div className="row-wrap">
              <button
                type="button"
                className="btn"
                onClick={handleRefresh}
                disabled={refreshing || connectionMode !== 'live'}
              >
                {refreshing ? 'Refreshing...' : 'Refresh Status'}
              </button>
              <form method="dialog">
                <button type="submit" className="btn" value="close" autoFocus>
                  Close
                </button>
              </form>
            </div>
          </div>

          <div className="dialog-body">
            {error && (
              <div role="alert" className="dialog-error">
                {error}
              </div>
            )}

            <section className="stack-sm">
              <h2 className="subsection-title">External Engine Bridges &amp; Quota Health</h2>
              {bridges.length === 0 ? (
                <div className="card-subtle">
                  <p className="muted">
                    No bridge telemetry reported yet. Click Refresh Status when connected to the
                    local daemon.
                  </p>
                </div>
              ) : (
                <div className="stack-sm">
                  {bridges.map((bridge) => (
                    <article key={bridge.engineType} className="card-subtle stack-sm" style={{ gap: '6px' }}>
                      <div className="row-wrap" style={{ justifyContent: 'space-between' }}>
                        <div className="row-wrap">
                          <span
                            className="status-dot"
                            data-state={
                              bridge.quotaExhausted
                                ? 'AWAITING_APPROVAL'
                                : bridge.available
                                  ? 'WORKING'
                                  : 'PAUSED'
                            }
                            aria-hidden="true"
                          />
                          <strong className="mono">{bridge.engineType}</strong>
                          {bridge.model && (
                            <span className="pill pill-cyan mono">{bridge.model}</span>
                          )}
                          {bridge.reasoningEffort && (
                            <span className="pill pill-violet mono">
                              effort:{bridge.reasoningEffort}
                            </span>
                          )}
                        </div>
                        <div className="row-wrap">
                          <span
                            className={bridge.available ? 'pill pill-emerald' : 'pill pill-rose'}
                          >
                            {bridge.available ? 'Available' : 'Unavailable'}
                          </span>
                          {bridge.quotaExhausted ? (
                            <span className="pill pill-amber">Quota Exhausted · Fallback Active</span>
                          ) : (
                            <span className="pill pill-emerald">Quota Ready</span>
                          )}
                        </div>
                      </div>
                      {bridge.binaryOrEndpoint && (
                        <span className="muted mono">{bridge.binaryOrEndpoint}</span>
                      )}
                      {bridge.detail && <p className="secondary">{bridge.detail}</p>}
                    </article>
                  ))}
                </div>
              )}
            </section>

            <section className="stack-sm">
              <h2 className="subsection-title">Native Provider API Credentials</h2>
              <div className="stack-sm">
                {PROVIDER_META.map(({ provider, title, defaultBaseUrlHint }) => {
                  const status = credentials.find((c) => c.provider === provider) ?? {
                    provider,
                    configured: false,
                    source: 'none' as const
                  };
                  const keyInputId = `cred-key-${provider}`;
                  const urlInputId = `cred-url-${provider}`;
                  const isBusy = busyProvider === provider;

                  return (
                    <article key={provider} className="card-subtle stack-sm">
                      <div className="row-wrap" style={{ justifyContent: 'space-between' }}>
                        <div className="row-wrap">
                          <strong style={{ fontSize: '0.88rem' }}>{title}</strong>
                          <span className="pill mono">{provider}</span>
                        </div>
                        <div className="row-wrap">
                          {status.configured ? (
                            <>
                              <span className="pill pill-emerald">
                                Configured ({status.source})
                              </span>
                              {status.maskedHint && (
                                <span className="pill mono">{status.maskedHint}</span>
                              )}
                            </>
                          ) : (
                            <span className="pill">Not configured</span>
                          )}
                        </div>
                      </div>

                      {status.baseUrl && (
                        <span className="muted mono">Active baseUrl: {status.baseUrl}</span>
                      )}

                      <div className="settings-input-row">
                        <div className="field-group" style={{ flex: 1, minInlineSize: '200px' }}>
                          <label htmlFor={keyInputId}>API Key (masked after save)</label>
                          <input
                            id={keyInputId}
                            type="password"
                            autoComplete="off"
                            className="text-input mono"
                            value={keyDrafts[provider] ?? ''}
                            onChange={(e) =>
                              setKeyDrafts((prev) => ({ ...prev, [provider]: e.target.value }))
                            }
                            placeholder={
                              status.configured
                                ? 'Enter new key to rotate...'
                                : 'Paste provider API key...'
                            }
                          />
                        </div>

                        <div className="field-group" style={{ flex: 1, minInlineSize: '200px' }}>
                          <label htmlFor={urlInputId}>Optional Custom Base URL</label>
                          <input
                            id={urlInputId}
                            type="url"
                            autoComplete="off"
                            className="text-input mono"
                            value={urlDrafts[provider] ?? ''}
                            onChange={(e) =>
                              setUrlDrafts((prev) => ({ ...prev, [provider]: e.target.value }))
                            }
                            placeholder={defaultBaseUrlHint}
                          />
                        </div>
                      </div>

                      <div className="row-wrap" style={{ justifyContent: 'flex-end' }}>
                        {status.configured && (
                          <button
                            type="button"
                            className="btn btn-danger"
                            disabled={isBusy}
                            onClick={() => {
                              void handleClear(provider);
                            }}
                          >
                            Clear Vault Key
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-primary"
                          disabled={isBusy || !(keyDrafts[provider] ?? '').trim()}
                          onClick={() => {
                            void handleSave(provider);
                          }}
                        >
                          {isBusy ? 'Saving...' : 'Save Credential'}
                        </button>
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          </div>
        </>
      )}
    </dialog>
  );
}
