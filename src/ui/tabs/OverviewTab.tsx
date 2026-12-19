import { chartHistory } from '../chartHistory';
import * as M from '@netcatty/plugin-sdk/semantic';
import React, { useMemo, useState } from 'react';

import { buildMonitorDiskListLayout } from '../../domain/disks';
import {
  formatBytes,
  formatCompactCount,
  formatDiskGiB,
  formatIops,
  formatLatency,
  formatLoadAverage,
  formatMemoryMiB,
  formatMemoryPercent,
  formatMonitorRate,
  formatPercent,
  formatUptime,
} from '../../domain/formatting';
import { computeSessionUptimePercent } from '../../domain/healthChecks';
import type { I18nKey, MonitorLocale } from '../../domain/i18n';
import { ALL_OVERVIEW_WIDGETS } from '../../domain/panels';
import type {
  AlertThresholds,
  HostRuntimeState,
  MonitorHostRef,
  MonitorInterval,
  MonitorRangeMinutes,
  OverviewWidgetKey,
} from '../../domain/types';

export interface OverviewTabProps {
  host: MonitorHostRef;
  state: HostRuntimeState | undefined;
  interval: MonitorInterval;
  range: MonitorRangeMinutes;
  thresholds: AlertThresholds;
  visibleWidgets?: readonly OverviewWidgetKey[];
  now?: number;
  locale: MonitorLocale;
  t: (key: I18nKey) => string;
}

function coreSurface(val: number, warn: number, crit: number): 'danger-soft' | 'warning-soft' | 'primary-soft' | 'success-soft' {
  if (val >= crit) return 'danger-soft';
  if (val >= warn) return 'warning-soft';
  if (val >= 40) return 'primary-soft';
  return 'success-soft';
}

function coreBarSurface(val: number, warn: number, crit: number): 'danger' | 'warning' | 'primary' | 'success' {
  if (val >= crit) return 'danger';
  if (val >= warn) return 'warning';
  if (val >= 40) return 'primary';
  return 'success';
}

function diskBarSurface(pct: number, warn: number, crit: number): 'danger' | 'warning' | 'primary' {
  if (pct >= crit) return 'danger';
  if (pct >= warn) return 'warning';
  return 'primary';
}

export function OverviewTab({
  host,
  state,
  interval,
  range,
  thresholds,
  visibleWidgets = ALL_OVERVIEW_WIDGETS,
  now = Date.now(),
  locale,
  t,
}: OverviewTabProps) {
  const [showSystemDisks, setShowSystemDisks] = useState(false);
  const stats = state?.stats;
  const points = state?.points ?? [];
  const rangeMs = range * 60_000;
  const charts = chartHistory(now, rangeMs, interval * 1_000, 256);
  const intervalMs = charts.intervalMs;
  const isProbe = state?.mode === 'probe' || host.protocol === 'rdp' || host.protocol === 'vnc';
  const show = (key: OverviewWidgetKey) => visibleWidgets.includes(key);
  const sessionUptimePct = computeSessionUptimePercent(state?.liveSamples, state?.totalSamples);

  const rttSummary = useMemo(() => {
    const values = points
      .map((p) => p.latencyMs)
      .filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0);
    if (values.length === 0) return null;
    const min = Math.round(Math.min(...values));
    const max = Math.round(Math.max(...values));
    const avg = Math.round(values.reduce((a, b) => a + b, 0) / values.length);
    return { min, avg, max };
  }, [points]);

  if (isProbe) {
    const probe = state?.probe;
    return (
      <M.ScrollArea layout={{ flex: 1, minHeight: 0, width: '100%', px: 16, py: 14 }}>
        <M.Grid columns={2} gap={12} layout={{ width: '100%' }}>
          <M.Card padding={14} layout={{ gap: 10, radius: 'md' }}>
            <M.Stack direction="row" gap={8} align="center" justify="between">
              <M.Stack direction="col" gap={2}>
                <M.Text variant="h3" weight="semibold">{t('probeLatencyTrend')}</M.Text>
                <M.Text variant="mono" size="xs" tone="muted">
                  {(probe?.protocol ?? host.protocol ?? 'rdp').toUpperCase()} :
                  {probe?.port ?? host.port ?? (host.protocol === 'vnc' ? 5900 : 3389)}
                  {probe?.bannerVerified ? ` · ${t('probeBannerVerified')}` : ''}
                  {probe?.bannerDetail ? ` (${probe.bannerDetail})` : ''}
                </M.Text>
              </M.Stack>
              <M.Badge size="sm" tone={probe?.reachable ? 'success' : 'danger'}>
                {probe?.reachable ? t('probeReachable') : t('probeUnreachable')} · {formatLatency(probe?.rttMs)}
              </M.Badge>
            </M.Stack>
            <M.MetricChart
              variant="area"
              height={170}
              rangeMs={rangeMs}
              intervalMs={Math.max(intervalMs, 5_000)}
              endAt={now}
              min={0}
              max="auto"
              showGrid
              showAxes
              interactive
              ariaLabel={t('probeLatencyTrend')}
              thresholds={[
                { value: thresholds.latencyWarningMs, tone: 'warning', label: `${thresholds.latencyWarningMs}ms` },
                { value: thresholds.latencyCriticalMs, tone: 'critical', label: `${thresholds.latencyCriticalMs}ms` },
              ]}
              series={[
                {
                  id: 'rtt',
                  label: t('metricLatency'),
                  color: 'sky',
                  unit: 'ms',
                  points: charts.series(points, (p) => p.latencyMs),
                },
              ]}
              layout={{ width: '100%', height: 170 }}
            />
            {rttSummary && (
              <M.Text variant="mono" size="xs" tone="muted">
                {t('probeRttStats')}: {rttSummary.min} ms / {rttSummary.avg} ms / {rttSummary.max} ms
                {sessionUptimePct != null ? ` · ${t('metricSessionSla')}: ${sessionUptimePct.toFixed(1)}%` : ''}
              </M.Text>
            )}
          </M.Card>

          <M.Card padding={14} layout={{ gap: 10, radius: 'md' }}>
            <M.Text variant="h3" weight="semibold" layout={{ flexShrink: 0 }}>{t('hostMetadata')}</M.Text>
            <M.Grid columns={2} gap={10} layout={{ width: '100%' }}>
              <M.Stack direction="col" gap={2}>
                <M.Text variant="caption" size="xs" tone="muted">{t('metaAddress')}</M.Text>
                <M.Text variant="mono" size="sm" truncate>
                  {host.hostname || '--'}:{probe?.port ?? host.port ?? (host.protocol === 'vnc' ? 5900 : 3389)}
                </M.Text>
              </M.Stack>
              <M.Stack direction="col" gap={2}>
                <M.Text variant="caption" size="xs" tone="muted">{t('metaOs')}</M.Text>
                <M.Text variant="body" size="sm" truncate>{host.os || (probe?.protocol ?? host.protocol ?? 'RDP').toUpperCase()}</M.Text>
              </M.Stack>
              {sessionUptimePct != null && (
                <M.Stack direction="col" gap={2}>
                  <M.Text variant="caption" size="xs" tone="muted">{t('metricSessionSla')}</M.Text>
                  <M.Text variant="mono" size="sm">{sessionUptimePct.toFixed(2)}%</M.Text>
                </M.Stack>
              )}
              {host.group && (
                <M.Stack direction="col" gap={2}>
                  <M.Text variant="caption" size="xs" tone="muted">{t('metaGroup')}</M.Text>
                  <M.Text variant="body" size="sm" truncate>{host.group}</M.Text>
                </M.Stack>
              )}
              {host.tags && host.tags.length > 0 && (
                <M.Stack direction="col" gap={3}>
                  <M.Text variant="caption" size="xs" tone="muted">{t('metaTags')}</M.Text>
                  <M.Stack direction="row" gap={4} align="center" wrap>
                    {host.tags.map((tag) => (
                      <M.Badge key={tag} size="xs" tone="muted">
                        {tag}
                      </M.Badge>
                    ))}
                  </M.Stack>
                </M.Stack>
              )}
            </M.Grid>
            {host.notes && (
              <M.Stack direction="col" gap={2} layout={{ pt: 4, border: 'top' }}>
                <M.Text variant="caption" size="xs" tone="muted">{t('metaNotes')}</M.Text>
                <M.Text variant="caption" tone="muted">{host.notes}</M.Text>
              </M.Stack>
            )}
          </M.Card>
        </M.Grid>
      </M.ScrollArea>
    );
  }

  const memPct = formatMemoryPercent(stats?.memUsed, stats?.memTotal);
  const swapPct = formatMemoryPercent(stats?.swapUsed, stats?.swapTotal);
  const fdPct =
    stats?.fdUsed != null && stats?.fdMax != null && stats.fdMax > 0
      ? Math.min(100, (stats.fdUsed / stats.fdMax) * 100)
      : null;

  const diskLayout = useMemo(
    () => buildMonitorDiskListLayout(stats, showSystemDisks, thresholds.diskWarning),
    [stats, showSystemDisks, thresholds.diskWarning],
  );

  const hasCpuBreakdown = points.some((p) => p.cpuUser != null || p.cpuSystem != null);

  return (
    <M.ScrollArea layout={{ flex: 1, minHeight: 0, width: '100%', px: 16, py: 14 }}>
      <M.Stack direction="col" gap={12} layout={{ width: '100%' }}>
        {/* 4 Primary Real-Time Multi-Series Charts */}
        <M.Grid columns={2} gap={12} layout={{ width: '100%' }}>
          {/* CPU Deep Breakdown Chart */}
          {show('cpuBreakdown') && (
            <M.Card padding={14} layout={{ gap: 10, radius: 'md' }}>
              <M.Stack direction="row" gap={8} align="center" justify="between">
                <M.Stack direction="col" gap={2} layout={{ flex: 1, minWidth: 0 }}>
                  <M.Text variant="h3" weight="semibold">{t('metricCpu')}</M.Text>
                  <M.Text variant="mono" size="xs" tone="muted" truncate>
                    {stats?.cpuCores ? `${stats.cpuCores}c` : '--'}
                    {stats?.cpuUser != null ? ` · ${t('cpuUser')} ${stats.cpuUser}%` : ''}
                    {stats?.cpuSystem != null ? ` · ${t('cpuSystem')} ${stats.cpuSystem}%` : ''}
                    {stats?.cpuIowait != null ? ` · ${t('cpuIowait')} ${stats.cpuIowait}%` : ''}
                    {stats?.cpuSteal != null ? ` · ${t('cpuSteal')} ${stats.cpuSteal}%` : ''}
                  </M.Text>
                </M.Stack>
                <M.Text variant="mono" size="lg" weight="semibold" layout={{ flexShrink: 0 }}>{formatPercent(stats?.cpu, 1)}</M.Text>
              </M.Stack>
              <M.MetricChart
                variant={hasCpuBreakdown ? 'line' : 'area'}
                height={152}
                rangeMs={rangeMs}
                intervalMs={intervalMs}
                endAt={now}
                min={0}
                max={100}
                showGrid
                showAxes
                showLegend={hasCpuBreakdown}
                interactive
                ariaLabel={t('metricCpu')}
                thresholds={[
                  { value: thresholds.cpuWarning, tone: 'warning', label: `${thresholds.cpuWarning}%` },
                  { value: thresholds.cpuCritical, tone: 'critical', label: `${thresholds.cpuCritical}%` },
                ]}
                series={
                  hasCpuBreakdown
                    ? [
                        { id: 'cpu', label: t('metricCpu'), color: 'emerald', unit: '%', points: charts.series(points, (p) => p.cpu) },
                        { id: 'user', label: t('cpuUser'), color: 'sky', unit: '%', points: charts.series(points, (p) => p.cpuUser ?? null) },
                        { id: 'sys', label: t('cpuSystem'), color: 'violet', unit: '%', points: charts.series(points, (p) => p.cpuSystem ?? null) },
                        { id: 'iowait', label: t('cpuIowait'), color: 'amber', unit: '%', points: charts.series(points, (p) => p.cpuIowait ?? null) },
                        { id: 'steal', label: t('cpuSteal'), color: 'rose', unit: '%', points: charts.series(points, (p) => p.cpuSteal ?? null) },
                      ]
                    : [
                        { id: 'cpu', label: t('metricCpu'), color: 'emerald', unit: '%', points: charts.series(points, (p) => p.cpu) },
                      ]
                }
                layout={{ width: '100%', height: 152 }}
              />
              {(stats?.contextSwitchesPerSec != null || stats?.procsRunning != null) && (
                <M.Grid columns={3} gap={6} layout={{ width: '100%' }}>
                  <M.Box surface="subtle" radius="sm" layout={{ px: 8, py: 6, gap: 2 }}>
                    <M.Text variant="caption" size="xs" tone="muted">{t('cpuCtxt')}</M.Text>
                    <M.Text variant="mono" size="sm" weight="semibold">{formatCompactCount(stats?.contextSwitchesPerSec)}</M.Text>
                  </M.Box>
                  <M.Box surface="subtle" radius="sm" layout={{ px: 8, py: 6, gap: 2 }}>
                    <M.Text variant="caption" size="xs" tone="muted">{t('cpuIntr')}</M.Text>
                    <M.Text variant="mono" size="sm" weight="semibold">{formatCompactCount(stats?.interruptsPerSec)}</M.Text>
                  </M.Box>
                  <M.Box surface="subtle" radius="sm" layout={{ px: 8, py: 6, gap: 2 }}>
                    <M.Text variant="caption" size="xs" tone="muted">{t('cpuProcs')}</M.Text>
                    <M.Text variant="mono" size="sm" weight="semibold">
                      {stats?.procsRunning ?? '--'} / {stats?.procsBlocked ?? '--'}
                    </M.Text>
                  </M.Box>
                </M.Grid>
              )}
            </M.Card>
          )}

          {/* Memory, Swap & Linux PSI */}
          {show('memoryPsi') && (
            <M.Card padding={14} layout={{ gap: 10, radius: 'md' }}>
              <M.Stack direction="row" gap={8} align="center" justify="between">
                <M.Stack direction="col" gap={2} layout={{ flex: 1, minWidth: 0 }}>
                  <M.Text variant="h3" weight="semibold">{t('metricMemory')}</M.Text>
                  <M.Text variant="mono" size="xs" tone="muted" truncate>
                    {formatMemoryMiB(stats?.memUsed)} / {formatMemoryMiB(stats?.memTotal)}
                    {stats?.memCached != null ? ` · ${t('memCached')} ${formatMemoryMiB(stats.memCached)}` : ''}
                    {stats?.memSlab != null ? ` · ${t('memSlab')} ${formatMemoryMiB(stats.memSlab)}` : ''}
                  </M.Text>
                </M.Stack>
                <M.Text variant="mono" size="lg" weight="semibold" layout={{ flexShrink: 0 }}>{formatPercent(memPct, 1)}</M.Text>
              </M.Stack>
              <M.MetricChart
                variant="area"
                height={152}
                rangeMs={rangeMs}
                intervalMs={intervalMs}
                endAt={now}
                min={0}
                max={100}
                showGrid
                showAxes
                showLegend={Boolean(stats?.swapTotal)}
                interactive
                ariaLabel={t('metricMemory')}
                thresholds={[
                  { value: thresholds.memoryWarning, tone: 'warning', label: `${thresholds.memoryWarning}%` },
                  { value: thresholds.memoryCritical, tone: 'critical', label: `${thresholds.memoryCritical}%` },
                ]}
                series={[
                  { id: 'memory', label: t('metricMemory'), color: 'sky', unit: '%', points: charts.series(points, (p) => p.memory) },
                  ...(stats?.swapTotal
                    ? [
                        {
                          id: 'swap',
                          label: `${t('metricSwap')} (${formatPercent(swapPct, 0)})`,
                          color: 'amber' as const,
                          unit: '%' as const,
                          points: charts.series(points, (p) => p.swap ?? null),
                        },
                      ]
                    : []),
                ]}
                layout={{ width: '100%', height: 152 }}
              />
              {stats?.psi && (
                <M.Grid columns={3} gap={6} layout={{ width: '100%' }}>
                  <M.Box surface="subtle" radius="sm" layout={{ px: 8, py: 6, gap: 2 }}>
                    <M.Text variant="caption" size="xs" tone="muted">{t('psiCpu')}</M.Text>
                    <M.Text variant="mono" size="sm" weight="semibold">
                      {stats.psi.cpuSome10?.toFixed(1) ?? '--'}% / {stats.psi.cpuSome60?.toFixed(1) ?? '--'}%
                    </M.Text>
                  </M.Box>
                  <M.Box surface="subtle" radius="sm" layout={{ px: 8, py: 6, gap: 2 }}>
                    <M.Text variant="caption" size="xs" tone="muted">{t('psiMem')}</M.Text>
                    <M.Text variant="mono" size="sm" weight="semibold">
                      {stats.psi.memSome10?.toFixed(1) ?? '--'}% / {stats.psi.memFull10?.toFixed(1) ?? '--'}%
                    </M.Text>
                  </M.Box>
                  <M.Box surface="subtle" radius="sm" layout={{ px: 8, py: 6, gap: 2 }}>
                    <M.Text variant="caption" size="xs" tone="muted">{t('psiIo')}</M.Text>
                    <M.Text variant="mono" size="sm" weight="semibold">
                      {stats.psi.ioSome10?.toFixed(1) ?? '--'}% / {stats.psi.ioFull10?.toFixed(1) ?? '--'}%
                    </M.Text>
                  </M.Box>
                </M.Grid>
              )}
            </M.Card>
          )}

          {/* Network RX/TX & TCP Stack */}
          {show('networkTcp') && (
            <M.Card padding={14} layout={{ gap: 10, radius: 'md' }}>
              <M.Stack direction="row" gap={8} align="center" justify="between">
                <M.Stack direction="col" gap={2} layout={{ flex: 1, minWidth: 0 }}>
                  <M.Text variant="h3" weight="semibold">{t('metricNetwork')}</M.Text>
                  <M.Text variant="mono" size="xs" tone="muted" truncate>
                    {t('netRx')} {stats?.networkReady ? formatMonitorRate(stats.netRxSpeed) : '--'} ·{' '}
                    {t('netTx')} {stats?.networkReady ? formatMonitorRate(stats.netTxSpeed) : '--'}
                  </M.Text>
                </M.Stack>
                <M.Badge size="sm" tone="muted">
                  {formatLatency(stats?.latencyMs ?? stats?.responseLatencyMs)}
                </M.Badge>
              </M.Stack>
              <M.MetricChart
                variant="line"
                height={152}
                rangeMs={rangeMs}
                intervalMs={intervalMs}
                endAt={now}
                min={0}
                max="auto"
                showGrid
                showAxes
                showLegend
                interactive
                ariaLabel={t('metricNetwork')}
                series={[
                  { id: 'rx', label: t('netRx'), color: 'cyan', unit: 'bytes/s', points: charts.series(points, (p) => p.rx) },
                  { id: 'tx', label: t('netTx'), color: 'violet', unit: 'bytes/s', points: charts.series(points, (p) => p.tx) },
                ]}
                layout={{ width: '100%', height: 152 }}
              />
              {stats?.networkReady && (
                <M.Grid columns={3} gap={6} layout={{ width: '100%' }}>
                  <M.Box surface="subtle" radius="sm" layout={{ px: 8, py: 6, gap: 2 }}>
                    <M.Text variant="caption" size="xs" tone="muted">{t('netPps')}</M.Text>
                    <M.Text variant="mono" size="sm" weight="semibold">
                      ↓{formatCompactCount(stats.netRxPps)} ↑{formatCompactCount(stats.netTxPps)}/s
                    </M.Text>
                  </M.Box>
                  <M.Box surface="subtle" radius="sm" layout={{ px: 8, py: 6, gap: 2 }}>
                    <M.Text variant="caption" size="xs" tone="muted">{t('netDrops')}</M.Text>
                    <M.Text variant="mono" size="sm" weight="semibold">
                      {stats.netDropsPerSec != null ? `${stats.netDropsPerSec}/s` : stats.netDropsDelta ?? 0} / {stats.netErrorsDelta ?? 0}
                    </M.Text>
                  </M.Box>
                  <M.Box surface="subtle" radius="sm" layout={{ px: 8, py: 6, gap: 2 }}>
                    <M.Text variant="caption" size="xs" tone="muted">{t('tcpRetrans')}</M.Text>
                    <M.Text variant="mono" size="sm" weight="semibold">
                      {stats.tcpRetransmitsPerSec != null ? `${stats.tcpRetransmitsPerSec}/s` : '--'}
                    </M.Text>
                  </M.Box>
                </M.Grid>
              )}
            </M.Card>
          )}

          {/* Disk I/O, IOPS, %Util & Queue Depth */}
          {show('diskIoMounts') && (
            <M.Card padding={14} layout={{ gap: 10, radius: 'md' }}>
              <M.Stack direction="row" gap={8} align="center" justify="between">
                <M.Stack direction="col" gap={2} layout={{ flex: 1, minWidth: 0 }}>
                  <M.Text variant="h3" weight="semibold">{t('metricDiskIo')}</M.Text>
                  <M.Text variant="mono" size="xs" tone="muted" truncate>
                    {t('diskRead')} {formatMonitorRate(stats?.diskReadSpeed)} ·{' '}
                    {t('diskWrite')} {formatMonitorRate(stats?.diskWriteSpeed)}
                  </M.Text>
                </M.Stack>
                <M.Badge size="sm" tone="muted">{formatPercent(stats?.diskPercent, 0)} /</M.Badge>
              </M.Stack>
              <M.MetricChart
                variant="line"
                height={152}
                rangeMs={rangeMs}
                intervalMs={intervalMs}
                endAt={now}
                min={0}
                max="auto"
                showGrid
                showAxes
                showLegend
                interactive
                ariaLabel={t('metricDiskIo')}
                series={[
                  { id: 'diskRead', label: t('diskRead'), color: 'emerald', unit: 'bytes/s', points: charts.series(points, (p) => p.diskRead) },
                  { id: 'diskWrite', label: t('diskWrite'), color: 'amber', unit: 'bytes/s', points: charts.series(points, (p) => p.diskWrite) },
                ]}
                layout={{ width: '100%', height: 152 }}
              />
              {(stats?.diskReadIops != null || stats?.diskUtilPercent != null) && (
                <M.Grid columns={2} gap={6} layout={{ width: '100%' }}>
                  <M.Box surface="subtle" radius="sm" layout={{ px: 8, py: 6, gap: 2 }}>
                    <M.Text variant="caption" size="xs" tone="muted">{t('diskIops')}</M.Text>
                    <M.Text variant="mono" size="sm" weight="semibold">{formatIops(stats?.diskReadIops, stats?.diskWriteIops)}</M.Text>
                  </M.Box>
                  <M.Box surface="subtle" radius="sm" layout={{ px: 8, py: 6, gap: 2 }}>
                    <M.Text variant="caption" size="xs" tone="muted">{t('diskUtil')}</M.Text>
                    <M.Text variant="mono" size="sm" weight="semibold">
                      {formatPercent(stats?.diskUtilPercent, 0)} · Q={stats?.diskQueueDepth ?? 0}
                    </M.Text>
                  </M.Box>
                </M.Grid>
              )}
            </M.Card>
          )}
        </M.Grid>

        {/* Per-Core CPU Heatmap Matrix */}
        {show('perCore') && stats && stats.cpuPerCore.length > 0 && (
          <M.Card padding={14} layout={{ gap: 10, radius: 'md' }}>
            <M.Stack direction="row" gap={8} align="center" justify="between">
              <M.Text variant="h3" weight="semibold">{t('cpuPerCore')}</M.Text>
              <M.Text variant="mono" size="xs" tone="muted">
                {t('metricLoad')}: {formatLoadAverage(stats.loadAverage)}
              </M.Text>
            </M.Stack>
            <M.Grid columns={8} gap={6} layout={{ width: '100%' }}>
              {stats.cpuPerCore.map((val, i) => (
                <M.Box key={i} layout={{ p: 7, gap: 4, radius: 'sm', surface: coreSurface(val, thresholds.cpuWarning, thresholds.cpuCritical) }}>
                  <M.Stack direction="row" gap={4} align="center" justify="between">
                    <M.Text variant="mono" size="xs" tone="muted">C{i}</M.Text>
                    <M.Text variant="mono" size="xs" weight="semibold">{val}%</M.Text>
                  </M.Stack>
                  <M.Box surface="muted" radius="full" layout={{ width: '100%', height: 4 }} overflow="hidden">
                    <M.Box radius="full" layout={{ height: 4, width: `${Math.round(Math.max(0, Math.min(100, val)))}%`, surface: coreBarSurface(val, thresholds.cpuWarning, thresholds.cpuCritical) }} />
                  </M.Box>
                </M.Box>
              ))}
            </M.Grid>
          </M.Card>
        )}

        {/* Disk Mounts + Inodes | System Security + GPU & Thermals */}
        <M.Grid columns={2} gap={12} layout={{ width: '100%' }}>
          {show('diskIoMounts') && (
            <M.Card padding={14} layout={{ gap: 10, radius: 'md' }}>
              <M.Stack direction="row" gap={8} align="center" justify="between">
                <M.Text variant="h3" weight="semibold">{t('diskMounts')}</M.Text>
                <M.Text variant="mono" size="xs" tone="muted">{stats?.disks.length ?? 0} mounts</M.Text>
              </M.Stack>
              <M.Stack direction="col" gap={6}>
                {diskLayout.rows.map((row, idx) => {
                  if (row.kind === 'system') {
                    return (
                      <M.Button key={`sys-${idx}`} onClick={() => setShowSystemDisks((v) => !v)} disabled={diskLayout.forcedExpanded} size="xs" variant="secondary" layout={{ width: '100%' }}>
                        <M.Stack direction="row" align="center" justify="between" layout={{ width: '100%', flex: 1 }}>
                          <M.Text variant="caption">
                            {t('systemDisks')} ({row.count}) {row.alert ? '!' : ''}
                          </M.Text>
                          <M.Text variant="caption" tone="muted">{row.expanded ? t('hideSystemDisks') : t('showSystemDisks')}</M.Text>
                        </M.Stack>
                      </M.Button>
                    );
                  }
                  const pct = row.disk.percent ?? 0;
                  const isAlert = pct >= thresholds.diskCritical || (row.disk.inodePercent ?? 0) >= thresholds.inodeCritical;
                  return (
                    <M.Box key={row.disk.mountPoint} surface={isAlert ? 'danger-soft' : 'subtle'} radius="sm" layout={{ px: 10, py: 8, gap: 5 }}>
                      <M.Stack direction="row" gap={8} align="center" justify="between">
                        <M.Text variant="mono" size="sm" weight="semibold" truncate>{row.disk.mountPoint}</M.Text>
                        <M.Text variant="mono" size="xs" tone="muted" layout={{ flexShrink: 0 }}>
                          {formatDiskGiB(row.disk.used)} / {formatDiskGiB(row.disk.total)} ({formatPercent(row.disk.percent, 0)})
                        </M.Text>
                      </M.Stack>
                      <M.Box surface="muted" radius="full" layout={{ width: '100%', height: 4 }} overflow="hidden">
                        <M.Box radius="full" layout={{ height: 4, width: `${Math.round(Math.max(0, Math.min(100, pct)))}%`, surface: diskBarSurface(pct, thresholds.diskWarning, thresholds.diskCritical) }} />
                      </M.Box>
                      {(row.disk.filesystemType || row.disk.diskReadSpeed != null || row.disk.inodePercent != null) && (
                        <M.Stack direction="row" gap={10} align="center" wrap>
                          {row.disk.filesystemType && <M.Text variant="mono" size="xs" tone="muted">{row.disk.filesystemType}</M.Text>}
                          {row.disk.inodePercent != null && (
                            <M.Text variant="mono" size="xs" tone="muted">
                              {t('inodesLabel')}: {row.disk.inodePercent}%
                            </M.Text>
                          )}
                          {row.disk.diskReadSpeed != null && (
                            <M.Text variant="mono" size="xs" tone="muted">
                              R: {formatMonitorRate(row.disk.diskReadSpeed)} · W: {formatMonitorRate(row.disk.diskWriteSpeed)}
                            </M.Text>
                          )}
                        </M.Stack>
                      )}
                    </M.Box>
                  );
                })}
              </M.Stack>
            </M.Card>
          )}

          <M.Stack direction="col" gap={12} layout={{ width: '100%' }}>
            {show('systemSecurity') && (
              <M.Card padding={14} layout={{ gap: 10, radius: 'md' }}>
                <M.Stack direction="row" gap={8} align="center" justify="between">
                  <M.Text variant="h3" weight="semibold" layout={{ flexShrink: 0 }}>{t('hostMetadata')}</M.Text>
                  <M.Stack direction="row" gap={6} align="center" wrap>
                    {sessionUptimePct != null && (
                      <M.Badge size="xs" tone="success">
                        SLA {sessionUptimePct.toFixed(1)}%
                      </M.Badge>
                    )}
                    {stats?.activeUsers != null && (
                      <M.Badge size="xs" tone="muted">
                        {t('activeUsersLabel')}: {stats.activeUsers}
                      </M.Badge>
                    )}
                  </M.Stack>
                </M.Stack>
                <M.Grid columns={2} gap={10} layout={{ width: '100%' }}>
                  <M.Stack direction="col" gap={2}>
                    <M.Text variant="caption" size="xs" tone="muted">{t('metaHostname')}</M.Text>
                    <M.Text variant="mono" size="sm" truncate>{stats?.hostname || host.hostname || '--'}</M.Text>
                  </M.Stack>
                  <M.Stack direction="col" gap={2}>
                    <M.Text variant="caption" size="xs" tone="muted">{t('metaAddress')}</M.Text>
                    <M.Text variant="mono" size="sm" truncate>
                      {host.username ? `${host.username}@` : ''}
                      {host.hostname || '--'}
                      {host.port ? `:${host.port}` : ''}
                    </M.Text>
                  </M.Stack>
                  <M.Stack direction="col" gap={2}>
                    <M.Text variant="caption" size="xs" tone="muted">{t('metaOs')}</M.Text>
                    <M.Text variant="body" size="sm" truncate>{stats?.osName || host.os || '--'}</M.Text>
                  </M.Stack>
                  <M.Stack direction="col" gap={2}>
                    <M.Text variant="caption" size="xs" tone="muted">{t('metaKernel')}</M.Text>
                    <M.Text variant="mono" size="sm" truncate>{stats?.kernelRelease || '--'}</M.Text>
                  </M.Stack>
                  <M.Stack direction="col" gap={2}>
                    <M.Text variant="caption" size="xs" tone="muted">{t('metricUptime')}</M.Text>
                    <M.Text variant="mono" size="sm">{formatUptime(stats?.uptimeSeconds, locale)}</M.Text>
                  </M.Stack>
                  <M.Stack direction="col" gap={2}>
                    <M.Text variant="caption" size="xs" tone="muted">{t('metricLoad')}</M.Text>
                    <M.Text variant="mono" size="sm">{formatLoadAverage(stats?.loadAverage)}</M.Text>
                  </M.Stack>
                  {(state?.sessionRxBytes || state?.sessionTxBytes) ? (
                    <M.Stack direction="col" gap={2}>
                      <M.Text variant="caption" size="xs" tone="muted">{t('metricSessionTransfer')}</M.Text>
                      <M.Text variant="mono" size="sm">
                        ↓{formatBytes(state.sessionRxBytes ?? 0)} · ↑{formatBytes(state.sessionTxBytes ?? 0)}
                      </M.Text>
                    </M.Stack>
                  ) : null}
                </M.Grid>
                {stats?.fdUsed != null && stats?.fdMax != null && (
                  <M.Stack direction="col" gap={5} layout={{ pt: 4, border: 'top' }}>
                    <M.Stack direction="row" gap={8} align="center" justify="between">
                      <M.Text variant="caption" size="xs" tone="muted">{t('openFds')}</M.Text>
                      <M.Text variant="mono" size="xs">
                        {formatCompactCount(stats.fdUsed)} / {formatCompactCount(stats.fdMax)} ({formatPercent(fdPct, 1)})
                      </M.Text>
                    </M.Stack>
                    <M.Box surface="muted" radius="full" layout={{ width: '100%', height: 4 }} overflow="hidden">
                      <M.Box radius="full" layout={{ height: 4, width: `${Math.round(Math.max(1, Math.min(100, fdPct ?? 0)))}%`, surface: 'primary' }} />
                    </M.Box>
                  </M.Stack>
                )}
                {host.notes && (
                  <M.Stack direction="col" gap={2} layout={{ pt: 4, border: 'top' }}>
                    <M.Text variant="caption" size="xs" tone="muted">{t('metaNotes')}</M.Text>
                    <M.Text variant="caption" tone="muted">{host.notes}</M.Text>
                  </M.Stack>
                )}
              </M.Card>
            )}

            {show('gpuThermals') &&
              ((stats?.gpus && stats.gpus.length > 0) || (stats?.thermals && stats.thermals.length > 0)) && (
                <M.Card padding={14} layout={{ gap: 10, radius: 'md' }}>
                  <M.Text variant="h3" weight="semibold">
                    {stats?.gpus.length ? t('metricGpu') : t('metricThermals')}
                  </M.Text>
                  {stats?.gpu != null && (
                    <M.MetricChart
                      variant="area"
                      height={152}
                      rangeMs={rangeMs}
                      intervalMs={intervalMs}
                      endAt={now}
                      min={0}
                      max={100}
                      showGrid
                      showAxes
                      interactive
                      ariaLabel={t('metricGpu')}
                      series={[
                        {
                          id: 'gpu',
                          label: t('metricGpu'),
                          color: 'sky',
                          unit: '%',
                          points: charts.series(points, (p) => ('gpu' in p && typeof p.gpu === 'number' ? p.gpu : null)),
                        },
                      ]}
                      layout={{ width: '100%', height: 152 }}
                    />
                  )}
                  {stats?.gpus.map((gpu) => {
                    const vramPct = formatMemoryPercent(gpu.memoryUsed, gpu.memoryTotal);
                    return (
                      <M.Box key={gpu.index} surface="subtle" radius="sm" layout={{ p: 10, gap: 6 }}>
                        <M.Stack direction="row" gap={8} align="center" justify="between">
                          <M.Text variant="body" size="sm" weight="semibold" truncate>
                            GPU {gpu.index} · {gpu.name}
                          </M.Text>
                          <M.Text variant="mono" size="sm" weight="semibold" layout={{ flexShrink: 0 }}>{formatPercent(gpu.utilization, 0)}</M.Text>
                        </M.Stack>
                        <M.Box surface="muted" radius="full" layout={{ width: '100%', height: 4 }} overflow="hidden">
                          <M.Box radius="full" layout={{ height: 4, width: `${Math.round(Math.max(0, Math.min(100, gpu.utilization ?? 0)))}%`, surface: 'primary' }} />
                        </M.Box>
                        <M.Stack direction="row" gap={10} align="center" wrap>
                          <M.Text variant="mono" size="xs" tone="muted">
                            {t('gpuVram')}: {formatMemoryMiB(gpu.memoryUsed)} / {formatMemoryMiB(gpu.memoryTotal)} ({formatPercent(vramPct, 0)})
                          </M.Text>
                          {gpu.temperatureC != null && (
                            <M.Text variant="mono" size="xs" tone="muted">
                              {t('gpuTemp')}: {gpu.temperatureC}°C
                            </M.Text>
                          )}
                          {gpu.powerWatts != null && (
                            <M.Text variant="mono" size="xs" tone="muted">
                              {t('gpuPower')}: {gpu.powerWatts.toFixed(1)}W
                            </M.Text>
                          )}
                        </M.Stack>
                      </M.Box>
                    );
                  })}

                  {stats?.thermals && stats.thermals.length > 0 && (
                    <M.Stack direction="col" gap={6}>
                      <M.Text variant="caption" size="xs" tone="muted" weight="semibold">
                        {t('metricThermals')}
                      </M.Text>
                      <M.Stack direction="row" gap={6} align="center" wrap>
                        {stats.thermals.map((sensor) => (
                          <M.Box key={sensor.id} surface="subtle" radius="sm" layout={{ px: 8, py: 4 }}>
                            <M.Stack direction="row" gap={6} align="center">
                              <M.Text variant="caption" size="xs" tone="muted">{sensor.label}</M.Text>
                              <M.Text variant="mono" size="xs" weight="semibold">{sensor.temperatureC.toFixed(1)}°C</M.Text>
                            </M.Stack>
                          </M.Box>
                        ))}
                      </M.Stack>
                    </M.Stack>
                  )}
                </M.Card>
              )}
          </M.Stack>
        </M.Grid>
      </M.Stack>
    </M.ScrollArea>
  );
}
