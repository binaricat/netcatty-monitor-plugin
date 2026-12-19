import * as M from '@netcatty/plugin-sdk/semantic';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { type PluginDataGridColumn, type PluginDataGridSort } from '@netcatty/plugin-sdk/semantic';
import {
  formatCompactCount,
  formatFullHostDiagnosticMarkdown,
  formatLatency,
  formatLoadAverage,
  formatMemoryPercent,
  formatUptime,
} from '../../domain/formatting';
import { computeSessionUptimePercent } from '../../domain/healthChecks';
import type { I18nKey, MonitorLocale } from '../../domain/i18n';
import type {
  HostRuntimeState,
  MonitorHostRef,
  NetworkDiagnosticResult,
  PortRow,
  SocketSummary,
  SystemAuditSnapshot,
} from '../../domain/types';
import type { MonitorHostBridge } from '../../services/hostBridge';
import type { MonitorEngine } from '../../services/monitorEngine';

export interface PortsTabProps {
  host: MonitorHostRef;
  state?: HostRuntimeState;
  engine: MonitorEngine;
  bridge: MonitorHostBridge;
  locale?: MonitorLocale;
  t: (key: I18nKey) => string;
}

export default function PortsTab({ host, state, engine, bridge, locale = 'en', t }: PortsTabProps) {
  const [ports, setPorts] = useState<PortRow[]>([]);
  const [summary, setSummary] = useState<SocketSummary>({
    total: 0,
    established: 0,
    listen: 0,
    synRecv: 0,
    timeWait: 0,
    closeWait: 0,
    other: 0,
    available: false,
  });
  const [audit, setAudit] = useState<SystemAuditSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<PluginDataGridSort | null>({ column: 'port', direction: 'asc' });

  const [diagTarget, setDiagTarget] = useState('1.1.1.1');
  const [diagBusy, setDiagBusy] = useState(false);
  const [diagHistory, setDiagHistory] = useState<NetworkDiagnosticResult[]>([]);
  const [activeDiag, setActiveDiag] = useState<NetworkDiagnosticResult | null>(null);

  const flashNotice = useCallback((msg: string) => {
    setNotice(msg);
    setTimeout(() => {
      setNotice((curr) => (curr === msg ? null : curr));
    }, 2_400);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [portsData, auditData] = await Promise.all([
        engine.fetchPorts(host),
        engine.fetchSystemAudit(host).catch(() => null),
      ]);
      setPorts(portsData.ports);
      setSummary(portsData.summary);
      setAudit(auditData);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [engine, host]);

  useEffect(() => {
    void load();
  }, [load]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = q
      ? ports.filter(
          (p) =>
            p.protocol.includes(q) ||
            p.localAddress.toLowerCase().includes(q) ||
            String(p.port ?? '').includes(q) ||
            p.process.toLowerCase().includes(q),
        )
      : [...ports];

    if (sort) {
      const dir = sort.direction === 'asc' ? 1 : -1;
      list.sort((a, b) => {
        switch (sort.column) {
          case 'protocol': return a.protocol.localeCompare(b.protocol) * dir;
          case 'state': return a.state.localeCompare(b.state) * dir;
          case 'port': return ((a.port ?? 999_999) - (b.port ?? 999_999)) * dir;
          case 'localAddress': return a.localAddress.localeCompare(b.localAddress) * dir;
          case 'process': return a.process.localeCompare(b.process) * dir;
          case 'pid': return ((a.pid ?? 999_999_999) - (b.pid ?? 999_999_999)) * dir;
          default: return 0;
        }
      });
    }
    return list;
  }, [ports, query, sort]);

  const columns = useMemo<PluginDataGridColumn[]>(
    () => [
      { name: 'protocol', type: 'text', width: 84, sortable: true },
      { name: 'state', type: 'text', width: 96, sortable: true },
      { name: 'port', type: 'number', width: 88, sortable: true },
      { name: 'localAddress', type: 'text', width: 200, sortable: true },
      { name: 'peerAddress', type: 'text', width: 160 },
      { name: 'process', type: 'text', width: 170, sortable: true },
      { name: 'pid', type: 'number', width: 84, sortable: true },
    ],
    [],
  );

  const runDiag = async (kind: 'ping' | 'dns' | 'interfaces') => {
    setDiagBusy(true);
    setError(null);
    try {
      const res = await engine.runNetworkDiagnostic(host, kind, kind === 'interfaces' ? undefined : diagTarget);
      setActiveDiag(res);
      setDiagHistory((prev) => [res, ...prev.filter((x) => !(x.kind === res.kind && x.target === res.target))].slice(0, 6));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDiagBusy(false);
    }
  };

  const buildFullReportMarkdown = () => {
    const s = state?.stats;
    return formatFullHostDiagnosticMarkdown({
      label: host.label,
      hostname: host.hostname || s?.hostname,
      osName: s?.osName || host.os,
      kernel: s?.kernelRelease,
      generatedAt: new Date().toISOString(),
      uptime: formatUptime(s?.uptimeSeconds, locale),
      sessionUptimePct: computeSessionUptimePercent(state?.liveSamples, state?.totalSamples),
      cpu: s?.cpu ?? null,
      memPercent: formatMemoryPercent(s?.memUsed, s?.memTotal),
      diskPercent: s?.diskPercent ?? null,
      load: formatLoadAverage(s?.loadAverage),
      latency: formatLatency(s?.latencyMs ?? s?.responseLatencyMs),
      ports: ports.map((p) => ({
        protocol: p.protocol,
        localAddress: p.localAddress,
        port: p.port,
        process: p.process,
      })),
      auditSummary: audit
        ? {
            fdUsed: audit.fdUsed,
            fdMax: audit.fdMax,
            failedAuthCount: audit.failedAuthCount,
            rebootRequired: audit.rebootRequired,
            upgradablePackages: audit.upgradablePackages,
            packageManager: audit.packageManager,
          }
        : undefined,
      diagnostics: diagHistory.map((d) => ({ kind: d.kind, target: d.target, ok: d.ok, output: d.output })),
    });
  };

  const handleCopyDiag = async () => {
    const md = buildFullReportMarkdown();
    const ok = await bridge.copyText(md, `Copy Full Diagnostics (${host.label})`);
    flashNotice(ok ? t('copied') : t('copyFailed'));
  };

  const handleExportFullReport = async () => {
    const md = buildFullReportMarkdown();
    const safeName = `monitor-diagnostics-${host.label.replace(/[^a-zA-Z0-9_-]/g, '_')}.md`;
    const ok = await bridge.saveMarkdownReport(safeName, md);
    flashNotice(ok ? t('exportedOk') : t('exportFailed'));
  };

  const showVal = (val: number) => (summary.available ? val : '--');

  return (
    <M.ScrollArea layout={{ flex: 1, minHeight: 0, width: '100%', px: 16, py: 14 }}>
      <M.Stack direction="col" gap={12} layout={{ width: '100%' }}>
        {/* Unified 6-Column Socket Summary Strip */}
        <M.Grid columns={6} gap={0} layout={{ width: '100%', surface: 'subtle', border: 'all', radius: 'md', flexShrink: 0 }}>
          <M.Stack direction="col" gap={3} layout={{ px: 12, py: 9, border: 'right' }}>
            <M.Text variant="caption" size="xs" tone="muted" truncate>{t('socketsTotal')}</M.Text>
            <M.Text variant="mono" size="lg" weight="semibold">{showVal(summary.total)}</M.Text>
          </M.Stack>
          <M.Stack direction="col" gap={3} layout={{ px: 12, py: 9, border: 'right' }}>
            <M.Text variant="caption" size="xs" tone="muted" truncate>{t('socketsListen')}</M.Text>
            <M.Text variant="mono" size="lg" weight="semibold" tone={summary.listen > 0 ? 'primary' : 'default'}>
              {showVal(summary.listen)}
            </M.Text>
          </M.Stack>
          <M.Stack direction="col" gap={3} layout={{ px: 12, py: 9, border: 'right' }}>
            <M.Text variant="caption" size="xs" tone="muted" truncate>{t('socketsEstablished')}</M.Text>
            <M.Text variant="mono" size="lg" weight="semibold" tone={summary.established > 0 ? 'success' : 'default'}>
              {showVal(summary.established)}
            </M.Text>
          </M.Stack>
          <M.Stack direction="col" gap={3} layout={{ px: 12, py: 9, border: 'right' }}>
            <M.Text variant="caption" size="xs" tone="muted" truncate>{t('socketsSynRecv')}</M.Text>
            <M.Text variant="mono" size="lg" weight="semibold" tone={summary.synRecv > 20 ? 'warning' : 'default'}>
              {showVal(summary.synRecv)}
            </M.Text>
          </M.Stack>
          <M.Stack direction="col" gap={3} layout={{ px: 12, py: 9, border: 'right' }}>
            <M.Text variant="caption" size="xs" tone="muted" truncate>{t('socketsTimeWait')}</M.Text>
            <M.Text variant="mono" size="lg" weight="semibold">{showVal(summary.timeWait)}</M.Text>
          </M.Stack>
          <M.Stack direction="col" gap={3} layout={{ px: 12, py: 9 }}>
            <M.Text variant="caption" size="xs" tone="muted" truncate>{t('socketsCloseWait')}</M.Text>
            <M.Text variant="mono" size="lg" weight="semibold" tone={summary.closeWait > 20 ? 'danger' : 'default'}>
              {showVal(summary.closeWait)}
            </M.Text>
          </M.Stack>
        </M.Grid>

        <M.Stack direction="row" gap={8} align="center" wrap justify="between">
          <M.Stack direction="row" gap={6} align="center" wrap>
            <M.Input size="sm" onChange={(e) => setQuery(e)} placeholder={t('searchPorts')} value={String(query)} type="search" layout={{ width: 205 }} />
            <M.Badge size="xs" tone="muted">{filtered.length}</M.Badge>
            {notice && <M.Badge size="xs" tone="success">{notice}</M.Badge>}
          </M.Stack>
          <M.Stack direction="row" gap={6} align="center" wrap>
            <M.Button onClick={() => void handleCopyDiag()} size="xs" variant="secondary">
              {t('copyDiagnostics')}
            </M.Button>
            <M.Button onClick={() => void handleExportFullReport()} size="xs" variant="secondary">
              {t('fullReport')} (MD)
            </M.Button>
            <M.Button onClick={() => void load()} disabled={loading} size="xs" variant="secondary">
              {t('refreshNow')}
            </M.Button>
          </M.Stack>
        </M.Stack>

        {error && (
          <M.Box surface="warning-soft" radius="sm" layout={{ px: 10, py: 7 }}>
            <M.Text variant="caption" tone="warning">{error}</M.Text>
          </M.Box>
        )}

        <M.DataGrid
          columns={columns}
          rows={filtered.map((p) => ({
            protocol: p.protocol,
            state: p.state,
            port: p.port ?? '--',
            localAddress: p.localAddress,
            peerAddress: p.peerAddress,
            process: p.process || '--',
            pid: p.pid ?? '--',
          }))}
          sort={sort}
          onSortChange={setSort}
          loading={loading && ports.length === 0}
          emptyMessage={error ? error : t('loadingData')}
          layout={{ width: '100%', minHeight: 260 }}
        />

        {/* Wave 2: On-Demand Network Diagnostics Toolkit */}
        <M.Card padding={14} layout={{ gap: 10, radius: 'md' }}>
          <M.Stack direction="row" gap={8} align="center" wrap justify="between">
            <M.Text variant="h3" weight="semibold">{t('netDiagTitle')}</M.Text>
            <M.Stack direction="row" gap={6} align="center" wrap>
              <M.Input size="sm" onChange={(e) => setDiagTarget(e)} placeholder={t('netDiagTargetPlaceholder')} value={String(diagTarget)} type="text" layout={{ width: 220 }} />
              <M.Button onClick={() => void runDiag('ping')} disabled={diagBusy} size="xs" variant="secondary">
                {t('netDiagPing')}
              </M.Button>
              <M.Button onClick={() => void runDiag('dns')} disabled={diagBusy} size="xs" variant="secondary">
                {t('netDiagDns')}
              </M.Button>
              <M.Button onClick={() => void runDiag('interfaces')} disabled={diagBusy} size="xs" variant="secondary">
                {t('netDiagIfaces')}
              </M.Button>
            </M.Stack>
          </M.Stack>
          {activeDiag && (
            <M.Stack direction="col" gap={6}>
              <M.Stack direction="row" gap={8} align="center" justify="between">
                <M.Text variant="mono" size="xs" weight="semibold">
                  {activeDiag.kind.toUpperCase()}
                  {activeDiag.target ? ` · ${activeDiag.target}` : ''}
                </M.Text>
                <M.Badge size="xs" tone={activeDiag.ok ? 'success' : 'danger'}>
                  {activeDiag.ok ? 'OK' : 'FAIL'} · {activeDiag.durationMs} ms
                </M.Badge>
              </M.Stack>
              <M.CodeEditor value={activeDiag.output} language="plaintext" readOnly lineNumbers="off" wordWrap="on" minimap={false} height={150} layout={{ width: '100%', height: 150 }} />
            </M.Stack>
          )}
        </M.Card>

        {/* Wave 2 Expanded System & Security Audit Panel */}
        {audit && (
          <M.Grid columns={2} gap={12} layout={{ width: '100%' }}>
            <M.Card padding={14} layout={{ gap: 10, radius: 'md' }}>
              <M.Stack direction="row" gap={8} align="center" justify="between">
                <M.Text variant="h3" weight="semibold">{t('auditTitle')}</M.Text>
                {audit.rebootRequired && <M.Badge size="xs" tone="warning">{t('rebootPending')}</M.Badge>}
              </M.Stack>
              <M.Grid columns={2} gap={6} layout={{ width: '100%' }}>
                <M.Box surface="subtle" radius="sm" layout={{ px: 8, py: 6, gap: 2 }}>
                  <M.Text variant="caption" size="xs" tone="muted">{t('openFds')}</M.Text>
                  <M.Text variant="mono" size="sm" weight="semibold">
                    {audit.fdUsed != null && audit.fdMax != null
                      ? `${formatCompactCount(audit.fdUsed)} / ${formatCompactCount(audit.fdMax)}`
                      : '--'}
                  </M.Text>
                </M.Box>
                <M.Box surface="subtle" radius="sm" layout={{ px: 8, py: 6, gap: 2 }}>
                  <M.Text variant="caption" size="xs" tone="muted">{t('activeUsersLabel')}</M.Text>
                  <M.Text variant="mono" size="sm" weight="semibold">{audit.loggedInUsers.length}</M.Text>
                </M.Box>
                <M.Box surface="subtle" radius="sm" layout={{ px: 8, py: 6, gap: 2 }}>
                  <M.Text variant="caption" size="xs" tone="muted">{t('failedAuth24h')}</M.Text>
                  <M.Text variant="mono" size="sm" weight="semibold" tone={(audit.failedAuthCount ?? 0) > 10 ? 'warning' : 'default'}>
                    {audit.failedAuthCount ?? '--'}
                  </M.Text>
                </M.Box>
                <M.Box surface="subtle" radius="sm" layout={{ px: 8, py: 6, gap: 2 }}>
                  <M.Text variant="caption" size="xs" tone="muted">{t('upgradablePackages')}</M.Text>
                  <M.Text variant="mono" size="sm" weight="semibold">
                    {audit.upgradablePackages != null
                      ? `${audit.upgradablePackages}${audit.packageManager ? ` (${audit.packageManager})` : ''}`
                      : '--'}
                  </M.Text>
                </M.Box>
              </M.Grid>
            </M.Card>

            <M.Card padding={14} layout={{ gap: 10, radius: 'md' }}>
              <M.Text variant="h3" weight="semibold">{t('recentLogins')}</M.Text>
              <M.Stack direction="col" gap={4}>
                {audit.recentLogins.length === 0 ? (
                  <M.Text variant="caption" tone="muted">--</M.Text>
                ) : (
                  audit.recentLogins.map((line, i) => (
                    <M.Box key={i} surface="subtle" radius="sm" layout={{ px: 8, py: 4 }}>
                      <M.Text variant="mono" size="xs" truncate>{line}</M.Text>
                    </M.Box>
                  ))
                )}
              </M.Stack>
            </M.Card>

            {audit.scheduledTasks && audit.scheduledTasks.length > 0 && (
              <M.Card padding={14} layout={{ gap: 10, radius: 'md' }}>
                <M.Stack direction="row" gap={8} align="center" justify="between">
                  <M.Text variant="h3" weight="semibold">{t('scheduledTasks')}</M.Text>
                  <M.Badge size="xs" tone="muted">{audit.scheduledTasks.length}</M.Badge>
                </M.Stack>
                <M.Stack direction="col" gap={4}>
                  {audit.scheduledTasks.slice(0, 20).map((task, idx) => (
                    <M.Box key={`${task.source}-${idx}`} surface="subtle" radius="sm" layout={{ px: 8, py: 4 }}>
                      <M.Text variant="mono" size="xs" truncate>
                        [{task.source}] {task.name} · {task.schedule}
                        {task.nextRun ? ` (${task.nextRun})` : ''}
                      </M.Text>
                    </M.Box>
                  ))}
                </M.Stack>
              </M.Card>
            )}

            {audit.interfaces && audit.interfaces.length > 0 && (
              <M.Card padding={14} layout={{ gap: 10, radius: 'md' }}>
                <M.Stack direction="row" gap={8} align="center" justify="between">
                  <M.Text variant="h3" weight="semibold">{t('interfaceAddresses')}</M.Text>
                  <M.Badge size="xs" tone="muted">{audit.interfaces.length}</M.Badge>
                </M.Stack>
                <M.Stack direction="col" gap={4}>
                  {audit.interfaces.slice(0, 20).map((iface, idx) => (
                    <M.Box key={`${iface.name}-${idx}`} surface="subtle" radius="sm" layout={{ px: 8, py: 4 }}>
                      <M.Text variant="mono" size="xs" truncate>
                        <M.Text variant="mono" size="xs" weight="semibold">{iface.name}</M.Text> ({iface.state}) · {iface.addresses}
                      </M.Text>
                    </M.Box>
                  ))}
                </M.Stack>
              </M.Card>
            )}

            {audit.storageHealth && audit.storageHealth.length > 0 && (
              <M.Card padding={14} layout={{ gap: 10, radius: 'md' }}>
                <M.Text variant="h3" weight="semibold">{t('storageHealth')}</M.Text>
                <M.Stack direction="col" gap={4}>
                  {audit.storageHealth.map((row) => (
                    <M.Box key={row.device} surface="subtle" radius="sm" layout={{ px: 8, py: 4 }}>
                      <M.Text variant="mono" size="xs">
                        {row.device}: <M.Text variant="mono" size="xs" weight="semibold">{row.status}</M.Text>
                      </M.Text>
                    </M.Box>
                  ))}
                </M.Stack>
              </M.Card>
            )}
          </M.Grid>
        )}
      </M.Stack>
    </M.ScrollArea>
  );
}
