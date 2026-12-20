import { useEffect, useMemo, useState } from 'react';
import { CircleNotch, Plugs, Trash } from '@phosphor-icons/react';
import type {
  McpServerConfigItem,
  McpServerRuntimeStatus,
  McpServerTransport,
  McpUpsertServerRpcParams
} from '@fugue/protocol';
import { getMessages, type EffectiveLocale } from '../../i18n';
import { SegmentedControl } from '../ui/SegmentedControl';
import { Switch } from '../ui/Switch';
import { FLAT_SECTION_HEADING_CLASS, INPUT_FIELD_CLASS, splitCommandArgs } from './shared';

export interface McpSettingsPanelProps {
  locale: EffectiveLocale;
  resetNonce: number;
  mcpServers?: McpServerConfigItem[];
  mcpStatuses?: McpServerRuntimeStatus[];
  onUpsertMcpServer?: (server: McpUpsertServerRpcParams) => Promise<void>;
  onRemoveMcpServer?: (id: string) => Promise<void>;
  onTestMcpServer?: (id: string) => Promise<void | McpServerRuntimeStatus | undefined>;
  onError: (message: string | null) => void;
}

export function McpSettingsPanel({
  locale,
  resetNonce,
  mcpServers,
  mcpStatuses,
  onUpsertMcpServer,
  onRemoveMcpServer,
  onTestMcpServer,
  onError
}: McpSettingsPanelProps) {
  const m = getMessages(locale);
  const zh = locale === 'zh-CN';
  const effectiveMcpServers = mcpServers ?? [];
  const effectiveMcpStatuses = mcpStatuses ?? [];

  const [mcpNameDraft, setMcpNameDraft] = useState('');
  const [mcpTransportDraft, setMcpTransportDraft] = useState<McpServerTransport>('stdio');
  const [mcpCommandDraft, setMcpCommandDraft] = useState('');
  const [mcpArgsDraft, setMcpArgsDraft] = useState('');
  const [mcpUrlDraft, setMcpUrlDraft] = useState('');
  const [busyAddMcp, setBusyAddMcp] = useState(false);
  const [testingMcpId, setTestingMcpId] = useState<string | null>(null);
  const [removingMcpId, setRemovingMcpId] = useState<string | null>(null);
  const [togglingMcpId, setTogglingMcpId] = useState<string | null>(null);

  useEffect(() => {
    setMcpNameDraft('');
    setMcpTransportDraft('stdio');
    setMcpCommandDraft('');
    setMcpArgsDraft('');
    setMcpUrlDraft('');
  }, [resetNonce]);

  const mcpStatusById = useMemo(() => {
    const map = new Map<string, McpServerRuntimeStatus>();
    for (const status of effectiveMcpStatuses) {
      map.set(status.id, status);
    }
    return map;
  }, [effectiveMcpStatuses]);

  const canSubmitAddMcp =
    Boolean(onUpsertMcpServer) &&
    !busyAddMcp &&
    mcpNameDraft.trim().length > 0 &&
    (mcpTransportDraft === 'stdio'
      ? mcpCommandDraft.trim().length > 0
      : mcpUrlDraft.trim().length > 0);

  const handleAddMcpServer = async () => {
    if (!onUpsertMcpServer || !canSubmitAddMcp) {
      return;
    }
    const name = mcpNameDraft.trim();
    onError(null);
    setBusyAddMcp(true);
    try {
      if (mcpTransportDraft === 'stdio') {
        const command = mcpCommandDraft.trim();
        const args = splitCommandArgs(mcpArgsDraft);
        await onUpsertMcpServer({
          name,
          transport: 'stdio',
          enabled: true,
          command,
          ...(args.length > 0 ? { args } : {})
        });
      } else {
        const url = mcpUrlDraft.trim();
        await onUpsertMcpServer({
          name,
          transport: 'http',
          enabled: true,
          url
        });
      }
      setMcpNameDraft('');
      setMcpCommandDraft('');
      setMcpArgsDraft('');
      setMcpUrlDraft('');
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyAddMcp(false);
    }
  };

  const handleToggleMcpServer = async (server: McpServerConfigItem, nextEnabled: boolean) => {
    if (!onUpsertMcpServer) {
      return;
    }
    onError(null);
    setTogglingMcpId(server.id);
    try {
      await onUpsertMcpServer({
        ...server,
        enabled: nextEnabled
      });
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setTogglingMcpId(null);
    }
  };

  const handleTestMcpServer = async (id: string) => {
    if (!onTestMcpServer) {
      return;
    }
    onError(null);
    setTestingMcpId(id);
    try {
      await onTestMcpServer(id);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setTestingMcpId(null);
    }
  };

  const handleRemoveMcpServer = async (id: string) => {
    if (!onRemoveMcpServer) {
      return;
    }
    onError(null);
    setRemovingMcpId(id);
    try {
      await onRemoveMcpServer(id);
    } catch (err) {
      onError(err instanceof Error ? err.message : String(err));
    } finally {
      setRemovingMcpId(null);
    }
  };

  return (
    <div className="flex flex-col gap-9">
      {/* Group 1: Configured Extensions */}
      <div className="flex flex-col">
        <div className={FLAT_SECTION_HEADING_CLASS}>
          {zh ? '已配置扩展工具' : 'Configured Extensions'}
        </div>
        <div>
          {effectiveMcpServers.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-1.5 py-9 text-center">
              <Plugs size={18} weight="regular" className="text-[var(--ink-muted)]" aria-hidden="true" />
              <span className="text-[13px] font-medium text-[var(--ink-primary)]">
                {m.settings.mcpEmpty}
              </span>
              <span className="max-w-[420px] text-[12px] leading-relaxed text-[var(--ink-muted)]">
                {m.settings.mcpEmptyHint}
              </span>
            </div>
          ) : (
            <div className="flex flex-col divide-y divide-[var(--edge-whisper)]">
              {effectiveMcpServers.map((server) => {
                const status = mcpStatusById.get(server.id);
                const isTesting = testingMcpId === server.id;
                const isRemoving = removingMcpId === server.id;
                const isToggling = togglingMcpId === server.id;
                const endpointSummary =
                  server.transport === 'stdio'
                    ? [server.command ?? '', ...(server.args ?? [])]
                        .filter((part) => part.length > 0)
                        .join(' ')
                    : (server.url ?? '');

                return (
                  <div
                    key={server.id}
                    className="flex flex-wrap items-center justify-between gap-4 py-4"
                  >
                    <div className="min-w-0 flex-1 flex flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-[13px] font-medium text-[var(--ink-primary)]">
                          {server.name}
                        </span>
                        <span className="rounded bg-[var(--surface-field)] px-1.5 py-0.5 font-mono text-[10.5px] uppercase text-[var(--ink-secondary)]">
                          {server.transport}
                        </span>
                        {status?.connected ? (
                          <span
                            title={status.toolNames.join(', ') || undefined}
                            className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--tone-emerald)]"
                          >
                            <span className="fg-dot" data-state="WORKING" aria-hidden="true" />
                            <span>{m.settings.mcpConnected(status.toolCount)}</span>
                          </span>
                        ) : status?.lastError ? (
                          <span
                            title={status.lastError}
                            className="inline-flex min-w-0 items-center gap-1.5 text-[11.5px] font-medium text-[var(--tone-rose)]"
                          >
                            <span className="fg-dot" data-state="PAUSED" aria-hidden="true" />
                            <span className="max-w-[240px] truncate">
                              {m.settings.mcpFailed} · {status.lastError}
                            </span>
                          </span>
                        ) : (
                          <span className="text-[11.5px] text-[var(--ink-muted)]">
                            {m.settings.mcpNotTested}
                          </span>
                        )}
                      </div>
                      {endpointSummary && (
                        <span
                          title={endpointSummary}
                          className="truncate font-mono text-[11.5px] text-[var(--ink-muted)]"
                        >
                          {endpointSummary}
                        </span>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        disabled={isTesting || !onTestMcpServer}
                        onClick={() => void handleTestMcpServer(server.id)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--surface-field)] px-2.5 py-1 text-[12px] font-medium text-[var(--ink-primary)] hover:bg-[var(--surface-active)] disabled:opacity-45 disabled:cursor-not-allowed transition-colors cursor-pointer"
                      >
                        {isTesting && (
                          <CircleNotch
                            size={12}
                            weight="bold"
                            className="animate-spin"
                            aria-hidden="true"
                          />
                        )}
                        <span>{isTesting ? m.settings.mcpTesting : m.settings.mcpTest}</span>
                      </button>

                      <button
                        type="button"
                        disabled={isRemoving || !onRemoveMcpServer}
                        aria-label={`${m.common.delete} ${server.name}`}
                        title={m.common.delete}
                        onClick={() => void handleRemoveMcpServer(server.id)}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[var(--ink-muted)] hover:bg-[var(--tone-rose-soft)] hover:text-[var(--tone-rose)] disabled:opacity-45 transition-colors cursor-pointer"
                      >
                        <Trash size={13} weight="regular" aria-hidden="true" />
                      </button>

                      <Switch
                        checked={server.enabled}
                        disabled={isToggling || !onUpsertMcpServer}
                        ariaLabel={`${server.name} ${server.enabled ? m.common.enabled : m.common.disabled}`}
                        onCheckedChange={(checked) => void handleToggleMcpServer(server, checked)}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Group 2: Add Server */}
      <div className="flex flex-col">
        <div className={FLAT_SECTION_HEADING_CLASS}>{m.settings.mcpAddServer}</div>
        <div className="flex flex-col gap-3.5 pt-4">
          <div className="grid grid-cols-[minmax(0,1fr)_148px] items-end gap-2.5">
            <label className="flex min-w-0 flex-col gap-1">
              <span className="text-[12px] font-medium text-[var(--ink-secondary)]">
                {m.settings.mcpName}
              </span>
              <input
                type="text"
                value={mcpNameDraft}
                onChange={(e) => setMcpNameDraft(e.target.value)}
                placeholder={m.settings.mcpNamePlaceholder}
                className={`w-full px-3 py-1.5 text-[12.5px] ${INPUT_FIELD_CLASS}`}
              />
            </label>

            <div className="flex flex-col gap-1">
              <span className="text-[12px] font-medium text-[var(--ink-secondary)]">
                {m.settings.mcpTransport}
              </span>
              <SegmentedControl
                ariaLabel={m.settings.mcpTransport}
                value={mcpTransportDraft}
                options={[
                  { value: 'stdio' as const, label: 'stdio' },
                  { value: 'http' as const, label: 'HTTP' }
                ]}
                onChange={setMcpTransportDraft}
                fullWidth
              />
            </div>
          </div>

          {mcpTransportDraft === 'stdio' ? (
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-2.5">
              <label className="flex min-w-0 flex-col gap-1">
                <span className="text-[12px] font-medium text-[var(--ink-secondary)]">
                  {m.settings.mcpCommand}
                </span>
                <input
                  type="text"
                  value={mcpCommandDraft}
                  onChange={(e) => setMcpCommandDraft(e.target.value)}
                  placeholder={m.settings.mcpCommandPlaceholder}
                  className={`w-full px-3 py-1.5 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
                />
              </label>
              <label className="flex min-w-0 flex-col gap-1">
                <span className="text-[12px] font-medium text-[var(--ink-secondary)]">
                  {m.settings.mcpArgs}
                </span>
                <input
                  type="text"
                  value={mcpArgsDraft}
                  onChange={(e) => setMcpArgsDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && !e.nativeEvent.isComposing && canSubmitAddMcp) {
                      e.preventDefault();
                      void handleAddMcpServer();
                    }
                  }}
                  placeholder={m.settings.mcpArgsPlaceholder}
                  className={`w-full px-3 py-1.5 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
                />
              </label>
            </div>
          ) : (
            <label className="flex flex-col gap-1">
              <span className="text-[12px] font-medium text-[var(--ink-secondary)]">
                {m.settings.mcpUrl}
              </span>
              <input
                type="url"
                value={mcpUrlDraft}
                onChange={(e) => setMcpUrlDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing && canSubmitAddMcp) {
                    e.preventDefault();
                    void handleAddMcpServer();
                  }
                }}
                placeholder={m.settings.mcpUrlPlaceholder}
                className={`w-full px-3 py-1.5 font-mono text-[12.5px] ${INPUT_FIELD_CLASS}`}
              />
            </label>
          )}

          <div className="flex justify-end pt-1">
            <button
              type="button"
              disabled={!canSubmitAddMcp}
              onClick={() => void handleAddMcpServer()}
              className="rounded-lg bg-[var(--accent)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--accent-contrast)] hover:bg-[var(--accent-hover)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              {busyAddMcp ? m.common.saving : m.settings.mcpAddServer}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
