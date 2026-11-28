import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  PluginCodeEditor,
  PluginDataGrid,
  type PluginDataGridColumn,
  type PluginDataGridSort,
} from '@netcatty/plugin-sdk/host-react';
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
    <div className="nm-content">
      <div className="nm-kpi-strip" style={{ padding: '0 0 10px', borderBottom: 'none' }}>
        <div className="nm-kpi-card">
          <span className="nm-kpi-label">{t('socketsTotal')}</span>
          <span className="nm-kpi-value nm-mono">{showVal(summary.total)}</span>
        </div>
        <div className="nm-kpi-card">
          <span className="nm-kpi-label">{t('socketsListen')}</span>
          <span className="nm-kpi-value nm-mono" style={{ color: 'var(--plugin-ok)' }}>
            {showVal(summary.listen)}
          </span>
        </div>
        <div className="nm-kpi-card">
          <span className="nm-kpi-label">{t('socketsEstablished')}</span>
          <span className="nm-kpi-value nm-mono" style={{ color: 'var(--plugin-sky)' }}>
            {showVal(summary.established)}
          </span>
        </div>
        <div className="nm-kpi-card">
          <span className="nm-kpi-label">{t('socketsSynRecv')}</span>
          <span className="nm-kpi-value nm-mono" style={{ color: summary.synRecv > 50 ? 'var(--plugin-warn)' : undefined }}>
            {showVal(summary.synRecv)}
          </span>
        </div>
        <div className="nm-kpi-card">
          <span className="nm-kpi-label">{t('socketsTimeWait')}</span>
          <span className="nm-kpi-value nm-mono">{showVal(summary.timeWait)}</span>
        </div>
        <div className="nm-kpi-card">
          <span className="nm-kpi-label">{t('socketsCloseWait')}</span>
          <span className="nm-kpi-value nm-mono" style={{ color: summary.closeWait > 0 ? 'var(--plugin-warn)' : undefined }}>
            {showVal(summary.closeWait)}
          </span>
        </div>
      </div>

      <div className="nm-toolbar" style={{ padding: '0 0 8px', borderBottom: 'none' }}>
        <div className="nm-toolbar-group">
          <input
            type="search"
            className="nm-input nm-search"
            placeholder={t('searchPorts')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <span className="nm-badge nm-mono">{filtered.length}</span>
          {notice && <span className="nm-badge nm-badge-ok">{notice}</span>}
        </div>
        <div className="nm-toolbar-group">
          <button type="button" className="nm-btn" onClick={() => void handleCopyDiag()}>
            {t('copyDiagnostics')}
          </button>
          <button type="button" className="nm-btn" onClick={() => void handleExportFullReport()}>
            {t('fullReport')} (MD)
          </button>
          <button type="button" className="nm-btn" onClick={() => void load()} disabled={loading}>
            {t('refreshNow')}
          </button>
        </div>
      </div>

      {error && (
        <div className="nm-inline-banner" style={{ borderColor: 'var(--plugin-crit)' }}>
          <span>{error}</span>
        </div>
      )}

      <div className="nm-grid-wrap" style={{ height: 280, flex: 'none' }}>
        <PluginDataGrid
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
        />
      </div>

      {/* Wave 2: On-Demand Network Diagnostics Toolkit */}
      <section className="nm-panel-card" style={{ marginTop: 12 }}>
        <div className="nm-panel-card-head">
          <h3 className="nm-panel-card-title">{t('netDiagTitle')}</h3>
          <div className="nm-toolbar-group">
            <input
              type="text"
              className="nm-input nm-mono"
              style={{ width: 220 }}
              placeholder={t('netDiagTargetPlaceholder')}
              value={diagTarget}
              onChange={(e) => setDiagTarget(e.target.value)}
            />
            <button type="button" className="nm-btn nm-btn-sm" disabled={diagBusy} onClick={() => void runDiag('ping')}>
              {t('netDiagPing')}
            </button>
            <button type="button" className="nm-btn nm-btn-sm" disabled={diagBusy} onClick={() => void runDiag('dns')}>
              {t('netDiagDns')}
            </button>
            <button type="button" className="nm-btn nm-btn-sm" disabled={diagBusy} onClick={() => void runDiag('interfaces')}>
              {t('netDiagIfaces')}
            </button>
          </div>
        </div>
        {activeDiag && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div className="nm-disk-head nm-mono">
              <span>
                {activeDiag.kind.toUpperCase()}
                {activeDiag.target ? ` · ${activeDiag.target}` : ''}
              </span>
              <span className={`nm-badge ${activeDiag.ok ? 'nm-badge-ok' : 'nm-badge-crit'}`}>
                {activeDiag.ok ? 'OK' : 'FAIL'} · {activeDiag.durationMs} ms
              </span>
            </div>
            <div className="nm-log-editor-wrap">
              <PluginCodeEditor
                value={activeDiag.output}
                language="plaintext"
                readOnly
                lineNumbers="off"
                wordWrap="on"
                minimap={false}
                height={150}
              />
            </div>
          </div>
        )}
      </section>

      {/* Wave 2 Expanded System & Security Audit Panel */}
      {audit && (
        <div className="nm-audit-grid">
          <section className="nm-panel-card">
            <div className="nm-panel-card-head">
              <h3 className="nm-panel-card-title">{t('auditTitle')}</h3>
              {audit.rebootRequired && <span className="nm-badge nm-badge-warn">{t('rebootPending')}</span>}
            </div>
            <div className="nm-micro-grid nm-mono">
              <div className="nm-micro-pill">
                <span className="nm-micro-label">{t('openFds')}</span>
                <span className="nm-micro-val">
                  {audit.fdUsed != null && audit.fdMax != null
                    ? `${formatCompactCount(audit.fdUsed)} / ${formatCompactCount(audit.fdMax)}`
                    : '--'}
                </span>
              </div>
              <div className="nm-micro-pill">
                <span className="nm-micro-label">{t('activeUsersLabel')}</span>
                <span className="nm-micro-val">{audit.loggedInUsers.length}</span>
              </div>
              <div className="nm-micro-pill">
                <span className="nm-micro-label">{t('failedAuth24h')}</span>
                <span
                  className="nm-micro-val"
                  style={{ color: (audit.failedAuthCount ?? 0) >= 20 ? 'var(--plugin-warn)' : undefined }}
                >
                  {audit.failedAuthCount ?? '--'}
                </span>
              </div>
              <div className="nm-micro-pill">
                <span className="nm-micro-label">{t('upgradablePackages')}</span>
                <span
                  className="nm-micro-val"
                  style={{ color: (audit.upgradablePackages ?? 0) > 0 ? 'var(--plugin-warn)' : undefined }}
                >
                  {audit.upgradablePackages != null
                    ? `${audit.upgradablePackages}${audit.packageManager ? ` (${audit.packageManager})` : ''}`
                    : '--'}
                </span>
              </div>
            </div>
          </section>

          <section className="nm-panel-card">
            <h3 className="nm-panel-card-title">{t('recentLogins')}</h3>
            <ul className="nm-audit-list nm-mono">
              {audit.recentLogins.length === 0 ? (
                <li>--</li>
              ) : (
                audit.recentLogins.map((line, i) => <li key={i}>{line}</li>)
              )}
            </ul>
          </section>

          {audit.scheduledTasks && audit.scheduledTasks.length > 0 && (
            <section className="nm-panel-card">
              <div className="nm-panel-card-head">
                <h3 className="nm-panel-card-title">{t('scheduledTasks')}</h3>
                <span className="nm-badge nm-mono">{audit.scheduledTasks.length}</span>
              </div>
              <ul className="nm-audit-list nm-mono">
                {audit.scheduledTasks.slice(0, 20).map((task, idx) => (
                  <li key={`${task.source}-${idx}`}>
                    [{task.source}] {task.name} · {task.schedule}
                    {task.nextRun ? ` (${task.nextRun})` : ''}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {audit.interfaces && audit.interfaces.length > 0 && (
            <section className="nm-panel-card">
              <div className="nm-panel-card-head">
                <h3 className="nm-panel-card-title">{t('interfaceAddresses')}</h3>
                <span className="nm-badge nm-mono">{audit.interfaces.length}</span>
              </div>
              <ul className="nm-audit-list nm-mono">
                {audit.interfaces.slice(0, 20).map((iface, idx) => (
                  <li key={`${iface.name}-${idx}`}>
                    <strong>{iface.name}</strong> ({iface.state}) · {iface.addresses}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {audit.storageHealth && audit.storageHealth.length > 0 && (
            <section className="nm-panel-card">
              <h3 className="nm-panel-card-title">{t('storageHealth')}</h3>
              <ul className="nm-audit-list nm-mono">
                {audit.storageHealth.map((row) => (
                  <li key={row.device}>
                    {row.device}: <strong>{row.status}</strong>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
