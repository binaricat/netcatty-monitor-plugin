import { chartHistory } from './chartHistory';
import * as M from '@netcatty/plugin-sdk/semantic';
import React, { useMemo, useState } from 'react';
import { type PluginDataGridColumn, type PluginDataGridSort } from '@netcatty/plugin-sdk/semantic';
import { evaluateHostHealth } from '../domain/alerts';
import {
  formatCompactCount,
  formatIops,
  formatLatency,
  formatLoadAverage,
  formatMemoryMiB,
  formatMemoryPercent,
  formatMonitorRate,
  formatPercent,
  formatRelativeAge,
  formatUptime,
} from '../domain/formatting';
import { computeSessionUptimePercent } from '../domain/healthChecks';
import type { I18nKey, MonitorLocale } from '../domain/i18n';
import { MONITOR_RANGES } from '../domain/panels';
import type {
  AlertThresholds,
  HostRuntimeState,
  MonitorHostRef,
  MonitorInterval,
  MonitorPanel,
  MonitorRangeMinutes,
} from '../domain/types';
import { isHostStateStale, isProbeProtocol } from '../services/monitorEngine';
import { CompareView } from './CompareView';
import { MonitorIcon } from './MonitorIcon';

export type FleetFilterMode = 'all' | 'pinned' | 'alerts';

export interface FleetOverviewProps {
  panel: MonitorPanel;
  hosts: MonitorHostRef[];
  runtimeHosts: Record<string, HostRuntimeState>;
  pinnedHostIds: ReadonlySet<string>;
  hiddenColumns: readonly string[];
  thresholds: AlertThresholds;
  running: boolean;
  now?: number;
  theme?: string;
  locale: MonitorLocale;
  t: (key: I18nKey) => string;
  onUpdatePanel: (patch: Partial<MonitorPanel>) => void;
  onToggleRunning: () => void;
  onRefreshNow: () => void;
  onAddHosts: () => void;
  onRemoveHost: (hostId: string) => void;
  onTogglePin: (hostId: string) => void;
  onReorderHost: (hostId: string, direction: 'up' | 'down') => void;
  onToggleColumn: (col: string) => void;
  onInspectHost: (hostId: string) => void;
  onRetryHost: (hostId: string) => void;
  onOpenSession: (host: MonitorHostRef, mode: 'terminal' | 'sftp' | 'remoteDesktop') => void;
  onExportSnapshot: (format: 'json' | 'md') => void;
}

// Match GPUI's small search and select controls, including the pill group's border.
const toolbarControl = { height: 28, radius: 'md' } as const;

const OPTIONAL_TABLE_COLUMNS = [
  'health',
  'cpu',
  'memory',
  'disk',
  'iops',
  'network',
  'drops',
  'gpu',
  'load',
  'uptime',
  'latency',
  'tags',
  'updated',
] as const;

const COLUMN_LABEL_KEY: Record<(typeof OPTIONAL_TABLE_COLUMNS)[number], I18nKey> = {
  health: 'colHealth',
  cpu: 'colCpu',
  memory: 'colMemory',
  disk: 'colDisk',
  iops: 'colIops',
  network: 'colNetwork',
  drops: 'colDrops',
  gpu: 'colGpu',
  load: 'colLoad',
  uptime: 'colUptime',
  latency: 'colLatency',
  tags: 'colTags',
  updated: 'colUpdated',
};

function statusTone(status: HostRuntimeState['status'] | 'stale') {
  if (status === 'live') return 'success';
  if (status === 'stale' || status === 'connecting' || status === 'queued') return 'warning';
  if (status === 'offline' || status === 'error' || status === 'login' || status === 'disconnected') {
    return 'danger';
  }
  return 'muted';
}

function statusLabel(status: HostRuntimeState['status'] | 'stale', t: (k: I18nKey) => string): string {
  switch (status) {
    case 'live': return t('statusLive');
    case 'stale': return t('statusStale');
    case 'queued': return t('statusQueued');
    case 'connecting': return t('statusConnecting');
    case 'offline': return t('statusOffline');
    case 'login': return t('statusLogin');
    case 'error': return t('statusError');
    case 'unsupported': return t('statusUnsupported');
    case 'disconnected': return t('statusDisconnected');
    default: return t('statusIdle');
  }
}

function statusDotSurface(status: HostRuntimeState['status'] | 'stale'): 'success' | 'warning' | 'danger' | 'primary' | 'muted' {
  if (status === 'live') return 'success';
  if (status === 'connecting' || status === 'queued') return 'primary';
  if (status === 'stale') return 'warning';
  if (status === 'offline' || status === 'error' || status === 'login' || status === 'disconnected') {
    return 'danger';
  }
  return 'muted';
}

function barFillSurface(value: number | null | undefined, warn: number, crit: number): 'muted' | 'danger' | 'warning' | 'success' {
  if (value == null || !Number.isFinite(value)) return 'muted';
  if (value >= crit) return 'danger';
  if (value >= warn) return 'warning';
  return 'success';
}

export function FleetOverview({
  panel,
  hosts,
  runtimeHosts,
  pinnedHostIds,
  hiddenColumns,
  thresholds,
  running,
  now = Date.now(),
  theme = 'dark',
  locale,
  t,
  onUpdatePanel,
  onToggleRunning,
  onRefreshNow,
  onAddHosts,
  onRemoveHost,
  onTogglePin,
  onReorderHost,
  onToggleColumn,
  onInspectHost,
  onRetryHost,
  onOpenSession,
  onExportSnapshot,
}: FleetOverviewProps) {
  const [search, setSearch] = useState('');
  const [filterMode, setFilterMode] = useState<FleetFilterMode>('all');
  const [colsOpen, setColsOpen] = useState(false);
  const [gridSort, setGridSort] = useState<PluginDataGridSort | null>(null);
  const [selectedHostId, setSelectedHostId] = useState<string | null>(null);

  const rangeMs = panel.range * 60_000;
  const charts = chartHistory(now, rangeMs, panel.interval * 1_000, Math.max(8, Math.min(96, Math.floor(2400 / Math.max(1, hosts.length)))));
  const intervalMs = charts.intervalMs;
  const emptyIconSrc = theme.toLowerCase().includes('light')
    ? 'asset:assets/plugin-icon-light.png'
    : 'asset:assets/plugin-icon-dark.png';

  const enriched = useMemo(() => {
    return hosts.map((host) => {
      const state = runtimeHosts[host.hostId];
      const stale = isHostStateStale(state, panel.interval, now);
      const effectiveStatus = stale ? ('stale' as const) : (state?.status ?? 'idle');
      const { health } = evaluateHostHealth(state, thresholds);
      const memPct = formatMemoryPercent(state?.stats?.memUsed, state?.stats?.memTotal);
      const sessionSla = computeSessionUptimePercent(state?.liveSamples, state?.totalSamples);
      return {
        host,
        state,
        effectiveStatus,
        health,
        memPct,
        sessionSla,
        pinned: pinnedHostIds.has(host.hostId),
      };
    });
  }, [hosts, runtimeHosts, panel.interval, thresholds, pinnedHostIds, now]);

  const kpis = useMemo(() => {
    let online = 0;
    let warnings = 0;
    let critical = 0;
    let cpuSum = 0;
    let cpuCount = 0;
    let memSum = 0;
    let memCount = 0;
    for (const item of enriched) {
      if (item.effectiveStatus === 'live') online += 1;
      if (item.health.level === 'warning') warnings += 1;
      if (item.health.level === 'critical' || item.health.level === 'offline') critical += 1;
      const cpu = item.state?.stats?.cpu;
      if (typeof cpu === 'number' && Number.isFinite(cpu)) {
        cpuSum += cpu;
        cpuCount += 1;
      }
      if (typeof item.memPct === 'number' && Number.isFinite(item.memPct)) {
        memSum += item.memPct;
        memCount += 1;
      }
    }
    return {
      total: enriched.length,
      online,
      warnings,
      critical,
      avgCpu: cpuCount > 0 ? cpuSum / cpuCount : null,
      avgMem: memCount > 0 ? memSum / memCount : null,
    };
  }, [enriched]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    let list = enriched.filter((item) => {
      if (filterMode === 'pinned' && !item.pinned) return false;
      if (filterMode === 'alerts' && item.health.level !== 'warning' && item.health.level !== 'critical' && item.health.level !== 'offline') {
        return false;
      }
      if (!q) return true;
      const hay = [
        item.host.label,
        item.host.hostname,
        item.host.group,
        item.host.notes,
        item.state?.stats?.hostname,
        item.state?.stats?.osName,
        ...(item.host.tags ?? []),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });

    list = [...list].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (panel.sort === 'name') return a.host.label.localeCompare(b.host.label);
      if (panel.sort === 'health') return a.health.score - b.health.score;
      if (panel.sort === 'cpu') return (b.state?.stats?.cpu ?? -1) - (a.state?.stats?.cpu ?? -1);
      if (panel.sort === 'memory') return (b.memPct ?? -1) - (a.memPct ?? -1);
      return 0;
    });
    return list;
  }, [enriched, search, filterMode, panel.sort]);

  const tableColumns = useMemo<PluginDataGridColumn[]>(
    () => [
      { name: 'host', type: 'text', width: 200, sortable: true },
      { name: 'status', type: 'text', width: 90, sortable: true },
      { name: 'health', type: 'number', width: 88, sortable: true },
      { name: 'cpu', type: 'number', width: 84, sortable: true },
      { name: 'memory', type: 'number', width: 140, sortable: true },
      { name: 'disk', type: 'number', width: 82, sortable: true },
      { name: 'iops', type: 'text', width: 112 },
      { name: 'network', type: 'text', width: 150 },
      { name: 'drops', type: 'number', width: 78, sortable: true },
      { name: 'gpu', type: 'number', width: 82, sortable: true },
      { name: 'load', type: 'text', width: 115 },
      { name: 'uptime', type: 'number', width: 90, sortable: true },
      { name: 'latency', type: 'number', width: 80, sortable: true },
      { name: 'tags', type: 'text', width: 120 },
      { name: 'updated', type: 'text', width: 90 },
    ],
    [],
  );

  const tableRows = useMemo(() => {
    const mapped = filtered.map((item) => {
      const s = item.state?.stats;
      const isProbe = item.state?.mode === 'probe' || isProbeProtocol(item.host.protocol);
      const latencyVal = isProbe ? item.state?.probe?.rttMs : (s?.latencyMs ?? s?.responseLatencyMs);
      const dropsTotal = s?.networkReady ? (s.netDropsDelta ?? 0) + (s.netErrorsDelta ?? 0) : -1;
      const netText =
        s && s.networkReady
          ? `↓${formatMonitorRate(s.netRxSpeed)} ↑${formatMonitorRate(s.netTxSpeed)}`
          : '--';
      const memText =
        s && s.memTotal != null && s.memUsed != null
          ? `${formatPercent(item.memPct, 0)} (${formatMemoryMiB(s.memUsed)}/${formatMemoryMiB(s.memTotal)})`
          : '--';
      return {
        _hostId: item.host.hostId,
        _health: item.health.score,
        _cpu: s?.cpu ?? -1,
        _memory: item.memPct ?? -1,
        _disk: s?.diskPercent ?? -1,
        _drops: dropsTotal,
        _gpu: s?.gpu ?? -1,
        _uptime: s?.uptimeSeconds ?? -1,
        _latency: latencyVal ?? Number.POSITIVE_INFINITY,
        host: `${item.pinned ? '★ ' : ''}${item.host.label}${item.host.hostname ? ` (${item.host.hostname})` : ''}`,
        status: statusLabel(item.effectiveStatus, t),
        health: `${item.health.score} · ${
          item.health.level === 'healthy'
            ? t('healthHealthy')
            : item.health.level === 'warning'
              ? t('healthWarning')
              : item.health.level === 'critical'
                ? t('healthCritical')
                : item.health.level === 'offline'
                  ? t('healthOffline')
                  : t('healthPending')
        }`,
        cpu: s?.cpu != null ? `${s.cpu}%` : '--',
        memory: memText,
        disk: s?.diskPercent != null ? `${s.diskPercent}%` : '--',
        iops: formatIops(s?.diskReadIops, s?.diskWriteIops),
        network: netText,
        drops: s?.networkReady ? formatCompactCount((s.netDropsDelta ?? 0) + (s.netErrorsDelta ?? 0)) : '--',
        gpu: s?.gpu != null ? `${s.gpu}%` : '--',
        load: formatLoadAverage(s?.loadAverage),
        uptime: formatUptime(s?.uptimeSeconds, locale),
        latency: formatLatency(latencyVal),
        tags: (item.host.tags ?? []).join(', ') || '--',
        updated: formatRelativeAge(item.state?.updatedAt ?? 0, now, locale),
      };
    });

    if (gridSort) {
      const dir = gridSort.direction === 'asc' ? 1 : -1;
      mapped.sort((a, b) => {
        switch (gridSort.column) {
          case 'health': return (a._health - b._health) * dir;
          case 'cpu': return (a._cpu - b._cpu) * dir;
          case 'memory': return (a._memory - b._memory) * dir;
          case 'disk': return (a._disk - b._disk) * dir;
          case 'drops': return (a._drops - b._drops) * dir;
          case 'gpu': return (a._gpu - b._gpu) * dir;
          case 'uptime': return (a._uptime - b._uptime) * dir;
          case 'latency': return (a._latency - b._latency) * dir;
          default: {
            const av = String((a as Record<string, unknown>)[gridSort.column] ?? '');
            const bv = String((b as Record<string, unknown>)[gridSort.column] ?? '');
            return av.localeCompare(bv, undefined, { numeric: true }) * dir;
          }
        }
      });
    }
    return mapped;
  }, [filtered, gridSort, locale, now, t]);

  const selectedTableItem = useMemo(
    () => (selectedHostId ? filtered.find((item) => item.host.hostId === selectedHostId) ?? null : null),
    [filtered, selectedHostId],
  );

  const selectedTableIndices = useMemo(() => {
    if (!selectedHostId) return [];
    const idx = tableRows.findIndex((r) => r._hostId === selectedHostId);
    return idx >= 0 ? [idx] : [];
  }, [tableRows, selectedHostId]);

  const canManualReorder =
    panel.sort === 'manual' && !search.trim() && filterMode === 'all' && pinnedHostIds.size === 0;

  const handleToggleCompareHost = (hostId: string) => {
    const current = panel.compareHostIds ?? hosts.slice(0, Math.min(4, hosts.length)).map((h) => h.hostId);
    const exists = current.includes(hostId);
    const next = exists
      ? current.length > 2
        ? current.filter((id) => id !== hostId)
        : current
      : [...current, hostId].slice(0, 6);
    onUpdatePanel({ compareHostIds: next });
  };

  return (
    <M.Stack direction="col" layout={{ width: '100%', height: '100%', minHeight: 0, flex: 1 }}>
      <M.Stack direction="row" gap={10} align="center" wrap justify="between" layout={{ minHeight: 48, px: 16, py: 8, border: 'bottom', flexShrink: 0 }}>
        <M.Stack direction="row" gap={10} align="baseline" wrap layout={{ flex: 1, minWidth: 0 }}>
          <M.Text variant="h2" weight="semibold">{panel.name}</M.Text>
          {panel.description && <M.Text variant="caption" tone="muted">{panel.description}</M.Text>}
        </M.Stack>
        <M.Stack direction="row" gap={6} align="center" wrap>
          <M.Button onClick={onToggleRunning} size="sm" variant={running ? 'secondary' : 'primary'}>
            {running ? t('stopMonitoring') : t('startMonitoring')}
          </M.Button>
          <M.Button onClick={onRefreshNow} size="sm" variant="ghost">
            {t('refreshNow')}
          </M.Button>
          <M.Button onClick={() => onExportSnapshot('json')} size="sm" variant="ghost">
            JSON
          </M.Button>
          <M.Button onClick={() => onExportSnapshot('md')} size="sm" variant="ghost">
            {t('exportMarkdown')}
          </M.Button>
          <M.Button onClick={onAddHosts} size="sm" variant="primary">
            + {t('addHosts')}
          </M.Button>
        </M.Stack>
      </M.Stack>

      {/* Unified Architectural KPI Summary Strip */}
      <M.Grid columns={6} gap={0} layout={{ width: '100%', surface: 'subtle', border: 'bottom', flexShrink: 0 }}>
        <M.Stack direction="col" gap={4} layout={{ px: 16, py: 11, border: 'right', minWidth: 0 }}>
          <M.Stack direction="row" gap={6} align="center">
            <MonitorIcon name="hosts" />
            <M.Text variant="caption" size="xs" tone="muted" truncate>{t('summaryTotal')}</M.Text>
          </M.Stack>
          <M.Text variant="mono" size="xl" weight="semibold">{kpis.total}</M.Text>
        </M.Stack>
        <M.Stack direction="col" gap={4} layout={{ px: 16, py: 11, border: 'right', minWidth: 0 }}>
          <M.Stack direction="row" gap={6} align="center">
            <MonitorIcon name="online" />
            <M.Text variant="caption" size="xs" tone="muted" truncate>{t('summaryOnline')}</M.Text>
          </M.Stack>
          <M.Text variant="mono" size="xl" weight="semibold" tone={kpis.online > 0 ? 'success' : 'default'}>
            {kpis.online}
          </M.Text>
        </M.Stack>
        <M.Stack direction="col" gap={4} layout={{ px: 16, py: 11, border: 'right', minWidth: 0 }}>
          <M.Stack direction="row" gap={6} align="center">
            <MonitorIcon name="warnings" />
            <M.Text variant="caption" size="xs" tone="muted" truncate>{t('summaryWarnings')}</M.Text>
          </M.Stack>
          <M.Text variant="mono" size="xl" weight="semibold" tone={kpis.warnings > 0 ? 'warning' : 'default'}>
            {kpis.warnings}
          </M.Text>
        </M.Stack>
        <M.Stack direction="col" gap={4} layout={{ px: 16, py: 11, border: 'right', minWidth: 0 }}>
          <M.Stack direction="row" gap={6} align="center">
            <MonitorIcon name="critical" />
            <M.Text variant="caption" size="xs" tone="muted" truncate>{t('summaryCritical')}</M.Text>
          </M.Stack>
          <M.Text variant="mono" size="xl" weight="semibold" tone={kpis.critical > 0 ? 'danger' : 'default'}>
            {kpis.critical}
          </M.Text>
        </M.Stack>
        <M.Stack direction="col" gap={4} layout={{ px: 16, py: 11, border: 'right', minWidth: 0 }}>
          <M.Stack direction="row" gap={6} align="center">
            <MonitorIcon name="cpu" />
            <M.Text variant="caption" size="xs" tone="muted" truncate>{t('summaryAvgCpu')}</M.Text>
          </M.Stack>
          <M.Text variant="mono" size="xl" weight="semibold">{formatPercent(kpis.avgCpu, 1)}</M.Text>
        </M.Stack>
        <M.Stack direction="col" gap={4} layout={{ px: 16, py: 11, minWidth: 0 }}>
          <M.Stack direction="row" gap={6} align="center">
            <MonitorIcon name="memory" />
            <M.Text variant="caption" size="xs" tone="muted" truncate>{t('summaryAvgMem')}</M.Text>
          </M.Stack>
          <M.Text variant="mono" size="xl" weight="semibold">{formatPercent(kpis.avgMem, 1)}</M.Text>
        </M.Stack>
      </M.Grid>

      {/* Filter & Controls Toolbar */}
      <M.Stack direction="row" gap={8} align="center" wrap justify="between" layout={{ px: 16, py: 8, border: 'bottom', flexShrink: 0 }}>
        <M.Stack direction="row" gap={6} align="center" wrap>
          <M.Input size="sm" onChange={(e) => setSearch(e)} placeholder={t('searchHosts')} value={String(search)} type="search" layout={{ ...toolbarControl, width: 205 }} />
          <M.Tabs
            layout={toolbarControl}
            variant="pill"
            value={filterMode}
            onChange={(v) => setFilterMode(v as FleetFilterMode)}
            items={[
              { id: 'all', label: t('allHosts') },
              { id: 'pinned', label: t('pinnedOnly') },
              { id: 'alerts', label: t('alertsOnly') },
            ]}
          />
        </M.Stack>

        <M.Stack direction="row" gap={6} align="center" wrap>
          <M.Tabs
            layout={toolbarControl}
            variant="pill"
            value={panel.view}
            onChange={(v) => onUpdatePanel({ view: v as MonitorPanel['view'] })}
            items={[
              { id: 'charts', label: t('viewGrid') },
              { id: 'list', label: t('viewTable') },
              { id: 'wallboard', label: t('viewWallboard') },
              { id: 'compare', label: t('viewCompare') },
            ]}
          />

          <M.Select
            layout={toolbarControl}
            size="sm"
            value={String(panel.interval)}
            onChange={(e) => onUpdatePanel({ interval: Number(e) as MonitorInterval })}
            options={[1, 2, 3, 5, 10, 30, 60].map((sec) => ({
              value: String(sec),
              label: `${sec}s`,
            }))}
          />

          <M.Select
            layout={toolbarControl}
            size="sm"
            value={String(panel.range)}
            onChange={(e) => onUpdatePanel({ range: Number(e) as MonitorRangeMinutes })}
            options={MONITOR_RANGES.map((mins) => ({
              value: String(mins),
              label: mins === 60 ? '1h' : `${mins}m`,
            }))}
          />

          <M.Select
            layout={toolbarControl}
            size="sm"
            value={panel.sort}
            onChange={(e) => onUpdatePanel({ sort: e as MonitorPanel['sort'] })}
            options={[
              { value: 'manual', label: t('sortManual') },
              { value: 'name', label: t('sortName') },
              { value: 'health', label: t('sortHealth') },
              { value: 'cpu', label: t('sortCpu') },
              { value: 'memory', label: t('sortMemory') },
            ]}
          />

          {panel.view === 'list' && (
            <>
              <M.Button onClick={() => setColsOpen((v) => !v)} size="sm" variant="secondary" anchorId="nm-cols-trigger">
                {t('columns')}
              </M.Button>
              <M.Popover anchor="nm-cols-trigger" open={colsOpen} onClose={() => setColsOpen(false)}>
                <M.Stack direction="col" gap={6}>
                  {OPTIONAL_TABLE_COLUMNS.map((col) => (
                    <M.Stack key={col} direction="row" gap={7} align="center">
                      <M.Checkbox checked={!hiddenColumns.includes(col)} onChange={() => onToggleColumn(col)} />
                      <M.Text variant="body" size="sm">{t(COLUMN_LABEL_KEY[col])}</M.Text>
                    </M.Stack>
                  ))}
                </M.Stack>
              </M.Popover>
            </>
          )}
        </M.Stack>
      </M.Stack>

      {/* Empty Panel State */}
      {hosts.length === 0 ? (
        <M.ScrollArea layout={{ flex: 1, minHeight: 0, width: '100%' }}>
          <M.Stack direction="col" gap={12} align="center" justify="center" layout={{ width: '100%', py: 56, px: 24 }}>
            <M.Image src={emptyIconSrc} alt="Netcatty Monitor" width={52} height={52} layout={{ radius: 'md' }} />
            <M.Text variant="h2" size="lg" weight="semibold">{t('emptyPanelTitle')}</M.Text>
            <M.Text variant="body" tone="muted" layout={{ maxWidth: 440 }}>{t('emptyPanelBody')}</M.Text>
            <M.Stack direction="row" layout={{ pt: 4 }}>
              <M.Button onClick={onAddHosts} size="sm" variant="primary">
                + {t('selectHosts')}
              </M.Button>
            </M.Stack>
          </M.Stack>
        </M.ScrollArea>
      ) : panel.view === 'compare' ? (
        <CompareView
          hosts={filtered.map((item) => item.host)}
          selectedHostIds={panel.compareHostIds ?? []}
          runtimeHosts={runtimeHosts}
          interval={panel.interval}
          range={panel.range}
          thresholds={thresholds}
          now={now}
          t={t}
          onToggleCompareHost={handleToggleCompareHost}
          onInspectHost={onInspectHost}
        />
      ) : panel.view === 'wallboard' ? (
        <M.ScrollArea layout={{ flex: 1, minHeight: 0, width: '100%', px: 16, py: 14 }}>
          <M.Grid columns={3} gap={10} layout={{ width: '100%' }}>
            {filtered.map((item) => {
              const s = item.state?.stats;
              const isProbe = item.state?.mode === 'probe' || isProbeProtocol(item.host.protocol);
              return (
                <M.Card
                  key={item.host.hostId}
                  padding={11}
                  interactive
                  onClick={() => onInspectHost(item.host.hostId)}
                  layout={{ gap: 8, radius: 'md' }}
                  tone={item.health.level === 'critical' ? 'danger' : item.health.level === 'warning' ? 'warning' : 'default'}
                >
                  <M.Stack direction="row" gap={6} align="center" justify="between">
                    <M.Stack direction="row" gap={6} align="center" layout={{ flex: 1, minWidth: 0 }}>
                      <M.Box layout={{ width: 7, height: 7, radius: 'full', flexShrink: 0, surface: statusDotSurface(item.effectiveStatus) }} />
                      <M.Text variant="body" size="sm" weight="semibold" truncate>
                        {item.pinned ? '★ ' : ''}
                        {item.host.label}
                      </M.Text>
                    </M.Stack>
                    <M.Stack direction="row" gap={4} align="center" layout={{ flexShrink: 0 }}>
                      <M.Badge size="xs" tone={statusTone(item.effectiveStatus)}>{item.health.score}</M.Badge>
                      <M.Button onClick={() => onRemoveHost(item.host.hostId)} title={t('removeHost')} size="xs" variant="ghost">
                        ×
                      </M.Button>
                    </M.Stack>
                  </M.Stack>

                  {isProbe ? (
                    <M.Stack direction="row" gap={6} align="center" justify="between" layout={{ py: 4 }}>
                      <M.Text variant="mono" size="xs" tone="muted">{(item.host.protocol ?? 'RDP').toUpperCase()}</M.Text>
                      <M.Text variant="mono" size="sm" weight="semibold">{formatLatency(item.state?.probe?.rttMs)}</M.Text>
                    </M.Stack>
                  ) : (
                    <M.Stack direction="col" gap={5}>
                      <M.Stack direction="row" gap={6} align="center">
                        <M.Text variant="caption" size="xs" tone="muted" layout={{ width: 30, flexShrink: 0 }}>CPU</M.Text>
                        <M.Box surface="muted" radius="full" layout={{ flex: 1, height: 4 }} overflow="hidden">
                          <M.Box radius="full" layout={{ height: 4, width: `${Math.round(Math.max(0, Math.min(100, s?.cpu ?? 0)))}%`, surface: barFillSurface(s?.cpu, thresholds.cpuWarning, thresholds.cpuCritical) }} />
                        </M.Box>
                        <M.Text variant="mono" size="xs" layout={{ width: 34, flexShrink: 0 }}>{formatPercent(s?.cpu, 0)}</M.Text>
                      </M.Stack>
                      <M.Stack direction="row" gap={6} align="center">
                        <M.Text variant="caption" size="xs" tone="muted" layout={{ width: 30, flexShrink: 0 }}>MEM</M.Text>
                        <M.Box surface="muted" radius="full" layout={{ flex: 1, height: 4 }} overflow="hidden">
                          <M.Box radius="full" layout={{ height: 4, width: `${Math.round(Math.max(0, Math.min(100, item.memPct ?? 0)))}%`, surface: barFillSurface(item.memPct, thresholds.memoryWarning, thresholds.memoryCritical) }} />
                        </M.Box>
                        <M.Text variant="mono" size="xs" layout={{ width: 34, flexShrink: 0 }}>{formatPercent(item.memPct, 0)}</M.Text>
                      </M.Stack>
                      <M.Stack direction="row" gap={6} align="center">
                        <M.Text variant="caption" size="xs" tone="muted" layout={{ width: 30, flexShrink: 0 }}>DSK</M.Text>
                        <M.Box surface="muted" radius="full" layout={{ flex: 1, height: 4 }} overflow="hidden">
                          <M.Box radius="full" layout={{ height: 4, width: `${Math.round(Math.max(0, Math.min(100, s?.diskPercent ?? 0)))}%`, surface: barFillSurface(s?.diskPercent, thresholds.diskWarning, thresholds.diskCritical) }} />
                        </M.Box>
                        <M.Text variant="mono" size="xs" layout={{ width: 34, flexShrink: 0 }}>{formatPercent(s?.diskPercent, 0)}</M.Text>
                      </M.Stack>
                    </M.Stack>
                  )}

                  <M.Stack direction="row" gap={6} align="center" justify="between" layout={{ pt: 4, border: 'top' }}>
                    <M.Text variant="mono" size="xs" tone="muted">{formatLatency(isProbe ? item.state?.probe?.rttMs : (s?.latencyMs ?? s?.responseLatencyMs))}</M.Text>
                    <M.Text variant="mono" size="xs" tone="muted">
                      {item.sessionSla != null
                        ? `SLA ${item.sessionSla.toFixed(0)}%`
                        : s?.gpu != null
                          ? `GPU ${s.gpu}%`
                          : formatUptime(s?.uptimeSeconds, locale)}
                    </M.Text>
                  </M.Stack>
                </M.Card>
              );
            })}
          </M.Grid>
        </M.ScrollArea>
      ) : panel.view === 'list' ? (
        <M.Stack direction="col" gap={8} layout={{ flex: 1, minHeight: 0, width: '100%', px: 16, py: 12 }}>
          {selectedTableItem && (
            <M.Stack direction="row" gap={8} align="center" wrap justify="between" layout={{ px: 10, py: 7, surface: 'subtle', border: 'all', radius: 'sm', flexShrink: 0 }}>
              <M.Stack direction="row" gap={6} align="center">
                <M.Text variant="body" size="sm" weight="semibold">{selectedTableItem.host.label}</M.Text>
                {selectedTableItem.host.hostname && (
                  <M.Text variant="mono" size="xs" tone="muted">{selectedTableItem.host.hostname}</M.Text>
                )}
              </M.Stack>
              <M.Stack direction="row" gap={6} align="center" wrap>
                <M.Button onClick={() => onInspectHost(selectedTableItem.host.hostId)} size="xs" variant="primary">
                  {t('inspectHost')}
                </M.Button>
                {selectedTableItem.state?.mode === 'probe' || isProbeProtocol(selectedTableItem.host.protocol) ? (
                  <M.Button onClick={() => onOpenSession(selectedTableItem.host, 'remoteDesktop')} size="xs" variant="secondary">
                    {t('openRemoteDesktop')}
                  </M.Button>
                ) : (
                  <>
                    <M.Button onClick={() => onOpenSession(selectedTableItem.host, 'terminal')} size="xs" variant="secondary">
                      {t('openTerminal')}
                    </M.Button>
                    <M.Button onClick={() => onOpenSession(selectedTableItem.host, 'sftp')} size="xs" variant="secondary">
                      {t('openSftp')}
                    </M.Button>
                  </>
                )}
                <M.Button onClick={() => onTogglePin(selectedTableItem.host.hostId)} size="xs" variant="secondary">
                  {selectedTableItem.pinned ? t('unpinHost') : t('pinHost')}
                </M.Button>
                <M.Button
                  onClick={() => {
                    onRemoveHost(selectedTableItem.host.hostId);
                    setSelectedHostId(null);
                  }}
                  size="xs"
                  variant="destructive"
                >
                  {t('removeHost')}
                </M.Button>
              </M.Stack>
            </M.Stack>
          )}
          <M.DataGrid
            columns={tableColumns}
            rows={tableRows}
            rowKeyField="_hostId"
            selectedRowIndices={selectedTableIndices}
            hiddenColumns={[...hiddenColumns]}
            sort={gridSort}
            onSortChange={setGridSort}
            onCellSelect={({ rowIndex }) => {
              const row = tableRows[rowIndex];
              setSelectedHostId(row?._hostId ?? null);
            }}
            onCellDoubleClick={({ rowIndex }) => {
              const row = tableRows[rowIndex];
              if (row?._hostId) onInspectHost(row._hostId);
            }}
            emptyMessage={t('emptyPanelBody')}
            layout={{ width: '100%', minHeight: 280, flex: 1 }}
          />
        </M.Stack>
      ) : (
        <M.ScrollArea layout={{ flex: 1, minHeight: 0, width: '100%', px: 16, py: 14 }}>
          <M.Grid columns={2} gap={12} layout={{ width: '100%' }}>
            {filtered.map((item) => {
              const s = item.state?.stats;
              const points = item.state?.points ?? [];
              const panelIdx = panel.hostIds.indexOf(item.host.hostId);
              const isProbe = item.state?.mode === 'probe' || isProbeProtocol(item.host.protocol);
              return (
                <M.Card
                  key={item.host.hostId}
                  padding={14}
                  layout={{ gap: 10, radius: 'md' }}
                  tone={item.health.level === 'critical' ? 'danger' : item.health.level === 'warning' ? 'warning' : 'default'}
                >
                  <M.Stack direction="row" gap={8} align="start" justify="between">
                    <M.Stack direction="col" gap={2} layout={{ flex: 1, minWidth: 0 }}>
                      <M.Stack direction="row" gap={7} align="center">
                        <M.Box layout={{ width: 7, height: 7, radius: 'full', flexShrink: 0, surface: statusDotSurface(item.effectiveStatus) }} />
                        <M.Button onClick={() => onInspectHost(item.host.hostId)} size="xs" variant="ghost">
                          <M.Text variant="body" size="md" weight="semibold" truncate>
                            {item.pinned ? '★ ' : ''}
                            {item.host.label}
                          </M.Text>
                        </M.Button>
                      </M.Stack>
                      <M.Text variant="caption" size="xs" tone="muted" truncate layout={{ pl: 14 }}>
                        {item.host.hostname || s?.hostname || item.host.hostId}
                        {s?.osName ? ` · ${s.osName}` : ''}
                      </M.Text>
                    </M.Stack>
                    <M.Stack direction="row" gap={4} align="center" wrap layout={{ flexShrink: 0 }}>
                      {s?.gpu != null && <M.Badge size="xs" tone="muted">GPU {s.gpu}%</M.Badge>}
                      {s?.rebootRequired && <M.Badge size="xs" tone="warning">{t('rebootPending')}</M.Badge>}
                      {item.health.level === 'warning' || item.health.level === 'critical' ? (
                        <M.Badge size="xs" tone={item.health.level === 'critical' ? 'danger' : 'warning'}>
                          {item.health.score}/100
                        </M.Badge>
                      ) : (
                        <M.Badge size="xs" tone={statusTone(item.effectiveStatus)}>
                          {statusLabel(item.effectiveStatus, t)}
                        </M.Badge>
                      )}
                      <M.Button onClick={() => onTogglePin(item.host.hostId)} title={item.pinned ? t('unpinHost') : t('pinHost')} size="xs" variant="ghost">
                        {item.pinned ? '★' : '☆'}
                      </M.Button>
                      <M.Button onClick={() => onRemoveHost(item.host.hostId)} title={t('removeHost')} size="xs" variant="ghost">
                        ×
                      </M.Button>
                    </M.Stack>
                  </M.Stack>

                  {item.state?.error && item.effectiveStatus !== 'live' && (
                    <M.Box surface="danger-soft" radius="sm" layout={{ px: 9, py: 6 }}>
                      <M.Text variant="caption" size="xs" tone="danger">{item.state.error}</M.Text>
                    </M.Box>
                  )}

                  {/* Core Metric Sparklines + Progress Bars (or RDP/VNC Reachability Probe) */}
                  {isProbe ? (
                    <M.Box surface="subtle" radius="sm" layout={{ px: 9, py: 7, gap: 4 }}>
                      <M.Stack direction="row" gap={6} align="center" justify="between">
                        <M.Text variant="caption" size="xs" tone="muted">
                          {(item.state?.probe?.protocol ?? item.host.protocol ?? 'RDP').toUpperCase()} :
                          {item.state?.probe?.port ?? item.host.port ?? (item.host.protocol === 'vnc' ? 5900 : 3389)}
                          {item.state?.probe?.bannerVerified ? ` · ${t('probeBannerVerified')}` : ''}
                        </M.Text>
                        <M.Text variant="mono" size="sm" weight="semibold">
                          {formatLatency(item.state?.probe?.rttMs)}
                        </M.Text>
                      </M.Stack>
                      <M.MetricChart
                        variant="sparkline"
                        height={44}
                        rangeMs={rangeMs}
                        intervalMs={Math.max(intervalMs, 5_000)}
                        endAt={now}
                        min={0}
                        max="auto"
                        interactive={false}
                        series={[
                          {
                            id: 'latency',
                            label: t('metricLatency'),
                            color: item.effectiveStatus === 'live' ? 'sky' : 'rose',
                            unit: 'ms',
                            points: charts.series(points, (p) => p.latencyMs),
                          },
                        ]}
                        layout={{ width: '100%', height: 44 }}
                      />
                    </M.Box>
                  ) : (
                    <M.Grid columns={2} gap={8} layout={{ width: '100%' }}>
                      <M.Box surface="subtle" radius="sm" layout={{ px: 9, py: 7, gap: 4 }}>
                        <M.Stack direction="row" gap={6} align="center" justify="between">
                          <M.Text variant="caption" size="xs" tone="muted" truncate>
                            {t('metricCpu')}
                            {s?.cpuIowait != null && s.cpuIowait >= 5 ? ` · io ${s.cpuIowait.toFixed(0)}%` : ''}
                          </M.Text>
                          <M.Text
                            variant="mono"
                            size="sm"
                            weight="semibold"
                            tone={(s?.cpu ?? 0) >= thresholds.cpuCritical ? 'danger' : (s?.cpu ?? 0) >= thresholds.cpuWarning ? 'warning' : 'default'}
                          >
                            {formatPercent(s?.cpu, 0)}
                          </M.Text>
                        </M.Stack>
                        <M.MetricChart
                          variant="sparkline"
                          height={30}
                          rangeMs={rangeMs}
                          intervalMs={intervalMs}
                          endAt={now}
                          min={0}
                          max={100}
                          interactive={false}
                          series={[
                            {
                              id: 'cpu',
                              label: 'CPU',
                              color: (s?.cpu ?? 0) >= thresholds.cpuCritical ? 'rose' : (s?.cpu ?? 0) >= thresholds.cpuWarning ? 'amber' : 'emerald',
                              unit: '%',
                              points: charts.series(points, (p) => p.cpu),
                            },
                          ]}
                          layout={{ width: '100%', height: 30 }}
                        />
                      </M.Box>

                      <M.Box surface="subtle" radius="sm" layout={{ px: 9, py: 7, gap: 4 }}>
                        <M.Stack direction="row" gap={6} align="center" justify="between">
                          <M.Text variant="caption" size="xs" tone="muted" truncate>{t('metricMemory')}</M.Text>
                          <M.Text
                            variant="mono"
                            size="sm"
                            weight="semibold"
                            tone={(item.memPct ?? 0) >= thresholds.memoryCritical ? 'danger' : (item.memPct ?? 0) >= thresholds.memoryWarning ? 'warning' : 'default'}
                          >
                            {formatPercent(item.memPct, 0)}
                          </M.Text>
                        </M.Stack>
                        <M.MetricChart
                          variant="sparkline"
                          height={30}
                          rangeMs={rangeMs}
                          intervalMs={intervalMs}
                          endAt={now}
                          min={0}
                          max={100}
                          interactive={false}
                          series={[
                            {
                              id: 'mem',
                              label: 'Memory',
                              color: (item.memPct ?? 0) >= thresholds.memoryCritical ? 'rose' : (item.memPct ?? 0) >= thresholds.memoryWarning ? 'amber' : 'sky',
                              unit: '%',
                              points: charts.series(points, (p) => p.memory),
                            },
                          ]}
                          layout={{ width: '100%', height: 30 }}
                        />
                      </M.Box>

                      <M.Box surface="subtle" radius="sm" layout={{ p: 9, gap: 7 }}>
                        <M.Stack direction="row" gap={6} align="center" justify="between">
                          <M.Text variant="caption" size="xs" tone="muted" truncate>
                            {t('metricDisk')}
                            {s?.diskReadIops != null ? ` · ${formatCompactCount((s.diskReadIops ?? 0) + (s.diskWriteIops ?? 0))} IOPS` : ''}
                          </M.Text>
                          <M.Text
                            variant="mono"
                            size="sm"
                            weight="semibold"
                            tone={(s?.diskPercent ?? 0) >= thresholds.diskCritical ? 'danger' : (s?.diskPercent ?? 0) >= thresholds.diskWarning ? 'warning' : 'default'}
                          >
                            {formatPercent(s?.diskPercent, 0)}
                          </M.Text>
                        </M.Stack>
                        <M.Box surface="muted" radius="full" layout={{ width: '100%', height: 4 }} overflow="hidden">
                          <M.Box radius="full" layout={{ height: 4, width: `${Math.round(Math.max(0, Math.min(100, s?.diskPercent ?? 0)))}%`, surface: barFillSurface(s?.diskPercent, thresholds.diskWarning, thresholds.diskCritical) }} />
                        </M.Box>
                      </M.Box>

                      <M.Box surface="subtle" radius="sm" layout={{ px: 9, py: 7, gap: 4 }}>
                        <M.Stack direction="row" gap={6} align="center" justify="between">
                          <M.Text variant="caption" size="xs" tone="muted" truncate>{t('metricNetwork')}</M.Text>
                          <M.Text variant="mono" size="sm" weight="semibold">
                            {s?.networkReady ? formatMonitorRate(s.netRxSpeed + s.netTxSpeed) : '--'}
                          </M.Text>
                        </M.Stack>
                        <M.Text variant="mono" size="xs" tone="muted" truncate>
                          ↓{s?.networkReady ? formatMonitorRate(s.netRxSpeed) : '--'} · ↑{s?.networkReady ? formatMonitorRate(s.netTxSpeed) : '--'}
                        </M.Text>
                      </M.Box>
                    </M.Grid>
                  )}

                  {/* Compact Single-Line Telemetry Summary */}
                  <M.Text variant="mono" size="xs" tone="muted" truncate>
                    {isProbe
                      ? `${item.state?.probe?.reachable ? t('probeReachable') : t('probeUnreachable')} · ${formatLatency(item.state?.probe?.rttMs)}`
                      : `${t('metricLoad')} ${formatLoadAverage(s?.loadAverage)} · ${formatLatency(s?.latencyMs ?? s?.responseLatencyMs)} · ${formatUptime(s?.uptimeSeconds, locale)}`}
                  </M.Text>

                  {/* Card Footer & Quiet Quick Actions */}
                  <M.Stack direction="row" gap={6} align="center" wrap justify="between" layout={{ pt: 8, border: 'top' }}>
                    <M.Stack direction="row" gap={4} align="center" wrap>
                      {canManualReorder && (
                        <>
                          <M.Button onClick={() => onReorderHost(item.host.hostId, 'up')} disabled={panelIdx <= 0} title={t('moveUp')} size="xs" variant="ghost">
                            ↑
                          </M.Button>
                          <M.Button onClick={() => onReorderHost(item.host.hostId, 'down')} disabled={panelIdx < 0 || panelIdx >= panel.hostIds.length - 1} title={t('moveDown')} size="xs" variant="ghost">
                            ↓
                          </M.Button>
                        </>
                      )}
                    </M.Stack>
                    <M.Stack direction="row" gap={4} align="center" wrap>
                      {(item.effectiveStatus === 'error' || item.effectiveStatus === 'login' || item.effectiveStatus === 'offline') && (
                        <M.Button onClick={() => onRetryHost(item.host.hostId)} size="xs" variant="ghost">
                          {t('retryHost')}
                        </M.Button>
                      )}
                      {isProbe ? (
                        <M.Button onClick={() => onOpenSession(item.host, 'remoteDesktop')} size="xs" variant="ghost">
                          {t('openRemoteDesktop')}
                        </M.Button>
                      ) : (
                        <>
                          <M.Button onClick={() => onOpenSession(item.host, 'terminal')} size="xs" variant="ghost">
                            {t('openTerminal')}
                          </M.Button>
                          <M.Button onClick={() => onOpenSession(item.host, 'sftp')} size="xs" variant="ghost">
                            {t('openSftp')}
                          </M.Button>
                        </>
                      )}
                      <M.Button onClick={() => onInspectHost(item.host.hostId)} size="xs" variant="secondary">
                        {t('inspectHost')}
                      </M.Button>
                    </M.Stack>
                  </M.Stack>
                </M.Card>
              );
            })}
          </M.Grid>
        </M.ScrollArea>
      )}
    </M.Stack>
  );
}
