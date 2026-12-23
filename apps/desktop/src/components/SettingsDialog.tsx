import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowsClockwise,
  Cpu,
  ShieldCheck,
  SlidersHorizontal,
  Sparkle,
  Wrench
} from '@phosphor-icons/react';
import type { ProviderModelConfigItem } from '@fugue/protocol';
import { getMessages } from '../i18n';
import { ModelConfigPanel } from './ModelConfigModal';
import { FugueMark } from './ui/FugueMark';
import { SettingsSectionContent } from './settings/dialog/SettingsSectionContent';
import {
  normalizeSettingsSection,
  resolveInitialProviderSelection,
  resolveModelProviderLabel,
  resolveSkillsKbSubTab,
  type CanonicalSettingsSection,
  type SettingsDialogProps,
  type SettingsSection
} from './settings/dialog/types';
import { useSettingsDialogFocus } from './settings/dialog/useSettingsDialogFocus';
import type { ProviderSelectionId } from './settings/shared';

export type { SettingsDialogProps, SettingsSection };

export function SettingsDialog(props: SettingsDialogProps) {
  const {
    open,
    macOverlay = false,
    initialSection = 'general',
    initialProviderId = null,
    notice = null,
    locale,
    credentials,
    providerAccounts,
    bridges,
    acpAgents,
    configuredModels,
    onClose,
    onUpdateModelConfig,
    onConfigureAcpAgent,
    onCheckAcpAgentUpdates
  } = props;

  const m = getMessages(locale);
  const zh = locale === 'zh-CN';

  const [section, setSection] = useState<CanonicalSettingsSection>(() =>
    normalizeSettingsSection(initialSection)
  );
  const [skillsKbInitialTab, setSkillsKbInitialTab] = useState<'skills' | 'knowledge'>(() =>
    resolveSkillsKbSubTab(initialSection)
  );
  const [selectedProvider, setSelectedProvider] = useState<ProviderSelectionId>(() =>
    resolveInitialProviderSelection({
      initialSection: normalizeSettingsSection(initialSection),
      initialProviderId,
      configuredModels,
      providerAccounts,
      credentials,
      bridges,
      acpAgents,
      hasAcpConfigHandler: Boolean(onConfigureAcpAgent)
    })
  );
  const [editingModel, setEditingModel] = useState<ProviderModelConfigItem | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resetNonce, setResetNonce] = useState(0);
  const wasOpenRef = useRef(false);
  const checkedAcpUpdatesForOpenRef = useRef(false);
  const onCheckAcpAgentUpdatesRef = useRef(onCheckAcpAgentUpdates);
  onCheckAcpAgentUpdatesRef.current = onCheckAcpAgentUpdates;
  const dialogRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    if (!justOpened) return;

    const canonical = normalizeSettingsSection(initialSection);
    setSection(canonical);
    setSkillsKbInitialTab(resolveSkillsKbSubTab(initialSection));
    setEditingModel(null);
    setError(null);
    setResetNonce((n) => n + 1);
    setSelectedProvider(
      resolveInitialProviderSelection({
        initialSection: canonical,
        initialProviderId,
        configuredModels,
        providerAccounts,
        credentials,
        bridges,
        acpAgents,
        hasAcpConfigHandler: Boolean(onConfigureAcpAgent)
      })
    );
  }, [
    open,
    initialSection,
    initialProviderId,
    configuredModels,
    providerAccounts,
    credentials,
    bridges,
    acpAgents,
    onConfigureAcpAgent
  ]);

  useEffect(() => {
    if (!open) {
      checkedAcpUpdatesForOpenRef.current = false;
      return;
    }
    if (
      section === 'models' &&
      !checkedAcpUpdatesForOpenRef.current &&
      onCheckAcpAgentUpdatesRef.current
    ) {
      checkedAcpUpdatesForOpenRef.current = true;
      void Promise.resolve(onCheckAcpAgentUpdatesRef.current()).catch(() => undefined);
    }
  }, [open, section]);

  useSettingsDialogFocus({
    open,
    dialogRef,
    hasEditingModel: editingModel !== null,
    onDismissEditingModel: () => setEditingModel(null),
    onClose
  });

  if (!open) {
    return null;
  }

  const navItems: ReadonlyArray<{
    id: CanonicalSettingsSection;
    label: string;
    icon: typeof SlidersHorizontal;
  }> = [
    { id: 'general', label: m.settings.navGeneral, icon: SlidersHorizontal },
    { id: 'models', label: m.settings.navModelsEngines, icon: Cpu },
    { id: 'permissions', label: m.settings.permissionsNav, icon: ShieldCheck },
    { id: 'skills-kb', label: m.settings.navSkillsKnowledge, icon: Sparkle },
    { id: 'advanced', label: m.settings.navAdvancedLabs, icon: Wrench }
  ];

  const isInlineModelDetail = section === 'models' && editingModel !== null;
  const contentMaxWidth =
    section === 'models' ? 'max-w-[880px]' : section === 'skills-kb' ? 'max-w-[780px]' : 'max-w-[680px]';

  const sectionHeading =
    section === 'general'
      ? m.settings.navGeneral
      : section === 'models'
        ? m.settings.navModelsEngines
        : section === 'permissions'
          ? m.permissions.title
          : section === 'skills-kb'
            ? m.settings.navSkillsKnowledge
            : m.settings.navAdvancedLabs;

  const sectionSubtitle =
    section === 'permissions'
      ? m.permissions.subtitle
      : section === 'skills-kb'
        ? zh
          ? '统一管理技能（SKILL.md）、持久记忆（MEMORY.md）与全局知识库检索配置。'
          : 'Manage SKILL.md workflows, persistent MEMORY.md rules, and global knowledge retrieval.'
        : section === 'advanced'
          ? zh
            ? '管理实验室特性、扩展工具（MCP）、软件更新频道与本地数据诊断。'
            : 'Configure Labs toggles, Extensions (MCP), update channels, and local data diagnostics.'
          : null;

  return (
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-label={m.settings.title}
      tabIndex={-1}
      onKeyDown={(event) => event.stopPropagation()}
      className="fixed inset-0 z-40 grid h-[100dvh] grid-cols-[192px_minmax(0,1fr)] bg-[var(--surface-canvas)] text-[var(--ink-primary)] outline-none"
    >
      {/* Left 192px Quiet Warm Atelier Rail */}
      <aside className="flex min-h-0 flex-col border-r border-[var(--edge-whisper)] bg-[var(--surface-rail)] select-none">
        <div
          className={`fg-drag-region flex h-[40px] shrink-0 items-center justify-end pr-3.5 ${macOverlay ? 'pl-[76px]' : 'pl-3.5 justify-start'}`}
        >
          <span className="pointer-events-none inline-flex items-center gap-1.5 text-[var(--ink-primary)]">
            <FugueMark size={14} />
            <span className="text-[13px] font-semibold tracking-[-0.015em]">Fugue</span>
          </span>
        </div>

        <div className="px-3 pt-1 pb-2">
          <button
            type="button"
            onClick={onClose}
            className="fg-no-drag inline-flex h-8 w-full items-center justify-between gap-2 whitespace-nowrap rounded-[10px] bg-[var(--surface-elevated)]/90 px-3 text-[12.5px] font-medium text-[var(--ink-secondary)] ring-1 ring-inset ring-[var(--edge-whisper)] shadow-[0_1px_2px_var(--shadow-composer-key)] hover:bg-[var(--surface-elevated)] hover:text-[var(--ink-primary)] transition-colors duration-150 cursor-pointer"
          >
            <span className="inline-flex items-center gap-1.5">
              <ArrowLeft size={13} weight="regular" aria-hidden="true" />
              <span>{m.settings.backToWorkbench}</span>
            </span>
            <span className="font-mono text-[10.5px] text-[var(--ink-muted)]">Esc</span>
          </button>
        </div>

        <nav
          role="tablist"
          aria-label={m.settings.title}
          data-testid="settings-nav"
          className="fg-scroll-contain flex flex-1 min-h-0 flex-col gap-1 overflow-y-auto px-3 pt-2 pb-5"
        >
          <div className="px-2.5 pb-1.5 text-[11px] font-medium tracking-[0.02em] text-[var(--ink-muted)]">
            {zh ? '偏好设置' : m.settings.title}
          </div>
          {navItems.map(({ id, label, icon: Icon }) => {
            const selected = section === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                data-settings-tab={id}
                aria-selected={selected}
                onClick={() => {
                  setSection(id);
                  setEditingModel(null);
                  setError(null);
                }}
                className={`flex h-9 items-center gap-2.5 rounded-[10px] px-2.5 text-left text-[13px] transition-colors duration-150 cursor-pointer ${
                  selected
                    ? 'bg-[var(--surface-active)] font-medium text-[var(--ink-primary)]'
                    : 'text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]'
                }`}
              >
                <Icon
                  size={15}
                  weight={selected ? 'fill' : 'regular'}
                  className={selected ? 'text-[var(--accent-ink)]' : 'text-[var(--ink-muted)]'}
                  aria-hidden="true"
                />
                <span className="truncate">{label}</span>
              </button>
            );
          })}
        </nav>
      </aside>

      {/* Right Airy Scrollable Canvas */}
      <div className="flex min-w-0 min-h-0 flex-col bg-[var(--surface-canvas)]">
        <div className="fg-drag-region h-[36px] shrink-0" />

        <div className="fg-scroll-contain flex-1 min-h-0 overflow-y-auto px-8 pt-2 pb-16">
          {isInlineModelDetail && editingModel ? (
            <ModelConfigPanel
              locale={locale}
              model={editingModel}
              providerLabel={resolveModelProviderLabel(editingModel, selectedProvider, locale)}
              onBack={() => setEditingModel(null)}
              onSave={onUpdateModelConfig}
            />
          ) : (
            <div className={`mx-auto flex w-full flex-col gap-5 ${contentMaxWidth}`}>
              <header
                className={`flex flex-col gap-1 ${
                  section === 'models' ? 'border-b border-[var(--edge-whisper)] pb-3.5' : ''
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <h1 className="font-editorial text-[22px] font-semibold tracking-[-0.02em] text-[var(--ink-primary)]">
                      {sectionHeading}
                    </h1>
                    {section === 'models' && (
                      <span className="rounded-full bg-[var(--surface-rail)] px-2.5 py-0.5 text-[11.5px] text-[var(--ink-secondary)] ring-1 ring-inset ring-[var(--edge-whisper)]">
                        {zh ? '本机智能体优先 · 免 API 密钥' : 'Local Agents first · No API key'}
                      </span>
                    )}
                  </div>
                  {section === 'models' && props.onScanLocalAcpAgents && (
                    <button
                      type="button"
                      data-testid="settings-scan-local-agents-btn"
                      disabled={Boolean(props.acpScanning)}
                      onClick={() => {
                        setError(null);
                        void Promise.resolve(props.onScanLocalAcpAgents?.()).catch((err) =>
                          setError(err instanceof Error ? err.message : String(err))
                        );
                      }}
                      className="inline-flex items-center gap-1.5 rounded-full bg-[var(--surface-elevated)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--ink-primary)] ring-1 ring-inset ring-[var(--edge-subtle)] shadow-[0_1px_2px_var(--shadow-composer-key)] hover:bg-[var(--surface-field)] disabled:opacity-50 transition-colors duration-150 cursor-pointer"
                    >
                      <ArrowsClockwise
                        size={13}
                        weight="regular"
                        className={props.acpScanning ? 'animate-spin' : ''}
                        aria-hidden="true"
                      />
                      <span>{props.acpScanning ? m.settings.detecting : m.settings.scanLocalAgentsNow}</span>
                    </button>
                  )}
                </div>
                {sectionSubtitle && (
                  <p className="text-[13px] leading-relaxed text-[var(--ink-muted)]">
                    {sectionSubtitle}
                  </p>
                )}
              </header>

              {notice && section === 'models' && (
                <div
                  role="status"
                  className="rounded-xl bg-[var(--accent-soft)] px-4 py-3 text-[12.5px] text-[var(--accent-ink)]"
                >
                  {notice}
                </div>
              )}

              {error && (
                <div
                  role="alert"
                  className="rounded-xl bg-[var(--tone-rose-soft)] px-4 py-3 text-[12.5px] text-[var(--tone-rose)]"
                >
                  {error}
                </div>
              )}

              <SettingsSectionContent
                section={section}
                resetNonce={resetNonce}
                selectedProvider={selectedProvider}
                skillsKbInitialTab={skillsKbInitialTab}
                dialogProps={props}
                onSelectProvider={(nextId) => {
                  setEditingModel(null);
                  setSelectedProvider(nextId);
                }}
                onEditModel={setEditingModel}
                onModelRemoved={(modelId) =>
                  setEditingModel((prev) => (prev?.modelId === modelId ? null : prev))
                }
                onError={setError}
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
