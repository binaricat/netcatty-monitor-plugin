import * as M from '@netcatty/plugin-sdk/semantic';
import React, { Suspense, lazy, useState } from 'react';

import { evaluateHostHealth, isAlertMuted } from '../domain/alerts';
import { formatLatency } from '../domain/formatting';
import type { I18nKey, MonitorLocale } from '../domain/i18n';
import { ALL_OVERVIEW_WIDGETS, MONITOR_RANGES } from '../domain/panels';
import type {
  AlertEvent,
  AlertMetric,
  AlertMuteRule,
  AlertThresholds,
  HostHealthCheck,
  HostRuntimeState,
  MonitorHostRef,
  MonitorInterval,
  MonitorRangeMinutes,
  OverviewWidgetKey,
} from '../domain/types';
import type { MonitorHostBridge } from '../services/hostBridge';
import { isProbeProtocol, type MonitorEngine } from '../services/monitorEngine';
import { OverviewTab } from './tabs/OverviewTab';

const ProcessesTab = lazy(() => import('./tabs/ProcessesTab'));
const ServicesTab = lazy(() => import('./tabs/ServicesTab'));
const PortsTab = lazy(() => import('./tabs/PortsTab'));
const HealthChecksTab = lazy(() => import('./tabs/HealthChecksTab'));
const AlertsTab = lazy(() => import('./tabs/AlertsTab'));

export type HostDetailTab = 'overview' | 'processes' | 'services' | 'ports' | 'healthChecks' | 'alerts';

const WIDGET_LABEL_KEY: Record<OverviewWidgetKey, I18nKey> = {
  cpuBreakdown: 'widgetCpuBreakdown',
  memoryPsi: 'widgetMemoryPsi',
  networkTcp: 'widgetNetworkTcp',
  diskIoMounts: 'widgetDiskIoMounts',
  perCore: 'widgetPerCore',
  gpuThermals: 'widgetGpuThermals',
  systemSecurity: 'widgetSystemSecurity',
};

export interface HostWorkbenchProps {
  host: MonitorHostRef;
  state: HostRuntimeState | undefined;
  interval: MonitorInterval;
  range: MonitorRangeMinutes;
  alerts: AlertEvent[];
  mutes: readonly AlertMuteRule[];
  healthChecks: HostHealthCheck[];
  thresholds: AlertThresholds;
  panelName?: string | null;
  hasPanelOverrides?: boolean;
  visibleWidgets: readonly OverviewWidgetKey[];
  engine: MonitorEngine;
  bridge: MonitorHostBridge;
  now: number;
  locale: MonitorLocale;
  t: (key: I18nKey) => string;
  onBack: () => void;
  onChangeRange: (range: MonitorRangeMinutes) => void;
  onToggleWidget: (widget: OverviewWidgetKey) => void;
  onRetry: () => void;
  onOpenSession: (mode: 'terminal' | 'sftp' | 'remoteDesktop') => void;
  onExportSnapshot: (format: 'json' | 'md') => void;
  onSaveThresholds: (next: AlertThresholds) => void;
  onSavePanelOverrides?: (next: AlertThresholds | null) => void;
  onSaveHostChecks: (hostId: string, next: HostHealthCheck[]) => void;
  onAckAlert: (id: string) => void;
  onAckAll: (hostId?: string | null) => void;
  onClearResolved: (hostId?: string | null) => void;
  onMuteAlert: (options: { hostId?: string | null; metric?: AlertMetric | null; durationMinutes: 15 | 60 | 1440; label?: string }) => void;
  onRemoveMute: (muteId: string) => void;
}

export default function HostWorkbench({
  host,
  state,
  interval,
  range,
  alerts,
  mutes,
  healthChecks,
  thresholds,
  panelName,
  hasPanelOverrides,
  visibleWidgets,
  engine,
  bridge,
  now,
  locale,
  t,
  onBack,
  onChangeRange,
  onToggleWidget,
  onRetry,
  onOpenSession,
  onExportSnapshot,
  onSaveThresholds,
  onSavePanelOverrides,
  onSaveHostChecks,
  onAckAlert,
  onAckAll,
  onClearResolved,
  onMuteAlert,
  onRemoveMute,
}: HostWorkbenchProps) {
  const [activeTab, setActiveTab] = useState<HostDetailTab>('overview');
  const [widgetsOpen, setWidgetsOpen] = useState(false);
  const isProbe = state?.mode === 'probe' || isProbeProtocol(host.protocol);
  const { health } = evaluateHostHealth(state, thresholds);
  const hostActiveUnacked = alerts.filter(
    (a) => a.hostId === host.hostId && !a.resolvedAt && !a.acknowledged && !isAlertMuted(a, mutes, now),
  );
  const hostHasCritical = hostActiveUnacked.some((a) => a.severity === 'critical');
  const latency = isProbe ? state?.probe?.rttMs : (state?.stats?.latencyMs ?? state?.stats?.responseLatencyMs);

  const tabItems = [
    { id: 'overview', label: t('tabOverview') },
    ...(!isProbe
      ? [
          { id: 'processes', label: t('tabProcesses') },
          { id: 'services', label: t('tabServices') },
          { id: 'ports', label: t('tabNetwork') },
          { id: 'healthChecks', label: t('tabHealthChecks') },
        ]
      : []),
    {
      id: 'alerts',
      label: t('tabAlerts'),
      ...(hostActiveUnacked.length > 0 ? { badge: hostActiveUnacked.length } : {}),
    },
  ];

  return (
    <M.Stack direction="col" layout={{ width: '100%', height: '100%', minHeight: 0, flex: 1 }}>
      {/* Host Inspector Header */}
      <M.Stack direction="row" gap={10} align="center" wrap justify="between" layout={{ minHeight: 48, px: 16, py: 8, border: 'bottom', flexShrink: 0 }}>
        <M.Stack direction="row" gap={10} align="center" wrap>
          <M.Button onClick={onBack} size="sm" variant="ghost">
            ← {t('backToFleet')}
          </M.Button>
          <M.Stack direction="col" gap={1}>
            <M.Text variant="h2" weight="semibold">
              {host.label}
              {host.hostname ? ` (${host.hostname})` : ''}
            </M.Text>
            <M.Text variant="mono" size="xs" tone="muted">
              {state?.stats?.osName || host.os || host.protocol || 'SSH'} · {formatLatency(latency)}
            </M.Text>
          </M.Stack>
          <M.Badge size="sm" tone={health.level === 'healthy' ? 'success' : health.level === 'critical' || health.level === 'offline' ? 'danger' : 'warning'}>
            {health.score}/100
          </M.Badge>
          {state?.stats?.rebootRequired && <M.Badge size="sm" tone="warning">{t('rebootPending')}</M.Badge>}
          {hostHasCritical && hostActiveUnacked.length > 0 && (
            <M.Badge size="sm" tone="danger">{hostActiveUnacked.length}</M.Badge>
          )}
        </M.Stack>

        <M.Stack direction="row" gap={6} align="center" wrap>
          <M.Select
            size="sm"
            value={String(range)}
            onChange={(e) => onChangeRange(Number(e) as MonitorRangeMinutes)}
            options={MONITOR_RANGES.map((m) => ({
              value: String(m),
              label: m === 60 ? '1h' : `${m}m`,
            }))}
          />

          {!isProbe && activeTab === 'overview' && (
            <>
              <M.Button onClick={() => setWidgetsOpen((v) => !v)} size="xs" variant="secondary" anchorId="nm-widgets-trigger">
                {t('customizeWidgets')}
              </M.Button>
              <M.Popover anchor="nm-widgets-trigger" open={widgetsOpen} onClose={() => setWidgetsOpen(false)}>
                <M.Stack direction="col" gap={6}>
                  {ALL_OVERVIEW_WIDGETS.map((w) => (
                    <M.Stack key={w} direction="row" gap={7} align="center">
                      <M.Checkbox checked={visibleWidgets.includes(w)} onChange={() => onToggleWidget(w)} />
                      <M.Text variant="body" size="sm">{t(WIDGET_LABEL_KEY[w])}</M.Text>
                    </M.Stack>
                  ))}
                </M.Stack>
              </M.Popover>
            </>
          )}

          <M.Button onClick={onRetry} size="xs" variant="ghost">
            {t('refreshNow')}
          </M.Button>
          <M.Button onClick={() => onExportSnapshot('json')} size="xs" variant="ghost">
            JSON
          </M.Button>
          <M.Button onClick={() => onExportSnapshot('md')} size="xs" variant="ghost">
            {t('exportMarkdown')}
          </M.Button>
          {isProbe ? (
            <M.Button onClick={() => onOpenSession('remoteDesktop')} size="sm" variant="primary">
              {t('openRemoteDesktop')}
            </M.Button>
          ) : (
            <>
              <M.Button onClick={() => onOpenSession('sftp')} size="sm" variant="secondary">
                {t('openSftp')}
              </M.Button>
              <M.Button onClick={() => onOpenSession('terminal')} size="sm" variant="primary">
                {t('openTerminal')}
              </M.Button>
            </>
          )}
        </M.Stack>
      </M.Stack>

      {/* Operational Tabs — Sleek Underline Strip */}
      <M.Tabs
        variant="underline"
        value={activeTab}
        items={tabItems}
        onChange={(v) => setActiveTab(v as HostDetailTab)}
        layout={{ px: 16, width: '100%', flexShrink: 0 }}
      />

      {/* Active Tab Content */}
      {activeTab === 'overview' ? (
        <OverviewTab
          host={host}
          state={state}
          interval={interval}
          range={range}
          thresholds={thresholds}
          visibleWidgets={visibleWidgets}
          now={now}
          locale={locale}
          t={t}
        />
      ) : (
        <Suspense fallback={<M.ScrollArea layout={{ flex: 1, minHeight: 0, width: '100%', p: 16 }}><M.Text variant="caption" tone="muted">{t('loadingData')}</M.Text></M.ScrollArea>}>
          {activeTab === 'processes' && <ProcessesTab host={host} engine={engine} bridge={bridge} t={t} />}
          {activeTab === 'services' && (
            <ServicesTab
              host={host}
              osFamily={state?.stats?.osFamily}
              engine={engine}
              bridge={bridge}
              t={t}
            />
          )}
          {activeTab === 'ports' && (
            <PortsTab host={host} state={state} engine={engine} bridge={bridge} locale={locale} t={t} />
          )}
          {activeTab === 'healthChecks' && (
            <HealthChecksTab
              host={host}
              state={state}
              checks={healthChecks}
              engine={engine}
              now={now}
              locale={locale}
              t={t}
              onSaveHostChecks={onSaveHostChecks}
            />
          )}
          {activeTab === 'alerts' && (
            <AlertsTab
              alerts={alerts}
              mutes={mutes}
              thresholds={thresholds}
              panelName={panelName}
              hasPanelOverrides={hasPanelOverrides}
              hostFilterId={host.hostId}
              now={now}
              locale={locale}
              t={t}
              onSaveThresholds={onSaveThresholds}
              onSavePanelOverrides={onSavePanelOverrides}
              onAckAlert={onAckAlert}
              onAckAll={onAckAll}
              onClearResolved={onClearResolved}
              onMuteAlert={onMuteAlert}
              onRemoveMute={onRemoveMute}
            />
          )}
        </Suspense>
      )}
    </M.Stack>
  );
}
