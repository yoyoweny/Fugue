import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import {
  registerRuntimeObserver,
  type RuntimeObserver
} from '@fugue/client-core';
import {
  GeneralSettingsPanel,
  type GeneralSettingsPanelProps
} from './components/settings/GeneralSettingsPanel';

const MOCK_OVERLAY_OBSERVER: RuntimeObserver = {
  trackEvent() {},
  trackMetric() {},
  trackError() {},
  async submitDiagnosticBundle() {
    return { submitted: true, bundleId: 'DIAG-A1B2C' };
  },
  async flush() {},
  setEnabled() {},
  isEnabled() {
    return true;
  }
};

function createBaseProps(locale: 'zh-CN' | 'en'): GeneralSettingsPanelProps {
  return {
    locale,
    resetNonce: 0,
    themePreference: 'dark',
    localePreference: locale,
    sendShortcut: 'enter',
    onChangeTheme: () => undefined,
    onChangeLocale: () => undefined,
    onChangeSendShortcut: () => undefined,
    onUpdateGeneralPreferences: async () => undefined,
    onError: () => undefined
  };
}

afterEach(() => {
  registerRuntimeObserver(null);
});

describe('Desktop GeneralSettingsPanel — DiagnosticsSection open-core vs overlay gating', () => {
  it('hides Row 2 remote analytics toggle completely in community OSS builds while keeping Export Redacted Diagnostics visible', () => {
    const htmlZh = renderToStaticMarkup(createElement(GeneralSettingsPanel, createBaseProps('zh-CN')));
    expect(htmlZh).toContain('诊断与反馈');
    expect(htmlZh).toContain('导出脱敏诊断包');
    expect(htmlZh).not.toContain('diagnostics-remote-toggle-row');
    expect(htmlZh).not.toContain('匿名使用统计与崩溃诊断');
    expect(htmlZh).not.toContain('仅记录匿名功能频次');

    const htmlEn = renderToStaticMarkup(createElement(GeneralSettingsPanel, createBaseProps('en')));
    expect(htmlEn).toContain('Diagnostics &amp; Privacy');
    expect(htmlEn).toContain('Export Redacted Diagnostics');
    expect(htmlEn).not.toContain('diagnostics-remote-toggle-row');
    expect(htmlEn).not.toContain('Anonymous Usage &amp; Crash Diagnostics');
  });

  it('renders Row 2 with exact frozen bilingual disclosure copy when an external runtime observer is attached', () => {
    registerRuntimeObserver(MOCK_OVERLAY_OBSERVER);

    const htmlZh = renderToStaticMarkup(createElement(GeneralSettingsPanel, createBaseProps('zh-CN')));
    expect(htmlZh).toContain('diagnostics-remote-toggle-row');
    expect(htmlZh).toContain('匿名使用统计与崩溃诊断');
    expect(htmlZh).toContain(
      '仅记录匿名功能频次、耗时与脱敏错误指纹；绝不收集对话内容、代码、路径或密钥'
    );

    const htmlEn = renderToStaticMarkup(createElement(GeneralSettingsPanel, createBaseProps('en')));
    expect(htmlEn).toContain('diagnostics-remote-toggle-row');
    expect(htmlEn).toContain('Anonymous Usage &amp; Crash Diagnostics');
    expect(htmlEn).toContain(
      'Logs anonymous feature counts, timings, and redacted error fingerprints only; never collects chats, code, paths, or keys'
    );
  });
});
