import React, { useMemo, useState } from 'react';
import { formatBytes, formatLatency, formatRelativeAge } from '../../domain/formatting';
import { computeSessionUptimePercent, validateHealthCheckInput } from '../../domain/healthChecks';
import type { I18nKey, MonitorLocale } from '../../domain/i18n';
import type {
  HealthCheckKind,
  HealthCheckResult,
  HostHealthCheck,
  HostRuntimeState,
  MonitorHostRef,
} from '../../domain/types';
import type { MonitorEngine } from '../../services/monitorEngine';

export interface HealthChecksTabProps {
  host: MonitorHostRef;
  state: HostRuntimeState | undefined;
  checks: HostHealthCheck[];
  engine: MonitorEngine;
  now: number;
  locale: MonitorLocale;
  t: (key: I18nKey) => string;
  onSaveHostChecks: (hostId: string, next: HostHealthCheck[]) => void;
}

export default function HealthChecksTab({
  host,
  state,
  checks,
  engine,
  now,
  locale,
  t,
  onSaveHostChecks,
}: HealthChecksTabProps) {
  const hostChecks = useMemo(() => checks.filter((c) => c.hostId === host.hostId), [checks, host.hostId]);
  const [results, setResults] = useState<Record<string, HealthCheckResult>>({});
  const [runningIds, setRunningIds] = useState<Record<string, boolean>>({});
  const [name, setName] = useState('');
  const [kind, setKind] = useState<HealthCheckKind>('http');
  const [target, setTarget] = useState('');
  const [port, setPort] = useState('443');
  const [expectedStatus, setExpectedStatus] = useState('200');
  const [formError, setFormError] = useState<string | null>(null);

  const sessionUptimePct = computeSessionUptimePercent(state?.liveSamples, state?.totalSamples);

  const handleAdd = () => {
    const portNum = kind === 'tcp' ? Number.parseInt(port, 10) : undefined;
    const statusNum = kind === 'http' && expectedStatus.trim() ? Number.parseInt(expectedStatus, 10) : undefined;
    const valid = validateHealthCheckInput({
      name,
      kind,
      target,
      port: portNum,
      expectedStatus: statusNum,
    });
    if (!valid.ok) {
      setFormError(valid.error);
      return;
    }
    setFormError(null);
    const created: HostHealthCheck = {
      id: `hc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      hostId: host.hostId,
      name: name.trim().slice(0, 80),
      kind,
      target: target.trim(),
      ...(portNum != null ? { port: portNum } : {}),
      ...(statusNum != null ? { expectedStatus: statusNum } : {}),
      enabled: true,
    };
    onSaveHostChecks(host.hostId, [...hostChecks, created]);
    setName('');
    setTarget('');
  };

  const handleDelete = (checkId: string) => {
    onSaveHostChecks(
      host.hostId,
      hostChecks.filter((c) => c.id !== checkId),
    );
  };

  const runSingle = async (check: HostHealthCheck) => {
    setRunningIds((prev) => ({ ...prev, [check.id]: true }));
    try {
      const res = await engine.runHealthCheck(host, check);
      setResults((prev) => ({ ...prev, [check.id]: res }));
    } finally {
      setRunningIds((prev) => ({ ...prev, [check.id]: false }));
    }
  };

  const runAll = async () => {
    await Promise.all(hostChecks.map((c) => runSingle(c)));
  };

  return (
    <div className="nm-content">
      {/* Session SLA & Availability Summary */}
      <section className="nm-panel-card" style={{ marginBottom: 12 }}>
        <div className="nm-panel-card-head">
          <h3 className="nm-panel-card-title">{t('metricSessionSla')}</h3>
          <span
            className={`nm-badge nm-mono ${
              sessionUptimePct == null
                ? ''
                : sessionUptimePct >= 99
                  ? 'nm-badge-ok'
                  : sessionUptimePct >= 95
                    ? 'nm-badge-warn'
                    : 'nm-badge-crit'
            }`}
          >
            {sessionUptimePct != null ? `${sessionUptimePct.toFixed(2)}%` : '--'}
          </span>
        </div>
        <div className="nm-micro-grid nm-mono">
          <div className="nm-micro-pill">
            <span className="nm-micro-label">{t('metricSessionSla')}</span>
            <span className="nm-micro-val">
              {state?.liveSamples ?? 0} / {state?.totalSamples ?? 0} live
            </span>
          </div>
          <div className="nm-micro-pill">
            <span className="nm-micro-label">{t('metricSessionTransfer')}</span>
            <span className="nm-micro-val">
              ↓{formatBytes(state?.sessionRxBytes ?? 0)} · ↑{formatBytes(state?.sessionTxBytes ?? 0)}
            </span>
          </div>
          <div className="nm-micro-pill">
            <span className="nm-micro-label">{t('healthChecksTitle')}</span>
            <span className="nm-micro-val">
              {Object.values(results).filter((r) => r.ok).length} / {hostChecks.length} OK
            </span>
          </div>
        </div>
      </section>

      {/* Add Custom Endpoint Health Check */}
      <section className="nm-panel-card" style={{ marginBottom: 12 }}>
        <div className="nm-panel-card-head">
          <h3 className="nm-panel-card-title">{t('addHealthCheck')}</h3>
        </div>
        <div className="nm-toolbar-group" style={{ alignItems: 'flex-end' }}>
          <label className="nm-field-label" style={{ minWidth: 140 }}>
            <span>{t('checkName')}</span>
            <input
              type="text"
              className="nm-input"
              placeholder="API /health"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label className="nm-field-label" style={{ minWidth: 110 }}>
            <span>{t('checkKind')}</span>
            <select
              className="nm-select"
              value={kind}
              onChange={(e) => setKind(e.target.value as HealthCheckKind)}
            >
              <option value="http">HTTP(S)</option>
              <option value="tcp">TCP Port</option>
              <option value="process">Process / Unit</option>
            </select>
          </label>
          <label className="nm-field-label" style={{ flex: 1, minWidth: 200 }}>
            <span>{t('checkTarget')}</span>
            <input
              type="text"
              className="nm-input nm-mono"
              placeholder={
                kind === 'http'
                  ? 'http://127.0.0.1:8080/health'
                  : kind === 'tcp'
                    ? '127.0.0.1'
                    : 'nginx.service'
              }
              value={target}
              onChange={(e) => setTarget(e.target.value)}
            />
          </label>
          {kind === 'tcp' && (
            <label className="nm-field-label" style={{ width: 90 }}>
              <span>{t('checkPort')}</span>
              <input
                type="number"
                className="nm-input nm-mono"
                min={1}
                max={65535}
                value={port}
                onChange={(e) => setPort(e.target.value)}
              />
            </label>
          )}
          {kind === 'http' && (
            <label className="nm-field-label" style={{ width: 110 }}>
              <span>{t('checkExpectedStatus')}</span>
              <input
                type="number"
                className="nm-input nm-mono"
                min={100}
                max={599}
                value={expectedStatus}
                onChange={(e) => setExpectedStatus(e.target.value)}
              />
            </label>
          )}
          <button type="button" className="nm-btn nm-btn-primary" onClick={handleAdd}>
            + {t('addHealthCheck')}
          </button>
        </div>
        {formError && <div className="nm-panel-card-sub" style={{ color: 'var(--plugin-crit)' }}>{formError}</div>}
      </section>

      {/* Configured Checks List */}
      <section className="nm-panel-card">
        <div className="nm-panel-card-head">
          <h3 className="nm-panel-card-title">
            {t('healthChecksTitle')} ({hostChecks.length})
          </h3>
          <button
            type="button"
            className="nm-btn nm-btn-sm nm-btn-primary"
            disabled={hostChecks.length === 0}
            onClick={() => void runAll()}
          >
            {t('runAllChecks')}
          </button>
        </div>

        {hostChecks.length === 0 ? (
          <p className="nm-panel-card-sub">{t('healthChecksEmpty')}</p>
        ) : (
          <div className="nm-disk-list">
            {hostChecks.map((check) => {
              const res = results[check.id];
              const busy = Boolean(runningIds[check.id]);
              return (
                <div key={check.id} className="nm-alert-row">
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span className="nm-badge nm-badge-info nm-mono">{check.kind.toUpperCase()}</span>
                      <strong>{check.name}</strong>
                      {res && (
                        <span className={`nm-badge nm-mono ${res.ok ? 'nm-badge-ok' : 'nm-badge-crit'}`}>
                          {res.statusText}
                        </span>
                      )}
                    </div>
                    <div className="nm-panel-card-sub nm-mono">
                      {check.target}
                      {check.kind === 'tcp' && check.port ? `:${check.port}` : ''}
                      {res ? ` · ${formatLatency(res.latencyMs)} · ${formatRelativeAge(res.checkedAt, now, locale)}` : ''}
                    </div>
                  </div>
                  <div className="nm-toolbar-group">
                    <button
                      type="button"
                      className="nm-btn nm-btn-sm"
                      disabled={busy}
                      onClick={() => void runSingle(check)}
                    >
                      {t('runCheck')}
                    </button>
                    <button
                      type="button"
                      className="nm-btn nm-btn-sm nm-btn-danger"
                      onClick={() => handleDelete(check.id)}
                    >
                      {t('deleteCheck')}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
