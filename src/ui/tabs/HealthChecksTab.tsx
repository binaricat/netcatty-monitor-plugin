import * as M from '@netcatty/plugin-sdk/semantic';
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
    <M.ScrollArea layout={{ flex: 1, minHeight: 0, width: '100%', px: 16, py: 14 }}>
      <M.Stack direction="col" gap={12} layout={{ width: '100%' }}>
        {/* Session SLA & Availability Summary */}
        <M.Card padding={14} layout={{ gap: 10, radius: 'md' }}>
          <M.Stack direction="row" gap={8} align="center" justify="between">
            <M.Text variant="h3" weight="semibold">{t('metricSessionSla')}</M.Text>
            <M.Badge size="sm" tone={sessionUptimePct == null ? 'muted' : sessionUptimePct >= 99 ? 'success' : 'warning'}>
              {sessionUptimePct != null ? `${sessionUptimePct.toFixed(2)}%` : '--'}
            </M.Badge>
          </M.Stack>
          <M.Grid columns={3} gap={8} layout={{ width: '100%' }}>
            <M.Box surface="subtle" radius="sm" layout={{ px: 10, py: 8, gap: 2 }}>
              <M.Text variant="caption" size="xs" tone="muted">{t('metricSessionSla')}</M.Text>
              <M.Text variant="mono" size="sm" weight="semibold">
                {state?.liveSamples ?? 0} / {state?.totalSamples ?? 0} live
              </M.Text>
            </M.Box>
            <M.Box surface="subtle" radius="sm" layout={{ px: 10, py: 8, gap: 2 }}>
              <M.Text variant="caption" size="xs" tone="muted">{t('metricSessionTransfer')}</M.Text>
              <M.Text variant="mono" size="sm" weight="semibold">
                ↓{formatBytes(state?.sessionRxBytes ?? 0)} · ↑{formatBytes(state?.sessionTxBytes ?? 0)}
              </M.Text>
            </M.Box>
            <M.Box surface="subtle" radius="sm" layout={{ px: 10, py: 8, gap: 2 }}>
              <M.Text variant="caption" size="xs" tone="muted">{t('healthChecksTitle')}</M.Text>
              <M.Text variant="mono" size="sm" weight="semibold">
                {Object.values(results).filter((r) => r.ok).length} / {hostChecks.length} OK
              </M.Text>
            </M.Box>
          </M.Grid>
        </M.Card>

        {/* Add Custom Endpoint Health Check */}
        <M.Card padding={14} layout={{ gap: 10, radius: 'md' }}>
          <M.Text variant="h3" weight="semibold">{t('addHealthCheck')}</M.Text>
          <M.Stack direction="row" gap={8} align="end" wrap>
            <M.Stack direction="col" gap={4} layout={{ width: 170 }}>
              <M.Text variant="caption" size="xs" tone="muted">{t('checkName')}</M.Text>
              <M.Input size="sm" onChange={(e) => setName(e)} placeholder="API /health" value={String(name)} type="text" layout={{ width: '100%' }} />
            </M.Stack>
            <M.Stack direction="col" gap={4}>
              <M.Text variant="caption" size="xs" tone="muted">{t('checkKind')}</M.Text>
              <M.Select
                size="sm"
                value={kind}
                onChange={(e) => setKind(e as HealthCheckKind)}
                options={[
                  { value: 'http', label: 'HTTP(S)' },
                  { value: 'tcp', label: 'TCP Port' },
                  { value: 'process', label: 'Process / Unit' },
                ]}
              />
            </M.Stack>
            <M.Stack direction="col" gap={4} layout={{ flex: 1, minWidth: 200 }}>
              <M.Text variant="caption" size="xs" tone="muted">{t('checkTarget')}</M.Text>
              <M.Input
                size="sm"
                onChange={(e) => setTarget(e)}
                placeholder={
                  kind === 'http'
                    ? 'http://127.0.0.1:8080/health'
                    : kind === 'tcp'
                      ? '127.0.0.1'
                      : 'nginx.service'
                }
                value={String(target)}
                type="text"
                layout={{ width: '100%' }}
              />
            </M.Stack>
            {kind === 'tcp' && (
              <M.Stack direction="col" gap={4} layout={{ width: 88 }}>
                <M.Text variant="caption" size="xs" tone="muted">{t('checkPort')}</M.Text>
                <M.Input size="sm" onChange={(e) => setPort(e)} value={String(port)} type="number" layout={{ width: '100%' }} />
              </M.Stack>
            )}
            {kind === 'http' && (
              <M.Stack direction="col" gap={4} layout={{ width: 108 }}>
                <M.Text variant="caption" size="xs" tone="muted">{t('checkExpectedStatus')}</M.Text>
                <M.Input size="sm" onChange={(e) => setExpectedStatus(e)} value={String(expectedStatus)} type="number" layout={{ width: '100%' }} />
              </M.Stack>
            )}
            <M.Button onClick={handleAdd} size="sm" variant="primary">
              + {t('addHealthCheck')}
            </M.Button>
          </M.Stack>
          {formError && (
            <M.Box surface="danger-soft" radius="sm" layout={{ px: 9, py: 6 }}>
              <M.Text variant="caption" size="xs" tone="danger">{formError}</M.Text>
            </M.Box>
          )}
        </M.Card>

        {/* Configured Checks List */}
        <M.Card padding={14} layout={{ gap: 10, radius: 'md' }}>
          <M.Stack direction="row" gap={8} align="center" justify="between">
            <M.Text variant="h3" weight="semibold">
              {t('healthChecksTitle')} ({hostChecks.length})
            </M.Text>
            <M.Button onClick={() => void runAll()} disabled={hostChecks.length === 0} size="xs" variant="primary">
              {t('runAllChecks')}
            </M.Button>
          </M.Stack>

          {hostChecks.length === 0 ? (
            <M.Text variant="caption" tone="muted">{t('healthChecksEmpty')}</M.Text>
          ) : (
            <M.Stack direction="col" gap={6}>
              {hostChecks.map((check) => {
                const res = results[check.id];
                const busy = Boolean(runningIds[check.id]);
                return (
                  <M.Stack
                    key={check.id}
                    direction="row"
                    gap={10}
                    align="center"
                    justify="between"
                    layout={{ px: 10, py: 8, surface: 'subtle', border: 'all', radius: 'sm' }}
                  >
                    <M.Stack direction="col" gap={3} layout={{ flex: 1, minWidth: 0 }}>
                      <M.Stack direction="row" gap={6} align="center" wrap>
                        <M.Badge size="xs" tone="muted">{check.kind.toUpperCase()}</M.Badge>
                        <M.Text variant="body" size="sm" weight="semibold">{check.name}</M.Text>
                        {res && (
                          <M.Badge size="xs" tone={res.ok ? 'success' : 'danger'}>
                            {res.statusText}
                          </M.Badge>
                        )}
                      </M.Stack>
                      <M.Text variant="mono" size="xs" tone="muted" truncate>
                        {check.target}
                        {check.kind === 'tcp' && check.port ? `:${check.port}` : ''}
                        {res ? ` · ${formatLatency(res.latencyMs)} · ${formatRelativeAge(res.checkedAt, now, locale)}` : ''}
                      </M.Text>
                    </M.Stack>
                    <M.Stack direction="row" gap={6} align="center" layout={{ flexShrink: 0 }}>
                      <M.Button onClick={() => void runSingle(check)} disabled={busy} size="xs" variant="secondary">
                        {t('runCheck')}
                      </M.Button>
                      <M.Button onClick={() => handleDelete(check.id)} size="xs" variant="destructive">
                        {t('deleteCheck')}
                      </M.Button>
                    </M.Stack>
                  </M.Stack>
                );
              })}
            </M.Stack>
          )}
        </M.Card>
      </M.Stack>
    </M.ScrollArea>
  );
}
