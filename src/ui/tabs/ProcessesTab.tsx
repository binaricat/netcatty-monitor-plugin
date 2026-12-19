import * as M from '@netcatty/plugin-sdk/semantic';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type PluginDataGridColumn, type PluginDataGridSort } from '@netcatty/plugin-sdk/semantic';
import type { SafeProcessSignal } from '../../domain/collectors';
import { formatRssKb } from '../../domain/formatting';
import type { I18nKey } from '../../domain/i18n';
import type { MonitorHostRef, ProcessRow } from '../../domain/types';
import type { MonitorHostBridge } from '../../services/hostBridge';
import type { MonitorEngine } from '../../services/monitorEngine';

export interface ProcessesTabProps {
  host: MonitorHostRef;
  engine: MonitorEngine;
  bridge: MonitorHostBridge;
  t: (key: I18nKey) => string;
}

type ProcStateFilter = 'all' | 'running' | 'sleeping' | 'zombie';

function matchesProcState(state: string, filter: ProcStateFilter): boolean {
  if (filter === 'all') return true;
  const ch = state.charAt(0).toUpperCase();
  if (filter === 'running') return ch === 'R';
  if (filter === 'sleeping') return ch === 'S' || ch === 'D' || ch === 'I';
  if (filter === 'zombie') return ch === 'Z';
  return true;
}

export default function ProcessesTab({ host, engine, bridge, t }: ProcessesTabProps) {
  const [rows, setRows] = useState<ProcessRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [paused, setPaused] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [stateFilter, setStateFilter] = useState<ProcStateFilter>('all');
  const [sort, setSort] = useState<PluginDataGridSort | null>({ column: 'cpu', direction: 'desc' });
  const [selectedPid, setSelectedPid] = useState<number | null>(null);
  const [pendingSignal, setPendingSignal] = useState<{ proc: ProcessRow; signal: SafeProcessSignal } | null>(null);
  const [signalBusy, setSignalBusy] = useState(false);
  const inFlightRef = useRef(false);

  const flashNotice = useCallback((msg: string) => {
    setNotice(msg);
    setTimeout(() => {
      setNotice((curr) => (curr === msg ? null : curr));
    }, 2_200);
  }, []);

  const load = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    setLoading(true);
    setError(null);
    try {
      const next = await engine.fetchProcesses(host);
      setRows(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      inFlightRef.current = false;
      setLoading(false);
    }
  }, [engine, host]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (paused) return;
    const timer = setInterval(() => {
      void load();
    }, 6_000);
    return () => clearInterval(timer);
  }, [load, paused]);

  const topCpu = useMemo(() => [...rows].sort((a, b) => b.cpuPercent - a.cpuPercent).slice(0, 5), [rows]);
  const topMem = useMemo(() => [...rows].sort((a, b) => b.memPercent - a.memPercent).slice(0, 5), [rows]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = rows.filter((r) => {
      if (!matchesProcState(r.state, stateFilter)) return false;
      if (!q) return true;
      return (
        String(r.pid).includes(q) ||
        r.user.toLowerCase().includes(q) ||
        r.command.toLowerCase().includes(q)
      );
    });

    if (sort) {
      const dir = sort.direction === 'asc' ? 1 : -1;
      list.sort((a, b) => {
        switch (sort.column) {
          case 'pid': return (a.pid - b.pid) * dir;
          case 'user': return a.user.localeCompare(b.user) * dir;
          case 'cpu': return (a.cpuPercent - b.cpuPercent) * dir;
          case 'mem': return (a.memPercent - b.memPercent) * dir;
          case 'rss': return (a.rssKb - b.rssKb) * dir;
          case 'state': return a.state.localeCompare(b.state) * dir;
          default: return a.command.localeCompare(b.command) * dir;
        }
      });
    }
    return list;
  }, [rows, query, stateFilter, sort]);

  const columns = useMemo<PluginDataGridColumn[]>(
    () => [
      { name: 'pid', type: 'number', width: 78, sortable: true },
      { name: 'user', type: 'text', width: 105, sortable: true },
      { name: 'cpu', type: 'number', width: 78, sortable: true },
      { name: 'mem', type: 'number', width: 78, sortable: true },
      { name: 'rss', type: 'text', width: 92, sortable: true },
      { name: 'state', type: 'text', width: 68, sortable: true },
      { name: 'elapsed', type: 'text', width: 96 },
      { name: 'command', type: 'text', width: 420, sortable: true },
    ],
    [],
  );

  const gridRows = useMemo(
    () =>
      filtered.map((p) => ({
        pid: p.pid,
        user: p.user,
        cpu: `${p.cpuPercent.toFixed(1)}%`,
        mem: `${p.memPercent.toFixed(1)}%`,
        rss: formatRssKb(p.rssKb),
        state: p.state,
        elapsed: p.elapsed,
        command: p.command,
      })),
    [filtered],
  );

  const selectedProc = useMemo(
    () => (selectedPid != null ? filtered.find((p) => p.pid === selectedPid) ?? null : null),
    [filtered, selectedPid],
  );

  const selectedRowIndices = useMemo(() => {
    if (selectedPid == null) return [];
    const idx = filtered.findIndex((p) => p.pid === selectedPid);
    return idx >= 0 ? [idx] : [];
  }, [filtered, selectedPid]);

  const executeSignal = async (proc: ProcessRow, signal: SafeProcessSignal) => {
    setSignalBusy(true);
    setError(null);
    try {
      await engine.sendProcessSignal(host, proc.pid, signal);
      setPendingSignal(null);
      if (signal === 'SIGKILL' || signal === 'SIGTERM') {
        setSelectedPid((curr) => (curr === proc.pid ? null : curr));
      }
      flashNotice(`${signal} -> PID ${proc.pid}`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPendingSignal(null);
    } finally {
      setSignalBusy(false);
    }
  };

  const requestSignal = async (proc: ProcessRow, signal: SafeProcessSignal) => {
    const hostConfirmed = await bridge.confirmAction({
      title: t('processConfirmTitle'),
      message: `${t('processConfirmBody')} ${proc.pid} (${signal})?\n${proc.command}`,
      confirmLabel: `${t('processSendSignal')} (${signal})`,
      destructive: signal === 'SIGKILL' || signal === 'SIGTERM',
    });
    if (hostConfirmed === true) {
      await executeSignal(proc, signal);
    } else if (hostConfirmed === null) {
      setPendingSignal({ proc, signal });
    }
  };

  const handleCopyCommand = async (cmd: string) => {
    const ok = await bridge.copyText(cmd, 'Copy Process Command');
    flashNotice(ok ? t('copied') : t('copyFailed'));
  };

  return (
    <M.Stack direction="col" gap={10} layout={{ flex: 1, minHeight: 0, width: '100%', px: 16, py: 12 }}>
      {/* Top-5 CPU & Memory Quick Summary Strip */}
      {rows.length > 0 && (
        <M.Grid columns={2} gap={10} layout={{ width: '100%', flexShrink: 0 }}>
          <M.Card padding={10} layout={{ gap: 5, radius: 'md' }}>
            <M.Text variant="caption" size="xs" tone="muted" weight="semibold">{t('procTopCpu')}</M.Text>
            {topCpu.map((p) => (
              <M.Stack key={`cpu-${p.pid}`} direction="row" gap={8} align="center" justify="between">
                <M.Text variant="mono" size="xs" truncate layout={{ flex: 1 }}>
                  {p.pid} · {p.command}
                </M.Text>
                <M.Text variant="mono" size="xs" weight="semibold" layout={{ flexShrink: 0 }}>{p.cpuPercent.toFixed(1)}%</M.Text>
              </M.Stack>
            ))}
          </M.Card>
          <M.Card padding={10} layout={{ gap: 5, radius: 'md' }}>
            <M.Text variant="caption" size="xs" tone="muted" weight="semibold">{t('procTopMem')}</M.Text>
            {topMem.map((p) => (
              <M.Stack key={`mem-${p.pid}`} direction="row" gap={8} align="center" justify="between">
                <M.Text variant="mono" size="xs" truncate layout={{ flex: 1 }}>
                  {p.pid} · {p.command}
                </M.Text>
                <M.Text variant="mono" size="xs" weight="semibold" layout={{ flexShrink: 0 }}>
                  {p.memPercent.toFixed(1)}% ({formatRssKb(p.rssKb)})
                </M.Text>
              </M.Stack>
            ))}
          </M.Card>
        </M.Grid>
      )}

      <M.Stack direction="row" gap={8} align="center" wrap justify="between" layout={{ flexShrink: 0 }}>
        <M.Stack direction="row" gap={6} align="center" wrap>
          <M.Input size="sm" onChange={(e) => setQuery(e)} placeholder={t('searchProcesses')} value={String(query)} type="search" layout={{ width: 205 }} />
          <M.Tabs
            variant="pill"
            value={stateFilter}
            onChange={(v) => setStateFilter(v as ProcStateFilter)}
            items={[
              { id: 'all', label: t('procStateAll') },
              { id: 'running', label: t('procStateRunning') },
              { id: 'sleeping', label: t('procStateSleeping') },
              { id: 'zombie', label: t('procStateZombie') },
            ]}
          />
          <M.Badge size="xs" tone="muted">{filtered.length}</M.Badge>
          {notice && <M.Badge size="xs" tone="success">{notice}</M.Badge>}
        </M.Stack>
        <M.Stack direction="row" gap={6} align="center" wrap>
          <M.Button onClick={() => setPaused((p) => !p)} size="xs" variant="secondary" active={paused}>
            {paused ? t('resumeAutoRefresh') : t('pauseAutoRefresh')}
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

      {selectedProc && (
        <M.Stack direction="row" gap={8} align="center" wrap justify="between" layout={{ px: 10, py: 7, surface: 'subtle', border: 'all', radius: 'sm', flexShrink: 0 }}>
          <M.Text variant="mono" size="xs" truncate layout={{ flex: 1 }}>
            PID {selectedProc.pid} ({selectedProc.user}) — {selectedProc.command}
          </M.Text>
          <M.Stack direction="row" gap={6} align="center" wrap layout={{ flexShrink: 0 }}>
            <M.Button onClick={() => void handleCopyCommand(selectedProc.command)} size="xs" variant="secondary">
              {t('copyCommand')}
            </M.Button>
            <M.Button onClick={() => void requestSignal(selectedProc, 'SIGHUP')} disabled={selectedProc.pid <= 1 || signalBusy} size="xs" variant="secondary">
              SIGHUP
            </M.Button>
            <M.Button onClick={() => void requestSignal(selectedProc, 'SIGTERM')} disabled={selectedProc.pid <= 1 || signalBusy} size="xs" variant="secondary">
              {t('processKillTerm')}
            </M.Button>
            <M.Button onClick={() => void requestSignal(selectedProc, 'SIGKILL')} disabled={selectedProc.pid <= 1 || signalBusy} size="xs" variant="destructive">
              {t('processKillForce')}
            </M.Button>
          </M.Stack>
        </M.Stack>
      )}

      <M.DataGrid
        columns={columns}
        rows={gridRows}
        rowKeyField="pid"
        selectedRowIndices={selectedRowIndices}
        sort={sort}
        loading={loading && rows.length === 0}
        onSortChange={setSort}
        onCellSelect={({ rowIndex }) => {
          const proc = filtered[rowIndex];
          setSelectedPid(proc ? proc.pid : null);
        }}
        emptyMessage={error ? error : t('loadingData')}
        layout={{ width: '100%', minHeight: 240, flex: 1 }}
      />

      {pendingSignal && (
        <M.Card padding={12} tone="danger" layout={{ gap: 8, radius: 'md', flexShrink: 0 }}>
          <M.Text variant="h3" weight="semibold">{t('processConfirmTitle')}</M.Text>
          <M.Text variant="caption" tone="muted">
            {t('processConfirmBody')} <M.Text variant="mono" weight="semibold">{pendingSignal.proc.pid}</M.Text> ({pendingSignal.signal})?
          </M.Text>
          <M.Text variant="code">{pendingSignal.proc.command}</M.Text>
          <M.Stack direction="row" gap={8} align="center" justify="end">
            <M.Button onClick={() => setPendingSignal(null)} disabled={signalBusy} size="xs" variant="secondary">
              {t('processCancel')}
            </M.Button>
            <M.Button onClick={() => void executeSignal(pendingSignal.proc, pendingSignal.signal)} disabled={signalBusy} size="xs" variant="destructive">
              {t('processSendSignal')} ({pendingSignal.signal})
            </M.Button>
          </M.Stack>
        </M.Card>
      )}
    </M.Stack>
  );
}
