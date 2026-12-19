import * as M from '@netcatty/plugin-sdk/semantic';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { type PluginDataGridColumn, type PluginDataGridSort } from '@netcatty/plugin-sdk/semantic';
import type { SafeContainerAction, SafeServiceAction } from '../../domain/collectors';
import type { I18nKey } from '../../domain/i18n';
import type {
  ContainerRow,
  LogPriorityFilter,
  MonitorHostRef,
  MonitorOsFamily,
  SystemdServiceRow,
  SystemLogSource,
} from '../../domain/types';
import type { MonitorHostBridge } from '../../services/hostBridge';
import type { MonitorEngine } from '../../services/monitorEngine';

export interface ServicesTabProps {
  host: MonitorHostRef;
  osFamily?: MonitorOsFamily;
  engine: MonitorEngine;
  bridge: MonitorHostBridge;
  t: (key: I18nKey) => string;
}

type PendingOp =
  | { kind: 'service'; unit: string; action: SafeServiceAction }
  | { kind: 'container'; runtime: 'docker' | 'podman'; id: string; name: string; action: SafeContainerAction };

type LogTarget =
  | { kind: 'service'; unit: string }
  | { kind: 'container'; runtime: 'docker' | 'podman'; id: string; name: string }
  | { kind: 'system'; source: SystemLogSource };

export default function ServicesTab({ host, osFamily, engine, bridge, t }: ServicesTabProps) {
  const [services, setServices] = useState<SystemdServiceRow[]>([]);
  const [containers, setContainers] = useState<ContainerRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [subMode, setSubMode] = useState<'services' | 'containers'>('services');
  const [stateFilter, setStateFilter] = useState<'all' | 'active' | 'failed'>('all');
  const [query, setQuery] = useState('');
  const [serviceSort, setServiceSort] = useState<PluginDataGridSort | null>({ column: 'unit', direction: 'asc' });
  const [containerSort, setContainerSort] = useState<PluginDataGridSort | null>({ column: 'name', direction: 'asc' });
  const [selectedUnit, setSelectedUnit] = useState<string | null>(null);
  const [selectedContainerKey, setSelectedContainerKey] = useState<string | null>(null);

  const [logTarget, setLogTarget] = useState<LogTarget | null>(null);
  const [logLines, setLogLines] = useState<50 | 120 | 500>(120);
  const [logPriority, setLogPriority] = useState<LogPriorityFilter>('warn');
  const [logKeyword, setLogKeyword] = useState('');
  const [logText, setLogText] = useState('');
  const [logLoading, setLogLoading] = useState(false);

  const [pendingOp, setPendingOp] = useState<PendingOp | null>(null);
  const [opBusy, setOpBusy] = useState(false);

  const flashNotice = useCallback((msg: string) => {
    setNotice(msg);
    setTimeout(() => {
      setNotice((curr) => (curr === msg ? null : curr));
    }, 2_600);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await engine.fetchServicesAndContainers(host);
      setServices(data.services);
      setContainers(data.containers);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [engine, host]);

  useEffect(() => {
    void load();
  }, [load]);

  const filteredServices = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = services.filter((s) => {
      if (stateFilter === 'active' && s.activeState !== 'active') return false;
      if (stateFilter === 'failed' && s.activeState !== 'failed') return false;
      if (!q) return true;
      return s.unit.toLowerCase().includes(q) || s.description.toLowerCase().includes(q);
    });
    if (serviceSort) {
      const dir = serviceSort.direction === 'asc' ? 1 : -1;
      list.sort((a, b) => {
        switch (serviceSort.column) {
          case 'active': return a.activeState.localeCompare(b.activeState) * dir;
          case 'sub': return a.subState.localeCompare(b.subState) * dir;
          case 'load': return a.loadState.localeCompare(b.loadState) * dir;
          case 'manager': return (a.manager ?? 'systemd').localeCompare(b.manager ?? 'systemd') * dir;
          case 'description': return a.description.localeCompare(b.description) * dir;
          default: return a.unit.localeCompare(b.unit) * dir;
        }
      });
    }
    return list;
  }, [services, stateFilter, query, serviceSort]);

  const filteredContainers = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = containers.filter((c) => {
      if (stateFilter === 'active' && c.state !== 'running') return false;
      if (stateFilter === 'failed' && c.state === 'running') return false;
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        c.image.toLowerCase().includes(q) ||
        c.id.toLowerCase().includes(q)
      );
    });
    if (containerSort) {
      const dir = containerSort.direction === 'asc' ? 1 : -1;
      list.sort((a, b) => {
        switch (containerSort.column) {
          case 'runtime': return a.runtime.localeCompare(b.runtime) * dir;
          case 'state': return a.state.localeCompare(b.state) * dir;
          case 'cpu': {
            const av = Number.parseFloat(a.cpuPercent ?? '-1');
            const bv = Number.parseFloat(b.cpuPercent ?? '-1');
            return ((Number.isFinite(av) ? av : -1) - (Number.isFinite(bv) ? bv : -1)) * dir;
          }
          case 'mem': {
            const av = Number.parseFloat(a.memPercent ?? '-1');
            const bv = Number.parseFloat(b.memPercent ?? '-1');
            return ((Number.isFinite(av) ? av : -1) - (Number.isFinite(bv) ? bv : -1)) * dir;
          }
          case 'status': return a.status.localeCompare(b.status) * dir;
          case 'image': return a.image.localeCompare(b.image) * dir;
          default: return a.name.localeCompare(b.name) * dir;
        }
      });
    }
    return list;
  }, [containers, stateFilter, query, containerSort]);

  const serviceColumns = useMemo<PluginDataGridColumn[]>(
    () => [
      { name: 'unit', type: 'text', width: 220, sortable: true },
      { name: 'manager', type: 'text', width: 84, sortable: true },
      { name: 'active', type: 'text', width: 92, sortable: true },
      { name: 'sub', type: 'text', width: 92, sortable: true },
      { name: 'load', type: 'text', width: 84, sortable: true },
      { name: 'description', type: 'text', width: 320, sortable: true },
    ],
    [],
  );

  const containerColumns = useMemo<PluginDataGridColumn[]>(
    () => [
      { name: 'runtime', type: 'text', width: 76, sortable: true },
      { name: 'name', type: 'text', width: 160, sortable: true },
      { name: 'state', type: 'text', width: 88, sortable: true },
      { name: 'cpu', type: 'text', width: 76, sortable: true },
      { name: 'mem', type: 'text', width: 145, sortable: true },
      { name: 'netIo', type: 'text', width: 135 },
      { name: 'blockIo', type: 'text', width: 125 },
      { name: 'status', type: 'text', width: 140, sortable: true },
      { name: 'image', type: 'text', width: 185, sortable: true },
      { name: 'ports', type: 'text', width: 160 },
    ],
    [],
  );

  const defaultSystemLogSource: SystemLogSource =
    osFamily === 'macos' ? 'macos' : osFamily === 'windows' ? 'windows' : 'journald';

  const fetchLogsForTarget = useCallback(
    async (target: LogTarget, lines: 50 | 120 | 500, priority: LogPriorityFilter) => {
      setLogTarget(target);
      setLogPriority(priority);
      setLogLoading(true);
      setLogText(t('logsLoading'));
      try {
        const out =
          target.kind === 'service'
            ? await engine.fetchServiceLogs(host, target.unit, lines, priority)
            : target.kind === 'container'
              ? await engine.fetchContainerLogs(host, target.runtime, target.id, lines)
              : await engine.fetchSystemLogs(host, target.source, lines, priority);
        setLogText(out);
      } catch (err) {
        setLogText(err instanceof Error ? err.message : String(err));
      } finally {
        setLogLoading(false);
      }
    },
    [engine, host, t],
  );

  const executeOp = async (op: PendingOp) => {
    setOpBusy(true);
    setError(null);
    setNotice(null);
    try {
      const msg =
        op.kind === 'service'
          ? await engine.runServiceAction(host, op.unit, op.action)
          : await engine.runContainerAction(host, op.runtime, op.id, op.action);
      flashNotice(msg);
      setPendingOp(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPendingOp(null);
    } finally {
      setOpBusy(false);
    }
  };

  const requestOp = async (op: PendingOp) => {
    const targetLabel = op.kind === 'service' ? op.unit : `${op.runtime}:${op.name}`;
    const hostConfirmed = await bridge.confirmAction({
      title: t('confirmOpTitle'),
      message: `${op.action.toUpperCase()} ${targetLabel} on ${host.label}?`,
      confirmLabel: op.action.toUpperCase(),
      destructive: op.action === 'stop',
    });
    if (hostConfirmed === true) {
      await executeOp(op);
    } else if (hostConfirmed === null) {
      setPendingOp(op);
    }
  };

  const selectedService = useMemo(
    () => (subMode === 'services' && selectedUnit ? filteredServices.find((s) => s.unit === selectedUnit) ?? null : null),
    [subMode, selectedUnit, filteredServices],
  );
  const selectedContainer = useMemo(
    () =>
      subMode === 'containers' && selectedContainerKey
        ? filteredContainers.find((c) => `${c.runtime}:${c.id}` === selectedContainerKey) ?? null
        : null,
    [subMode, selectedContainerKey, filteredContainers],
  );

  const selectedServiceIndices = useMemo(() => {
    if (!selectedUnit) return [];
    const idx = filteredServices.findIndex((s) => s.unit === selectedUnit);
    return idx >= 0 ? [idx] : [];
  }, [filteredServices, selectedUnit]);

  const selectedContainerIndices = useMemo(() => {
    if (!selectedContainerKey) return [];
    const idx = filteredContainers.findIndex((c) => `${c.runtime}:${c.id}` === selectedContainerKey);
    return idx >= 0 ? [idx] : [];
  }, [filteredContainers, selectedContainerKey]);

  const displayedLogText = useMemo(() => {
    const kw = logKeyword.trim().toLowerCase();
    if (!kw || logLoading) return logText;
    const matched = logText
      .split(/\r?\n/)
      .filter((line) => line.toLowerCase().includes(kw));
    return matched.length > 0 ? matched.join('\n') : `(no lines matching "${logKeyword.trim()}")`;
  }, [logText, logKeyword, logLoading]);

  const logTitle = useMemo(() => {
    if (!logTarget) return null;
    if (logTarget.kind === 'service') return logTarget.unit;
    if (logTarget.kind === 'container') return `${logTarget.runtime}:${logTarget.name}`;
    return `${t('systemLogsTitle')} (${logTarget.source})`;
  }, [logTarget, t]);

  const handleCopyLogs = async () => {
    if (!logTitle) return;
    const ok = await bridge.copyText(displayedLogText, `Copy Logs (${logTitle})`);
    flashNotice(ok ? t('copied') : t('copyFailed'));
  };

  const isSystemdService = !selectedService?.manager || selectedService.manager === 'systemd';

  return (
    <M.Stack direction="col" gap={10} layout={{ flex: 1, minHeight: 0, width: '100%', px: 16, py: 12 }}>
      <M.Stack direction="row" gap={8} align="center" wrap justify="between" layout={{ flexShrink: 0 }}>
        <M.Stack direction="row" gap={6} align="center" wrap>
          <M.Tabs
            variant="pill"
            value={subMode}
            onChange={(v) => setSubMode(v as 'services' | 'containers')}
            items={[
              { id: 'services', label: t('servicesTitle'), badge: services.length },
              { id: 'containers', label: t('containersTitle'), badge: containers.length },
            ]}
          />
          <M.Input size="sm" onChange={(e) => setQuery(e)} placeholder={t('searchServices')} value={String(query)} type="search" layout={{ width: 200 }} />
          <M.Select
            size="sm"
            value={stateFilter}
            onChange={(e) => setStateFilter(e as 'all' | 'active' | 'failed')}
            options={[
              { value: 'all', label: t('allStates') },
              { value: 'active', label: t('activeOnly') },
              { value: 'failed', label: t('failedOnly') },
            ]}
          />
        </M.Stack>
        <M.Stack direction="row" gap={6} align="center" wrap>
          <M.Button onClick={() => void fetchLogsForTarget({ kind: 'system', source: defaultSystemLogSource }, logLines, 'warn')} size="xs" variant="secondary">
            {t('systemLogsTitle')}
          </M.Button>
          <M.Button onClick={() => void load()} disabled={loading} size="xs" variant="secondary">
            {t('refreshNow')}
          </M.Button>
        </M.Stack>
      </M.Stack>

      {error && (
        <M.Box surface="warning-soft" radius="sm" layout={{ px: 10, py: 7, flexShrink: 0 }}>
          <M.Text variant="caption" tone="warning">{error}</M.Text>
        </M.Box>
      )}
      {notice && (
        <M.Box surface="success-soft" radius="sm" layout={{ px: 10, py: 7, flexShrink: 0 }}>
          <M.Text variant="mono" size="xs" tone="success">{notice}</M.Text>
        </M.Box>
      )}

      {selectedService && (
        <M.Stack direction="row" gap={8} align="center" wrap justify="between" layout={{ px: 10, py: 7, surface: 'subtle', border: 'all', radius: 'sm', flexShrink: 0 }}>
          <M.Text variant="mono" size="xs" truncate layout={{ flex: 1 }}>
            <M.Text variant="mono" size="xs" weight="semibold">{selectedService.unit}</M.Text> · {selectedService.activeState}/{selectedService.subState}
            {selectedService.manager ? ` (${selectedService.manager})` : ''}
          </M.Text>
          <M.Stack direction="row" gap={6} align="center" wrap layout={{ flexShrink: 0 }}>
            {isSystemdService && (
              <>
                <M.Button onClick={() => void requestOp({ kind: 'service', unit: selectedService.unit, action: 'start' })} disabled={opBusy} size="xs" variant="secondary">
                  {t('actionStart')}
                </M.Button>
                <M.Button onClick={() => void requestOp({ kind: 'service', unit: selectedService.unit, action: 'restart' })} disabled={opBusy} size="xs" variant="secondary">
                  {t('actionRestart')}
                </M.Button>
                <M.Button onClick={() => void requestOp({ kind: 'service', unit: selectedService.unit, action: 'reload' })} disabled={opBusy} size="xs" variant="secondary">
                  {t('actionReload')}
                </M.Button>
                <M.Button onClick={() => void requestOp({ kind: 'service', unit: selectedService.unit, action: 'stop' })} disabled={opBusy} size="xs" variant="destructive">
                  {t('actionStop')}
                </M.Button>
                <M.Button onClick={() => void fetchLogsForTarget({ kind: 'service', unit: selectedService.unit }, logLines, 'all')} size="xs" variant="primary">
                  {t('viewLogs')} (journalctl)
                </M.Button>
              </>
            )}
          </M.Stack>
        </M.Stack>
      )}

      {selectedContainer && (
        <M.Stack direction="row" gap={8} align="center" wrap justify="between" layout={{ px: 10, py: 7, surface: 'subtle', border: 'all', radius: 'sm', flexShrink: 0 }}>
          <M.Text variant="mono" size="xs" truncate layout={{ flex: 1 }}>
            <M.Text variant="mono" size="xs" weight="semibold">{selectedContainer.name}</M.Text> ({selectedContainer.id}) · {selectedContainer.state}
            {selectedContainer.cpuPercent ? ` · CPU ${selectedContainer.cpuPercent}` : ''}
            {selectedContainer.memUsage ? ` · MEM ${selectedContainer.memUsage}` : ''}
          </M.Text>
          <M.Stack direction="row" gap={6} align="center" wrap layout={{ flexShrink: 0 }}>
            <M.Button
              onClick={() =>
                void requestOp({
                  kind: 'container',
                  runtime: selectedContainer.runtime,
                  id: selectedContainer.id,
                  name: selectedContainer.name,
                  action: 'start',
                })
              }
              disabled={opBusy}
              size="xs"
              variant="secondary"
            >
              {t('actionStart')}
            </M.Button>
            <M.Button
              onClick={() =>
                void requestOp({
                  kind: 'container',
                  runtime: selectedContainer.runtime,
                  id: selectedContainer.id,
                  name: selectedContainer.name,
                  action: 'restart',
                })
              }
              disabled={opBusy}
              size="xs"
              variant="secondary"
            >
              {t('actionRestart')}
            </M.Button>
            <M.Button
              onClick={() =>
                void requestOp({
                  kind: 'container',
                  runtime: selectedContainer.runtime,
                  id: selectedContainer.id,
                  name: selectedContainer.name,
                  action: 'stop',
                })
              }
              disabled={opBusy}
              size="xs"
              variant="destructive"
            >
              {t('actionStop')}
            </M.Button>
            <M.Button
              onClick={() =>
                void fetchLogsForTarget(
                  {
                    kind: 'container',
                    runtime: selectedContainer.runtime,
                    id: selectedContainer.id,
                    name: selectedContainer.name,
                  },
                  logLines,
                  logPriority,
                )
              }
              size="xs"
              variant="primary"
            >
              {t('viewLogs')} ({selectedContainer.runtime} logs)
            </M.Button>
          </M.Stack>
        </M.Stack>
      )}

      {subMode === 'services' ? (
        <M.DataGrid
          columns={serviceColumns}
          rows={filteredServices.map((s) => ({
            unit: s.unit,
            manager: s.manager ?? 'systemd',
            active: s.activeState,
            sub: s.subState,
            load: s.loadState,
            description: s.description,
          }))}
          rowKeyField="unit"
          selectedRowIndices={selectedServiceIndices}
          sort={serviceSort}
          onSortChange={setServiceSort}
          loading={loading && services.length === 0}
          onCellSelect={({ rowIndex }) => {
            const svc = filteredServices[rowIndex];
            setSelectedUnit(svc ? svc.unit : null);
          }}
          onCellDoubleClick={({ rowIndex }) => {
            const svc = filteredServices[rowIndex];
            if (svc && (!svc.manager || svc.manager === 'systemd')) {
              void fetchLogsForTarget({ kind: 'service', unit: svc.unit }, logLines, 'all');
            }
          }}
          emptyMessage={error ? error : t('noServices')}
          layout={{ width: '100%', minHeight: 220, flex: 1 }}
        />
      ) : (
        <M.DataGrid
          columns={containerColumns}
          rows={filteredContainers.map((c) => ({
            runtime: c.runtime,
            name: c.name,
            state: c.state,
            cpu: c.cpuPercent || '--',
            mem: c.memUsage ? `${c.memUsage}${c.memPercent ? ` (${c.memPercent})` : ''}` : '--',
            netIo: c.netIo || '--',
            blockIo: c.blockIo || '--',
            status: c.status,
            image: c.image,
            ports: c.ports || '--',
          }))}
          selectedRowIndices={selectedContainerIndices}
          sort={containerSort}
          onSortChange={setContainerSort}
          loading={loading && containers.length === 0}
          onCellSelect={({ rowIndex }) => {
            const ctr = filteredContainers[rowIndex];
            setSelectedContainerKey(ctr ? `${ctr.runtime}:${ctr.id}` : null);
          }}
          onCellDoubleClick={({ rowIndex }) => {
            const ctr = filteredContainers[rowIndex];
            if (ctr) {
              void fetchLogsForTarget(
                { kind: 'container', runtime: ctr.runtime, id: ctr.id, name: ctr.name },
                logLines,
                logPriority,
              );
            }
          }}
          emptyMessage={error ? error : t('noContainers')}
          layout={{ width: '100%', minHeight: 220, flex: 1 }}
        />
      )}

      {logTarget && logTitle && (
        <M.Card padding={10} layout={{ gap: 8, radius: 'md', flexShrink: 0 }}>
          <M.Stack direction="row" gap={8} align="center" wrap justify="between">
            <M.Stack direction="row" gap={6} align="center" wrap>
              <M.Text variant="mono" size="sm" weight="semibold">{logTitle}</M.Text>
              {logTarget.kind === 'system' && (
                <M.Tabs
                  variant="pill"
                  value={logTarget.source}
                  onChange={(src) => void fetchLogsForTarget({ kind: 'system', source: src as SystemLogSource }, logLines, logPriority)}
                  items={[
                    { id: 'journald', label: t('logSourceJournald') },
                    { id: 'dmesg', label: t('logSourceDmesg') },
                    { id: 'syslog', label: t('logSourceSyslog') },
                    { id: 'macos', label: t('logSourceMacos') },
                  ]}
                />
              )}
              {(logTarget.kind === 'service' || (logTarget.kind === 'system' && (logTarget.source === 'journald' || logTarget.source === 'macos'))) && (
                <M.Select
                  size="xs"
                  value={logPriority}
                  onChange={(e) => {
                    const nextPrio = e as LogPriorityFilter;
                    setLogPriority(nextPrio);
                    void fetchLogsForTarget(logTarget, logLines, nextPrio);
                  }}
                  options={[
                    { value: 'all', label: t('logPriorityAll') },
                    { value: 'warn', label: t('logPriorityWarn') },
                    { value: 'err', label: t('logPriorityErr') },
                  ]}
                />
              )}
              <M.Select
                size="xs"
                value={String(logLines)}
                onChange={(e) => {
                  const nextLines = Number(e) as 50 | 120 | 500;
                  setLogLines(nextLines);
                  void fetchLogsForTarget(logTarget, nextLines, logPriority);
                }}
                options={[
                  { value: '50', label: '50 lines' },
                  { value: '120', label: '120 lines' },
                  { value: '500', label: '500 lines' },
                ]}
              />
              <M.Input size="xs" onChange={(e) => setLogKeyword(e)} placeholder={t('logFilterPlaceholder')} value={String(logKeyword)} type="search" layout={{ width: 170 }} />
            </M.Stack>
            <M.Stack direction="row" gap={6} align="center" wrap>
              <M.Button onClick={() => void fetchLogsForTarget(logTarget, logLines, logPriority)} disabled={logLoading} size="xs" variant="secondary">
                {t('refreshNow')}
              </M.Button>
              <M.Button onClick={() => void handleCopyLogs()} disabled={logLoading} size="xs" variant="secondary">
                {t('copyLogs')}
              </M.Button>
              <M.Button onClick={() => setLogTarget(null)} size="xs" variant="ghost">
                {t('closeLogs')}
              </M.Button>
            </M.Stack>
          </M.Stack>
          <M.CodeEditor value={displayedLogText} language="plaintext" readOnly lineNumbers="on" wordWrap="on" minimap={false} height={220} layout={{ width: '100%', height: 220 }} />
        </M.Card>
      )}

      {pendingOp && (
        <M.Card padding={12} tone={pendingOp.action === 'stop' ? 'danger' : 'warning'} layout={{ gap: 8, radius: 'md', flexShrink: 0 }}>
          <M.Text variant="h3" weight="semibold">{t('confirmOpTitle')}</M.Text>
          <M.Text variant="caption" tone="muted">
            <M.Text variant="mono" weight="semibold">{pendingOp.action.toUpperCase()}</M.Text>{' '}
            <M.Text variant="mono">
              {pendingOp.kind === 'service' ? pendingOp.unit : `${pendingOp.runtime}:${pendingOp.name}`}
            </M.Text>{' '}
            ({host.label})?
          </M.Text>
          <M.Stack direction="row" gap={8} align="center" justify="end">
            <M.Button onClick={() => setPendingOp(null)} disabled={opBusy} size="xs" variant="secondary">
              {t('cancel')}
            </M.Button>
            <M.Button onClick={() => void executeOp(pendingOp)} disabled={opBusy} size="xs" variant={pendingOp.action === 'stop' ? 'destructive' : 'primary'}>
              {pendingOp.action.toUpperCase()}
            </M.Button>
          </M.Stack>
        </M.Card>
      )}
    </M.Stack>
  );
}
