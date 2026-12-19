import * as M from '@netcatty/plugin-sdk/semantic';
import React, { useEffect, useState } from 'react';
import { DEFAULT_ALERT_THRESHOLDS, isAlertMuted } from '../../domain/alerts';
import { formatRelativeAge } from '../../domain/formatting';
import type { I18nKey, MonitorLocale } from '../../domain/i18n';
import type { AlertEvent, AlertMetric, AlertMuteRule, AlertThresholds } from '../../domain/types';

export interface AlertsTabProps {
  alerts: AlertEvent[];
  mutes?: readonly AlertMuteRule[];
  thresholds: AlertThresholds;
  panelName?: string | null;
  hasPanelOverrides?: boolean;
  hostFilterId?: string | null;
  now?: number;
  locale: MonitorLocale;
  t: (key: I18nKey) => string;
  onSaveThresholds: (next: AlertThresholds) => void;
  onSavePanelOverrides?: (next: AlertThresholds | null) => void;
  onAckAlert: (id: string) => void;
  onAckAll: (hostId?: string | null) => void;
  onClearResolved: (hostId?: string | null) => void;
  onMuteAlert?: (options: { hostId?: string | null; metric?: AlertMetric | null; durationMinutes: 15 | 60 | 1440; label?: string }) => void;
  onRemoveMute?: (muteId: string) => void;
}

export default function AlertsTab({
  alerts,
  mutes = [],
  thresholds,
  panelName,
  hasPanelOverrides = false,
  hostFilterId,
  now = Date.now(),
  locale,
  t,
  onSaveThresholds,
  onSavePanelOverrides,
  onAckAlert,
  onAckAll,
  onClearResolved,
  onMuteAlert,
  onRemoveMute,
}: AlertsTabProps) {
  const [draft, setDraft] = useState<AlertThresholds>(thresholds);
  const [usePanelScope, setUsePanelScope] = useState<boolean>(hasPanelOverrides);

  // Sync draft when persisted/panel thresholds hydrate or switch
  useEffect(() => {
    setDraft(thresholds);
  }, [thresholds]);

  useEffect(() => {
    setUsePanelScope(hasPanelOverrides);
  }, [hasPanelOverrides]);

  const visibleAlerts = hostFilterId ? alerts.filter((a) => a.hostId === hostFilterId) : alerts;
  const activeMutes = mutes.filter((m) => m.expiresAt > now && (!hostFilterId || !m.hostId || m.hostId === hostFilterId));

  const setNum = (key: keyof AlertThresholds, raw: string) => {
    const val = Number(raw);
    if (!Number.isFinite(val)) return;
    setDraft((prev) => ({ ...prev, [key]: val }));
  };

  const handleSave = () => {
    if (usePanelScope && onSavePanelOverrides) {
      onSavePanelOverrides(draft);
    } else {
      onSaveThresholds(draft);
    }
  };

  const thresholdPairs: Array<{ title: string; warnKey: keyof AlertThresholds; critKey: keyof AlertThresholds }> = [
    { title: `${t('metricCpu')} (%)`, warnKey: 'cpuWarning', critKey: 'cpuCritical' },
    { title: t('thresholdIowait'), warnKey: 'iowaitWarning', critKey: 'iowaitCritical' },
    { title: `${t('metricMemory')} (%)`, warnKey: 'memoryWarning', critKey: 'memoryCritical' },
    { title: `${t('metricSwap')} (%)`, warnKey: 'swapWarning', critKey: 'swapCritical' },
    { title: `${t('metricDisk')} (%)`, warnKey: 'diskWarning', critKey: 'diskCritical' },
    { title: t('thresholdInode'), warnKey: 'inodeWarning', critKey: 'inodeCritical' },
    { title: `${t('metricLoad')} (× cores)`, warnKey: 'loadPerCoreWarning', critKey: 'loadPerCoreCritical' },
    { title: t('thresholdNetDrops'), warnKey: 'netDropsWarning', critKey: 'netDropsCritical' },
    { title: `${t('metricLatency')} (ms)`, warnKey: 'latencyWarningMs', critKey: 'latencyCriticalMs' },
  ];

  return (
    <M.ScrollArea layout={{ flex: 1, minHeight: 0, width: '100%', px: 16, py: 14 }}>
      <M.Stack direction="col" gap={12} layout={{ width: '100%' }}>
        {/* Incident Timeline */}
        <M.Card padding={14} layout={{ gap: 10, radius: 'md' }}>
          <M.Stack direction="row" gap={8} align="center" justify="between">
            <M.Text variant="h3" weight="semibold">
              {t('incidentTimeline')} ({visibleAlerts.filter((a) => !a.resolvedAt).length})
            </M.Text>
            <M.Stack direction="row" gap={6} align="center" wrap>
              <M.Button onClick={() => onAckAll(hostFilterId)} size="xs" variant="secondary">
                {t('acknowledgeAll')}
              </M.Button>
              <M.Button onClick={() => onClearResolved(hostFilterId)} size="xs" variant="secondary">
                {t('clearResolved')}
              </M.Button>
            </M.Stack>
          </M.Stack>

          {activeMutes.length > 0 && (
            <M.Stack direction="row" gap={6} align="center" wrap>
              <M.Text variant="caption" size="xs" tone="muted">{t('activeMutes')}:</M.Text>
              {activeMutes.map((m) => {
                const minsLeft = Math.max(1, Math.ceil((m.expiresAt - now) / 60_000));
                return (
                  <M.Badge key={m.id} size="xs" tone="muted">
                    <M.Text variant="caption" size="xs">
                      {m.label || `${m.hostId ?? 'All'} · ${m.metric ?? 'All'}`} ({minsLeft}m)
                    </M.Text>
                    {onRemoveMute && (
                      <M.Button onClick={() => onRemoveMute(m.id)} size="xs" variant="ghost">
                        ×
                      </M.Button>
                    )}
                  </M.Badge>
                );
              })}
            </M.Stack>
          )}

          {visibleAlerts.length === 0 ? (
            <M.Text variant="caption" tone="muted">{t('noAlerts')}</M.Text>
          ) : (
            <M.Stack direction="col" gap={6}>
              {visibleAlerts.map((ev) => {
                const muted = isAlertMuted(ev, mutes, now);
                const rowSurface = ev.resolvedAt
                  ? 'subtle'
                  : ev.severity === 'critical'
                    ? 'danger-soft'
                    : 'warning-soft';
                return (
                  <M.Stack
                    key={ev.id}
                    direction="row"
                    gap={10}
                    align="center"
                    justify="between"
                    layout={{
                      px: 12,
                      py: 9,
                      surface: rowSurface,
                      border: 'all',
                      radius: 'sm',
                      opacity: ev.resolvedAt ? 0.65 : 1,
                    }}
                  >
                    <M.Stack direction="col" gap={3} layout={{ flex: 1, minWidth: 0 }}>
                      <M.Stack direction="row" gap={6} align="center" wrap>
                        <M.Badge size="xs" tone={ev.severity === 'critical' ? 'danger' : 'warning'}>
                          {ev.severity.toUpperCase()}
                        </M.Badge>
                        <M.Text variant="body" size="sm" weight="semibold">{ev.message}</M.Text>
                        {ev.resolvedAt && <M.Badge size="xs" tone="success">RESOLVED</M.Badge>}
                        {muted && !ev.resolvedAt && <M.Badge size="xs" tone="muted">{t('mutedLabel')}</M.Badge>}
                      </M.Stack>
                      <M.Text variant="mono" size="xs" tone="muted">
                        {formatRelativeAge(ev.at, now, locale)}
                        {ev.threshold != null ? ` · threshold ${ev.threshold}` : ''}
                      </M.Text>
                    </M.Stack>
                    {!ev.resolvedAt && (
                      <M.Stack direction="row" gap={4} align="center" wrap layout={{ flexShrink: 0 }}>
                        {!ev.acknowledged && (
                          <M.Button onClick={() => onAckAlert(ev.id)} size="xs" variant="secondary">
                            {t('acknowledge')}
                          </M.Button>
                        )}
                        {onMuteAlert && !muted && (
                          <>
                            <M.Button
                              onClick={() =>
                                onMuteAlert({
                                  hostId: ev.hostId,
                                  metric: ev.metric,
                                  durationMinutes: 15,
                                  label: `${ev.hostLabel}:${ev.metric}`,
                                })
                              }
                              size="xs"
                              variant="ghost"
                            >
                              {t('mute15m')}
                            </M.Button>
                            <M.Button
                              onClick={() =>
                                onMuteAlert({
                                  hostId: ev.hostId,
                                  metric: ev.metric,
                                  durationMinutes: 60,
                                  label: `${ev.hostLabel}:${ev.metric}`,
                                })
                              }
                              size="xs"
                              variant="ghost"
                            >
                              {t('mute1h')}
                            </M.Button>
                            <M.Button
                              onClick={() =>
                                onMuteAlert({
                                  hostId: ev.hostId,
                                  metric: ev.metric,
                                  durationMinutes: 1440,
                                  label: `${ev.hostLabel}:${ev.metric}`,
                                })
                              }
                              size="xs"
                              variant="ghost"
                            >
                              {t('mute24h')}
                            </M.Button>
                          </>
                        )}
                      </M.Stack>
                    )}
                  </M.Stack>
                );
              })}
            </M.Stack>
          )}
        </M.Card>

        {/* Threshold & Hysteresis Configuration */}
        <M.Card padding={14} layout={{ gap: 10, radius: 'md' }}>
          <M.Stack direction="row" gap={8} align="center" wrap justify="between">
            <M.Stack direction="col" gap={4}>
              <M.Text variant="h3" weight="semibold">{t('alertRulesTitle')}</M.Text>
              {panelName && onSavePanelOverrides && (
                <M.Stack direction="row" gap={7} align="center">
                  <M.Checkbox
                    checked={usePanelScope}
                    onChange={(checked) => {
                      setUsePanelScope(checked);
                      if (!checked) onSavePanelOverrides(null);
                    }}
                  />
                  <M.Text variant="caption" tone="muted">
                    {t('panelOverrideEnable')} ({panelName})
                  </M.Text>
                </M.Stack>
              )}
            </M.Stack>
            <M.Stack direction="row" gap={6} align="center" wrap>
              {usePanelScope && onSavePanelOverrides && (
                <M.Button
                  onClick={() => {
                    setUsePanelScope(false);
                    onSavePanelOverrides(null);
                  }}
                  size="xs"
                  variant="secondary"
                >
                  {t('panelOverrideReset')}
                </M.Button>
              )}
              <M.Button
                onClick={() => {
                  setDraft({ ...DEFAULT_ALERT_THRESHOLDS });
                  if (usePanelScope && onSavePanelOverrides) {
                    onSavePanelOverrides({ ...DEFAULT_ALERT_THRESHOLDS });
                  } else {
                    onSaveThresholds({ ...DEFAULT_ALERT_THRESHOLDS });
                  }
                }}
                size="xs"
                variant="secondary"
              >
                {t('resetDefaults')}
              </M.Button>
              <M.Button onClick={handleSave} size="xs" variant="primary">
                {t('saveThresholds')}
              </M.Button>
            </M.Stack>
          </M.Stack>

          <M.Grid columns={3} gap={10} layout={{ width: '100%' }}>
            {thresholdPairs.map(({ title, warnKey, critKey }) => (
              <M.Box key={warnKey} surface="subtle" radius="sm" layout={{ p: 10, gap: 6 }}>
                <M.Text variant="body" size="sm" weight="semibold">{title}</M.Text>
                <M.Grid columns={2} gap={8} layout={{ width: '100%' }}>
                  <M.Stack direction="col" gap={3}>
                    <M.Text variant="caption" size="xs" tone="muted">{t('thresholdWarn')}</M.Text>
                    <M.Input size="sm" onChange={(e) => setNum(warnKey, e)} value={String(draft[warnKey])} type="number" layout={{ width: '100%' }} />
                  </M.Stack>
                  <M.Stack direction="col" gap={3}>
                    <M.Text variant="caption" size="xs" tone="muted">{t('thresholdCrit')}</M.Text>
                    <M.Input size="sm" onChange={(e) => setNum(critKey, e)} value={String(draft[critKey])} type="number" layout={{ width: '100%' }} />
                  </M.Stack>
                </M.Grid>
              </M.Box>
            ))}

            <M.Box surface="subtle" radius="sm" layout={{ p: 10, gap: 6 }}>
              <M.Text variant="body" size="sm" weight="semibold">{t('thresholdConsecutive')}</M.Text>
              <M.Stack direction="col" gap={3}>
                <M.Text variant="caption" size="xs" tone="muted">1–10</M.Text>
                <M.Input size="sm" onChange={(e) => setNum('consecutivePolls', e)} value={String(draft.consecutivePolls)} type="number" layout={{ width: 96 }} />
              </M.Stack>
            </M.Box>
          </M.Grid>

          <M.Stack direction="row" gap={7} align="center" layout={{ pt: 2 }}>
            <M.Checkbox checked={draft.alertOnOffline} onChange={(e) => setDraft((prev) => ({ ...prev, alertOnOffline: e }))} />
            <M.Text variant="body" size="sm">{t('thresholdOffline')}</M.Text>
          </M.Stack>
        </M.Card>
      </M.Stack>
    </M.ScrollArea>
  );
}
