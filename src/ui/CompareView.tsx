import { chartHistory } from './chartHistory';
import * as M from '@netcatty/plugin-sdk/semantic';
import React, { useMemo, useState } from 'react';
import { type PluginDataGridColumn, type PluginDataGridSort, type PluginMetricChartColor } from '@netcatty/plugin-sdk/semantic';
import { evaluateHostHealth } from '../domain/alerts';
import {
  formatIops,
  formatLatency,
  formatLoadAverage,
  formatMemoryPercent,
  formatMonitorRate,
  formatPercent,
} from '../domain/formatting';
import type { I18nKey } from '../domain/i18n';
import type {
  AlertThresholds,
  HostRuntimeState,
  MonitorHostRef,
  MonitorInterval,
  MonitorRangeMinutes,
} from '../domain/types';

const SERIES_COLORS: readonly PluginMetricChartColor[] = ['emerald', 'sky', 'amber', 'violet', 'rose', 'cyan'];

export interface CompareViewProps {
  hosts: MonitorHostRef[];
  selectedHostIds: string[];
  runtimeHosts: Record<string, HostRuntimeState>;
  interval: MonitorInterval;
  range: MonitorRangeMinutes;
  thresholds: AlertThresholds;
  now?: number;
  t: (key: I18nKey) => string;
  onToggleCompareHost: (hostId: string) => void;
  onInspectHost: (hostId: string) => void;
}

export function CompareView({
  hosts,
  selectedHostIds,
  runtimeHosts,
  interval,
  range,
  thresholds,
  now = Date.now(),
  t,
  onToggleCompareHost,
  onInspectHost,
}: CompareViewProps) {
  const [sort, setSort] = useState<PluginDataGridSort | null>({ column: 'health', direction: 'asc' });
  const rangeMs = range * 60_000;
  const charts = chartHistory(now, rangeMs, interval * 1_000, 128);
  const intervalMs = charts.intervalMs;

  const effectiveSelected = useMemo(() => {
    const valid = selectedHostIds.filter((id) => hosts.some((h) => h.hostId === id)).slice(0, 6);
    if (valid.length >= 2) return valid;
    return hosts.slice(0, Math.min(4, hosts.length)).map((h) => h.hostId);
  }, [hosts, selectedHostIds]);

  const comparedHosts = useMemo(
    () =>
      effectiveSelected
        .map((id, idx) => {
          const host = hosts.find((h) => h.hostId === id);
          if (!host) return null;
          return {
            host,
            state: runtimeHosts[id],
            color: SERIES_COLORS[idx % SERIES_COLORS.length],
          };
        })
        .filter((x): x is NonNullable<typeof x> => x !== null),
    [effectiveSelected, hosts, runtimeHosts],
  );

  const columns = useMemo<PluginDataGridColumn[]>(
    () => [
      { name: 'host', type: 'text', width: 180, sortable: true },
      { name: 'health', type: 'number', width: 88, sortable: true },
      { name: 'cpu', type: 'number', width: 95, sortable: true },
      { name: 'iowait', type: 'number', width: 82, sortable: true },
      { name: 'memory', type: 'number', width: 92, sortable: true },
      { name: 'disk', type: 'number', width: 82, sortable: true },
      { name: 'iops', type: 'text', width: 120 },
      { name: 'network', type: 'text', width: 145 },
      { name: 'load', type: 'text', width: 115 },
      { name: 'latency', type: 'number', width: 84, sortable: true },
    ],
    [],
  );

  const rows = useMemo(() => {
    const mapped = comparedHosts.map(({ host, state }) => {
      const s = state?.stats;
      const { health } = evaluateHostHealth(state, thresholds);
      const memPct = formatMemoryPercent(s?.memUsed, s?.memTotal);
      const latencyVal = state?.mode === 'probe' ? state.probe?.rttMs : (s?.latencyMs ?? s?.responseLatencyMs);
      return {
        _hostId: host.hostId,
        _healthScore: health.score,
        _cpu: s?.cpu ?? -1,
        _iowait: s?.cpuIowait ?? -1,
        _memory: memPct ?? -1,
        _disk: s?.diskPercent ?? -1,
        _latency: latencyVal ?? Number.POSITIVE_INFINITY,
        host: host.label,
        health: `${health.score}/100`,
        cpu: formatPercent(s?.cpu, 1),
        iowait: s?.cpuIowait != null ? `${s.cpuIowait.toFixed(1)}%` : '--',
        memory: formatPercent(memPct, 1),
        disk: formatPercent(s?.diskPercent, 0),
        iops: formatIops(s?.diskReadIops, s?.diskWriteIops),
        network: s?.networkReady ? `↓${formatMonitorRate(s.netRxSpeed)} ↑${formatMonitorRate(s.netTxSpeed)}` : '--',
        load: formatLoadAverage(s?.loadAverage),
        latency: formatLatency(latencyVal),
      };
    });

    if (sort) {
      const dir = sort.direction === 'asc' ? 1 : -1;
      mapped.sort((a, b) => {
        switch (sort.column) {
          case 'health': return (a._healthScore - b._healthScore) * dir;
          case 'cpu': return (a._cpu - b._cpu) * dir;
          case 'iowait': return (a._iowait - b._iowait) * dir;
          case 'memory': return (a._memory - b._memory) * dir;
          case 'disk': return (a._disk - b._disk) * dir;
          case 'latency': return (a._latency - b._latency) * dir;
          default: return a.host.localeCompare(b.host) * dir;
        }
      });
    }
    return mapped;
  }, [comparedHosts, thresholds, sort]);

  if (hosts.length < 2) {
    return (
      <M.ScrollArea layout={{ flex: 1, minHeight: 0, width: '100%' }}>
        <M.Stack direction="col" gap={8} align="center" justify="center" layout={{ width: '100%', py: 56, px: 24 }}>
          <M.Text variant="h2" weight="semibold">{t('viewCompare')}</M.Text>
          <M.Text variant="body" tone="muted">{t('compareNeedMore')}</M.Text>
        </M.Stack>
      </M.ScrollArea>
    );
  }

  return (
    <M.ScrollArea layout={{ flex: 1, minHeight: 0, width: '100%', px: 16, py: 14 }}>
      <M.Stack direction="col" gap={12} layout={{ width: '100%' }}>
        <M.Text variant="caption" tone="muted">{t('compareSelectHint')}</M.Text>

        {/* Host Selector Chips (2-6 hosts) */}
        <M.Stack direction="row" gap={6} align="center" wrap>
          {hosts.map((h) => {
            const active = effectiveSelected.includes(h.hostId);
            return (
              <M.Button key={h.hostId} onClick={() => onToggleCompareHost(h.hostId)} size="xs" variant="secondary" active={active}>
                {active ? '✓ ' : '+ '}
                {h.label}
              </M.Button>
            );
          })}
        </M.Stack>

        {/* 5 Synchronized Multi-Host Overlay Charts: CPU, Memory, Network, Disk I/O, Latency */}
        <M.Grid columns={2} gap={12} layout={{ width: '100%' }}>
          <M.Card padding={14} layout={{ gap: 10, radius: 'md' }}>
            <M.Stack direction="row" gap={8} align="center" justify="between">
              <M.Text variant="h3" weight="semibold">{t('metricCpu')} (%)</M.Text>
              <M.Text variant="mono" size="xs" tone="muted">{comparedHosts.length} hosts</M.Text>
            </M.Stack>
            <M.MetricChart
              variant="line"
              height={165}
              rangeMs={rangeMs}
              intervalMs={intervalMs}
              endAt={now}
              min={0}
              max={100}
              showGrid
              showAxes
              showLegend
              interactive
              ariaLabel={`${t('viewCompare')} ${t('metricCpu')}`}
              thresholds={[{ value: thresholds.cpuWarning, tone: 'warning' }, { value: thresholds.cpuCritical, tone: 'critical' }]}
              series={comparedHosts.map(({ host, state, color }) => ({
                id: host.hostId,
                label: host.label,
                color,
                unit: '%',
                points: charts.series(state?.points ?? [], (p) => p.cpu),
              }))}
              layout={{ width: '100%', height: 165 }}
            />
          </M.Card>

          <M.Card padding={14} layout={{ gap: 10, radius: 'md' }}>
            <M.Stack direction="row" gap={8} align="center" justify="between">
              <M.Text variant="h3" weight="semibold">{t('metricMemory')} (%)</M.Text>
              <M.Text variant="mono" size="xs" tone="muted">{comparedHosts.length} hosts</M.Text>
            </M.Stack>
            <M.MetricChart
              variant="line"
              height={165}
              rangeMs={rangeMs}
              intervalMs={intervalMs}
              endAt={now}
              min={0}
              max={100}
              showGrid
              showAxes
              showLegend
              interactive
              ariaLabel={`${t('viewCompare')} ${t('metricMemory')}`}
              thresholds={[{ value: thresholds.memoryWarning, tone: 'warning' }, { value: thresholds.memoryCritical, tone: 'critical' }]}
              series={comparedHosts.map(({ host, state, color }) => ({
                id: host.hostId,
                label: host.label,
                color,
                unit: '%',
                points: charts.series(state?.points ?? [], (p) => p.memory),
              }))}
              layout={{ width: '100%', height: 165 }}
            />
          </M.Card>

          <M.Card padding={14} layout={{ gap: 10, radius: 'md' }}>
            <M.Stack direction="row" gap={8} align="center" justify="between">
              <M.Text variant="h3" weight="semibold">{t('metricNetwork')} (RX + TX)</M.Text>
              <M.Text variant="mono" size="xs" tone="muted">bytes/s</M.Text>
            </M.Stack>
            <M.MetricChart
              variant="line"
              height={165}
              rangeMs={rangeMs}
              intervalMs={intervalMs}
              endAt={now}
              min={0}
              max="auto"
              showGrid
              showAxes
              showLegend
              interactive
              ariaLabel={`${t('viewCompare')} ${t('metricNetwork')}`}
              series={comparedHosts.map(({ host, state, color }) => ({
                id: host.hostId,
                label: host.label,
                color,
                unit: 'bytes/s',
                points: charts.series(state?.points ?? [], (p) => (p.rx != null || p.tx != null ? (p.rx ?? 0) + (p.tx ?? 0) : null)),
              }))}
              layout={{ width: '100%', height: 165 }}
            />
          </M.Card>

          <M.Card padding={14} layout={{ gap: 10, radius: 'md' }}>
            <M.Stack direction="row" gap={8} align="center" justify="between">
              <M.Text variant="h3" weight="semibold">{t('metricDiskIo')} (R + W)</M.Text>
              <M.Text variant="mono" size="xs" tone="muted">bytes/s</M.Text>
            </M.Stack>
            <M.MetricChart
              variant="line"
              height={165}
              rangeMs={rangeMs}
              intervalMs={intervalMs}
              endAt={now}
              min={0}
              max="auto"
              showGrid
              showAxes
              showLegend
              interactive
              ariaLabel={`${t('viewCompare')} ${t('metricDiskIo')}`}
              series={comparedHosts.map(({ host, state, color }) => ({
                id: host.hostId,
                label: host.label,
                color,
                unit: 'bytes/s',
                points: charts.series(state?.points ?? [], (p) => (p.diskRead != null || p.diskWrite != null ? (p.diskRead ?? 0) + (p.diskWrite ?? 0) : null)),
              }))}
              layout={{ width: '100%', height: 165 }}
            />
          </M.Card>

          <M.Card padding={14} layout={{ gap: 10, radius: 'md' }}>
            <M.Stack direction="row" gap={8} align="center" justify="between">
              <M.Text variant="h3" weight="semibold">{t('metricLatency')}</M.Text>
              <M.Text variant="mono" size="xs" tone="muted">ms</M.Text>
            </M.Stack>
            <M.MetricChart
              variant="line"
              height={165}
              rangeMs={rangeMs}
              intervalMs={intervalMs}
              endAt={now}
              min={0}
              max="auto"
              showGrid
              showAxes
              showLegend
              interactive
              ariaLabel={`${t('viewCompare')} ${t('metricLatency')}`}
              thresholds={[{ value: thresholds.latencyWarningMs, tone: 'warning' }]}
              series={comparedHosts.map(({ host, state, color }) => ({
                id: host.hostId,
                label: host.label,
                color,
                unit: 'ms',
                points: charts.series(state?.points ?? [], (p) => p.latencyMs),
              }))}
              layout={{ width: '100%', height: 165 }}
            />
          </M.Card>
        </M.Grid>

        {/* Side-by-Side KPI Matrix */}
        <M.DataGrid
          columns={columns}
          rows={rows}
          sort={sort}
          onSortChange={setSort}
          onCellDoubleClick={({ rowIndex }) => {
            const row = rows[rowIndex];
            if (row?._hostId) onInspectHost(row._hostId);
          }}
          emptyMessage={t('compareNeedMore')}
          layout={{ width: '100%', minHeight: 240 }}
        />
      </M.Stack>
    </M.ScrollArea>
  );
}
