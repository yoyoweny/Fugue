import React from 'react';
import { Text, View } from 'react-native';
import type { SwarmBoardEntry, SwarmWorkerStatus } from '../../core';
import { formatCompactModelShortName, type MobileStrings } from '../../i18n/mobile-i18n';
import { STUDIO_METRICS, type StudioPalette } from '../../theme/monochrome-studio';
import { CheckIcon, ClockIcon, ShieldAlertIcon } from '../MobileIcons';
import { swarmSheetStyles as styles } from './swarm-styles';

function formatCompactTokenCount(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return '0';
  if (tokens < 1000) return String(Math.round(tokens));
  return `${(tokens / 1000).toFixed(1)}k`;
}

function formatBoardClockTime(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '';
  try {
    const d = new Date(timestamp);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
  } catch {
    return '';
  }
}

function renderBoardContentWithMentions(content: string, palette: StudioPalette): React.ReactNode {
  return content.split(/(@[a-zA-Z0-9_-]+)/g).map((part, idx) =>
    part.startsWith('@') && part.length > 1 ? (
      <Text key={idx} style={[styles.mentionToken, { color: palette.accentTint }]}>
        {part}
      </Text>
    ) : (
      part
    )
  );
}

function WorkerStateIndicator({
  worker,
  palette,
  t
}: {
  worker: SwarmWorkerStatus;
  palette: StudioPalette;
  t: MobileStrings;
}) {
  if (worker.state === 'working') {
    return (
      <View style={styles.workerStatusBadge}>
        <View style={[styles.statusDot, { backgroundColor: palette.emerald }]} />
        <Text
          maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
          style={[styles.workerStateLabel, { color: palette.emerald }]}
        >
          {t.swarmWorkerWorkingLabel}
        </Text>
      </View>
    );
  }
  if (worker.state === 'done') {
    return (
      <View style={styles.workerStatusBadge}>
        <CheckIcon size={13} color={palette.emerald} />
      </View>
    );
  }
  if (worker.state === 'error') {
    return (
      <View style={styles.workerStatusBadge}>
        <ShieldAlertIcon size={13} color={palette.rose} />
      </View>
    );
  }
  const fallbackLabel =
    worker.state === 'waiting' ? t.queueBadgeSingle : t.topBarStatusOffline;
  return (
    <View style={styles.workerStatusBadge}>
      <ClockIcon size={12} color={palette.inkMuted} />
      <Text
        maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
        style={[styles.workerStateLabel, { color: palette.inkMuted }]}
      >
        {fallbackLabel}
      </Text>
    </View>
  );
}

export function SwarmWorkersList({
  workers,
  palette,
  t
}: {
  workers: readonly SwarmWorkerStatus[];
  palette: StudioPalette;
  t: MobileStrings;
}) {
  return (
    <View style={styles.listCol}>
      {workers.map((worker, idx) => (
        <View key={worker.agentId}>
          {idx > 0 ? <View style={[styles.hairline, { backgroundColor: palette.hairline }]} /> : null}
          <View style={styles.workerRow}>
            <View style={styles.workerTop}>
              <View style={styles.workerNameGroup}>
                <WorkerStateIndicator worker={worker} palette={palette} t={t} />
                <Text numberOfLines={1} style={[styles.workerName, { color: palette.inkPrimary }]}>
                  @{worker.name}
                </Text>
                {worker.modelId ? (
                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                    style={[styles.workerModel, { color: palette.inkMuted }]}
                  >
                    {formatCompactModelShortName(worker.modelId)}
                  </Text>
                ) : null}
              </View>
              <Text
                maxFontSizeMultiplier={STUDIO_METRICS.maxChromeFontMultiplier}
                style={[
                  styles.workerTelemetry,
                  { color: palette.inkMuted, fontFamily: STUDIO_METRICS.monoFont }
                ]}
              >
                {worker.turnsCompleted}t · {formatCompactTokenCount(worker.tokensUsed)} tok
              </Text>
            </View>
            {worker.roleDirective ? (
              <Text numberOfLines={2} style={[styles.workerRole, { color: palette.inkSecondary }]}>
                {worker.roleDirective}
              </Text>
            ) : null}
          </View>
        </View>
      ))}
    </View>
  );
}

export function SwarmBoardMessagesList({
  boardMessages,
  palette,
  t
}: {
  boardMessages: readonly SwarmBoardEntry[];
  palette: StudioPalette;
  t: MobileStrings;
}) {
  if (boardMessages.length === 0) {
    return (
      <Text style={[styles.emptyText, { color: palette.inkSecondary }]}>
        {t.swarmHiveTabBoard}
      </Text>
    );
  }
  return (
    <View style={styles.listCol}>
      {boardMessages.map((entry, idx) => (
        <View key={entry.seq}>
          {idx > 0 ? <View style={[styles.hairline, { backgroundColor: palette.hairline }]} /> : null}
          <View style={styles.boardEntryRow}>
            <View style={styles.boardMetaTop}>
              <View style={styles.boardAuthorGroup}>
                <Text
                  style={[
                    styles.boardSeq,
                    { color: palette.inkMuted, fontFamily: STUDIO_METRICS.monoFont }
                  ]}
                >
                  #{entry.seq}
                </Text>
                <Text style={[styles.boardAuthor, { color: palette.inkPrimary }]}>
                  @{entry.authorName}
                </Text>
              </View>
              <Text
                style={[
                  styles.boardTimestamp,
                  { color: palette.inkMuted, fontFamily: STUDIO_METRICS.monoFont }
                ]}
              >
                {formatBoardClockTime(entry.timestamp)}
              </Text>
            </View>
            <Text selectable style={[styles.boardContent, { color: palette.inkSecondary }]}>
              {renderBoardContentWithMentions(entry.content, palette)}
            </Text>
          </View>
        </View>
      ))}
    </View>
  );
}
