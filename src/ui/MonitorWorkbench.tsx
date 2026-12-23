import * as M from '@netcatty/plugin-sdk/semantic';
import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { JsonValue, PluginContext } from '@netcatty/plugin-sdk';

import {
  computeAlertBadge,
  createMuteRule,
  DEFAULT_ALERT_THRESHOLDS,
  isAlertMuted,
  normalizeAlertEvents,
  normalizeAlertMutes,
  normalizeAlertThresholds,
  pruneExpiredMutes,
  resolveEffectiveThresholds,
} from '../domain/alerts';
import { formatLatency, formatLoadAverage, formatMarkdownDiagnostics, formatMemoryPercent } from '../domain/formatting';
import { normalizeHealthChecks } from '../domain/healthChecks';
import { createTranslator, resolveMonitorLocale } from '../domain/i18n';
import {
  ALL_OVERVIEW_WIDGETS,
  DEFAULT_MONITOR_INTERVAL,
  normalizeMonitorPanels,
  normalizeVisibleWidgets,
  reorderMonitorHosts,
} from '../domain/panels';
import type {
  AlertMetric,
  AlertMuteRule,
  AlertThresholds,
  HostHealthCheck,
  MonitorHostRef,
  MonitorPanel,
  OverviewWidgetKey,
} from '../domain/types';
import { createMonitorHostBridge, type MonitorHostBridge } from '../services/hostBridge';
import { MonitorEngine, type MonitorEngineSnapshot } from '../services/monitorEngine';
import { FleetOverview } from './FleetOverview';

const HostWorkbench = lazy(() => import('./HostWorkbench'));
const AlertsTab = lazy(() => import('./tabs/AlertsTab'));

const STORAGE_PANELS = 'monitor:panels';
const STORAGE_ACTIVE_PANEL = 'monitor:activePanelId';
const STORAGE_HOSTS = 'monitor:hosts';
const STORAGE_PINNED = 'monitor:pinned';
const STORAGE_HIDDEN_COLS = 'monitor:hiddenCols';
const STORAGE_THRESHOLDS = 'monitor:thresholds';
const STORAGE_VISIBLE_WIDGETS = 'monitor:visibleWidgets';
const STORAGE_ALERTS = 'monitor:alerts';
const STORAGE_MUTES = 'monitor:mutes';
const STORAGE_HEALTH_CHECKS = 'monitor:healthChecks';

function createDefaultPanel(locale: 'en' | 'zh-CN'): MonitorPanel {
  return {
    id: 'default-fleet',
    name: locale === 'zh-CN' ? '默认集群' : 'Default Fleet',
    description: '',
    hostIds: [],
    view: 'charts',
    interval: DEFAULT_MONITOR_INTERVAL,
    range: 15,
    sort: 'manual',
  };
}

export interface MonitorWorkbenchProps {
  context: PluginContext;
  bridgeOverride?: MonitorHostBridge;
}

const panelField = {
  width: '100%',
  surface: 'background',
  border: 'all',
  radiusPx: 8,
  pl: 12,
  pr: 12,
} as const;

export function MonitorWorkbench({ context, bridgeOverride }: MonitorWorkbenchProps) {
  const [locale, setLocale] = useState(() => resolveMonitorLocale(context.environment?.locale));
  const [theme, setTheme] = useState(() => context.environment?.theme ?? 'dark');
  const t = useMemo(() => createTranslator(locale), [locale]);

  const bridge = useMemo(() => bridgeOverride ?? createMonitorHostBridge(context), [context, bridgeOverride]);
  const engineRef = useRef<MonitorEngine | null>(null);
  if (!engineRef.current) {
    engineRef.current = new MonitorEngine(bridge);
  }
  const engine = engineRef.current;

  const [panels, setPanels] = useState<MonitorPanel[]>(() => [createDefaultPanel(resolveMonitorLocale(context.environment?.locale))]);
  const [activePanelId, setActivePanelId] = useState<string>('default-fleet');
  const [hostCatalog, setHostCatalog] = useState<Record<string, MonitorHostRef>>({});
  const [pinnedHostIds, setPinnedHostIds] = useState<string[]>([]);
  const [hiddenColumns, setHiddenColumns] = useState<string[]>([]);
  const [visibleWidgets, setVisibleWidgets] = useState<OverviewWidgetKey[]>([...ALL_OVERVIEW_WIDGETS]);
  const [thresholds, setThresholds] = useState<AlertThresholds>(DEFAULT_ALERT_THRESHOLDS);
  const [mutes, setMutes] = useState<AlertMuteRule[]>([]);
  const [healthChecks, setHealthChecks] = useState<HostHealthCheck[]>([]);
  const [running, setRunning] = useState<boolean>(true);
  const [focusedHostId, setFocusedHostId] = useState<string | null>(null);
  const [showGlobalAlerts, setShowGlobalAlerts] = useState(false);
  const [hydrated, setHydrated] = useState(false);
  const [now, setNow] = useState<number>(() => Date.now());
  const [statusToast, setStatusToast] = useState<{ text: string; tone: 'ok' | 'warn' } | null>(null);

  const [panelModal, setPanelModal] = useState<{ mode: 'create' | 'edit'; id?: string; name: string; description: string } | null>(null);
  const [pendingDeletePanelId, setPendingDeletePanelId] = useState<string | null>(null);
  const [engineSnap, setEngineSnap] = useState<MonitorEngineSnapshot>(() => engine.getSnapshot());

  const flashToast = useCallback((text: string, tone: 'ok' | 'warn' = 'ok') => {
    setStatusToast({ text, tone });
    setTimeout(() => {
      setStatusToast((curr) => (curr?.text === text ? null : curr));
    }, 2_600);
  }, []);

  // 2-second UI clock ticker for live Stale detection, relative timestamps, and mute expiration
  useEffect(() => {
    const timer = setInterval(() => {
      const ts = Date.now();
      setNow(ts);
      setMutes((prev) => {
        const next = pruneExpiredMutes(prev, ts);
        return next.length === prev.length ? prev : next;
      });
    }, 2_000);
    return () => clearInterval(timer);
  }, []);

  // Subscribe to host environment changes (locale & theme)
  useEffect(() => {
    const sub = context.environment?.onDidChange?.((env) => {
      setLocale(resolveMonitorLocale(env.locale));
      setTheme(env.theme);
    });
    return () => sub?.dispose();
  }, [context.environment]);

  // Sync active unacknowledged, unmuted alerts to the Netcatty Vault sidebar badge (deduplicated)
  const lastBadgeKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const badge = computeAlertBadge(engineSnap.alerts, locale, mutes, now);
    const key = badge ? `${badge.count}|${badge.tone}|${badge.tooltip}` : 'none';
    if (lastBadgeKeyRef.current === key) return;
    lastBadgeKeyRef.current = key;
    void bridge.setViewBadge(badge);
  }, [bridge, engineSnap.alerts, locale, mutes, now]);

  useEffect(() => {
    return () => {
      lastBadgeKeyRef.current = null;
      void bridge.setViewBadge(null);
    };
  }, [bridge]);

  // Subscribe to MonitorEngine updates and clean up on unmount
  useEffect(() => {
    const unsub = engine.subscribe(() => {
      setEngineSnap(engine.getSnapshot());
    });
    return () => {
      unsub();
      engine.dispose();
    };
  }, [engine]);

  // Persist alerts feed (debounced by change comparison after hydration)
  const lastAlertsJsonRef = useRef<string>('');
  useEffect(() => {
    if (!hydrated) return;
    const serialized = JSON.stringify(engineSnap.alerts);
    if (serialized === lastAlertsJsonRef.current) return;
    lastAlertsJsonRef.current = serialized;
    void bridge.saveStorage(STORAGE_ALERTS, engineSnap.alerts as unknown as JsonValue);
  }, [hydrated, engineSnap.alerts, bridge]);

  // Hydrate persisted state and refresh durable Vault host bindings
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [
        rawPanels,
        rawActivePanelId,
        rawHosts,
        rawPinned,
        rawHidden,
        rawThresholds,
        rawWidgets,
        rawAlerts,
        rawMutes,
        rawChecks,
      ] = await Promise.all([
        bridge.loadStorage<JsonValue>(STORAGE_PANELS),
        bridge.loadStorage<JsonValue>(STORAGE_ACTIVE_PANEL),
        bridge.loadStorage<JsonValue>(STORAGE_HOSTS),
        bridge.loadStorage<JsonValue>(STORAGE_PINNED),
        bridge.loadStorage<JsonValue>(STORAGE_HIDDEN_COLS),
        bridge.loadStorage<JsonValue>(STORAGE_THRESHOLDS),
        bridge.loadStorage<JsonValue>(STORAGE_VISIBLE_WIDGETS),
        bridge.loadStorage<JsonValue>(STORAGE_ALERTS),
        bridge.loadStorage<JsonValue>(STORAGE_MUTES),
        bridge.loadStorage<JsonValue>(STORAGE_HEALTH_CHECKS),
      ]);
      if (cancelled) return;

      const loadedPanels = normalizeMonitorPanels(rawPanels);
      const effectivePanels = loadedPanels.length > 0 ? loadedPanels : [createDefaultPanel(locale)];
      setPanels(effectivePanels);
      const savedActiveId = typeof rawActivePanelId === 'string' ? rawActivePanelId : '';
      const matchedActive = effectivePanels.find((p) => p.id === savedActiveId)?.id ?? effectivePanels[0].id;
      setActivePanelId(matchedActive);

      const loadedCatalog: Record<string, MonitorHostRef> = {};
      if (rawHosts && typeof rawHosts === 'object' && !Array.isArray(rawHosts)) {
        for (const [id, raw] of Object.entries(rawHosts as Record<string, unknown>)) {
          if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
            const h = raw as Record<string, unknown>;
            loadedCatalog[id] = {
              hostId: id,
              hostBindingToken: typeof h.hostBindingToken === 'string' ? h.hostBindingToken : id,
              label: typeof h.label === 'string' ? h.label : id.slice(0, 12),
              hostname: typeof h.hostname === 'string' ? h.hostname : undefined,
              port: typeof h.port === 'number' ? h.port : undefined,
              username: typeof h.username === 'string' ? h.username : undefined,
              protocol: typeof h.protocol === 'string' ? h.protocol : 'ssh',
              group: typeof h.group === 'string' ? h.group : undefined,
              tags: Array.isArray(h.tags) ? h.tags.filter((x): x is string => typeof x === 'string') : [],
              notes: typeof h.notes === 'string' ? h.notes : undefined,
              os: typeof h.os === 'string' ? h.os : undefined,
            };
          }
        }
      }
      setHostCatalog(loadedCatalog);

      if (Array.isArray(rawPinned)) {
        setPinnedHostIds(rawPinned.filter((id): id is string => typeof id === 'string'));
      }
      if (Array.isArray(rawHidden)) {
        setHiddenColumns(rawHidden.filter((col): col is string => typeof col === 'string'));
      }
      setVisibleWidgets(normalizeVisibleWidgets(rawWidgets));
      const normThresholds = normalizeAlertThresholds(rawThresholds);
      setThresholds(normThresholds);
      const loadedAlerts = normalizeAlertEvents(rawAlerts);
      lastAlertsJsonRef.current = JSON.stringify(loadedAlerts);
      engine.hydrateAlerts(loadedAlerts);
      setMutes(normalizeAlertMutes(rawMutes, Date.now()));
      setHealthChecks(normalizeHealthChecks(rawChecks));

      const activeInitPanel = effectivePanels.find((p) => p.id === matchedActive) ?? effectivePanels[0];
      engine.setThresholds(resolveEffectiveThresholds(normThresholds, activeInitPanel.thresholdOverrides));
      setHydrated(true);

      // Refresh host labels/tags/groups for all persisted durable bindings without showing a modal
      const allTokens = [
        ...new Set(effectivePanels.flatMap((p) => p.hostIds).filter((id) => id.startsWith('hb_'))),
      ];
      if (allTokens.length > 0) {
        const resolved = await bridge.resolveHostBindings(allTokens);
        if (cancelled) return;
        if (resolved.length > 0) {
          setHostCatalog((prev) => {
            const next = { ...prev };
            for (const item of resolved) {
              if (item.status === 'available' && item.host) {
                next[item.hostBindingToken] = item.host;
              }
            }
            return next;
          });
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [bridge, engine]);

  const activePanel = useMemo(
    () => panels.find((p) => p.id === activePanelId) ?? panels[0],
    [panels, activePanelId],
  );

  const effectiveThresholds = useMemo(
    () => resolveEffectiveThresholds(thresholds, activePanel?.thresholdOverrides),
    [thresholds, activePanel?.thresholdOverrides],
  );

  // Sync effective thresholds (global + active panel override) into MonitorEngine
  useEffect(() => {
    if (!hydrated) return;
    engine.setThresholds(effectiveThresholds);
  }, [hydrated, engine, effectiveThresholds]);

  const selectPanel = useCallback(
    (panelId: string) => {
      setActivePanelId(panelId);
      setFocusedHostId(null);
      setShowGlobalAlerts(false);
      void bridge.saveStorage(STORAGE_ACTIVE_PANEL, panelId);
    },
    [bridge],
  );

  const activePanelHosts = useMemo<MonitorHostRef[]>(() => {
    if (!activePanel) return [];
    return activePanel.hostIds.map(
      (id) =>
        hostCatalog[id] ?? {
          hostId: id,
          hostBindingToken: id,
          label: id.slice(0, 12),
        },
    );
  }, [activePanel, hostCatalog]);

  // Reconcile active panel hosts with MonitorEngine
  useEffect(() => {
    if (!hydrated || !activePanel) return;
    engine.reconcileHosts(activePanelHosts, { running, interval: activePanel.interval });
  }, [hydrated, engine, activePanelHosts, running, activePanel?.interval]);

  const persistPanels = useCallback(
    (next: MonitorPanel[]) => {
      setPanels(next);
      void bridge.saveStorage(STORAGE_PANELS, next as unknown as JsonValue);
    },
    [bridge],
  );

  const persistCatalog = useCallback(
    (next: Record<string, MonitorHostRef>) => {
      setHostCatalog(next);
      void bridge.saveStorage(STORAGE_HOSTS, next as unknown as JsonValue);
    },
    [bridge],
  );

  const persistPinned = useCallback(
    (next: string[]) => {
      setPinnedHostIds(next);
      void bridge.saveStorage(STORAGE_PINNED, next as unknown as JsonValue);
    },
    [bridge],
  );

  const persistMutes = useCallback(
    (next: AlertMuteRule[]) => {
      setMutes(next);
      void bridge.saveStorage(STORAGE_MUTES, next as unknown as JsonValue);
    },
    [bridge],
  );

  const persistHealthChecks = useCallback(
    (next: HostHealthCheck[]) => {
      setHealthChecks(next);
      void bridge.saveStorage(STORAGE_HEALTH_CHECKS, next as unknown as JsonValue);
    },
    [bridge],
  );

  const cleanupOrphanedHosts = useCallback(
    (removedIds: readonly string[], remainingPanels: readonly MonitorPanel[]) => {
      const stillReferenced = new Set(remainingPanels.flatMap((p) => p.hostIds));
      const orphaned = removedIds.filter((id) => !stillReferenced.has(id));
      if (orphaned.length === 0) return;
      const orphanSet = new Set(orphaned);

      const nextCatalog = { ...hostCatalog };
      let catalogChanged = false;
      for (const id of orphaned) {
        if (id in nextCatalog) {
          delete nextCatalog[id];
          catalogChanged = true;
        }
        engine.removeHostAlerts(id);
        if (id.startsWith('hb_')) {
          void bridge.revokeHostBinding(id);
        }
      }
      if (catalogChanged) persistCatalog(nextCatalog);

      const nextPinned = pinnedHostIds.filter((id) => !orphanSet.has(id));
      if (nextPinned.length !== pinnedHostIds.length) persistPinned(nextPinned);

      const nextChecks = healthChecks.filter((c) => !orphanSet.has(c.hostId));
      if (nextChecks.length !== healthChecks.length) persistHealthChecks(nextChecks);

      const nextMutes = mutes.filter((m) => !m.hostId || !orphanSet.has(m.hostId));
      if (nextMutes.length !== mutes.length) persistMutes(nextMutes);
    },
    [bridge, engine, healthChecks, hostCatalog, mutes, persistCatalog, persistHealthChecks, persistMutes, persistPinned, pinnedHostIds],
  );

  const handleUpdatePanel = useCallback(
    (patch: Partial<MonitorPanel>) => {
      if (!activePanel) return;
      const next = panels.map((p) => (p.id === activePanel.id ? { ...p, ...patch } : p));
      persistPanels(next);
    },
    [activePanel, panels, persistPanels],
  );

  const handleAddHosts = useCallback(async () => {
    if (!activePanel) return;
    const selected = await bridge.selectHosts(t('selectHosts'));
    if (selected.length === 0) return;
    const nextCatalog = { ...hostCatalog };
    const nextIds = [...activePanel.hostIds];
    for (const h of selected) {
      nextCatalog[h.hostId] = h;
      if (!nextIds.includes(h.hostId)) nextIds.push(h.hostId);
    }
    persistCatalog(nextCatalog);
    persistPanels(panels.map((p) => (p.id === activePanel.id ? { ...p, hostIds: nextIds } : p)));
    setRunning(true);
  }, [activePanel, bridge, hostCatalog, panels, persistCatalog, persistPanels, t]);

  const handleRemoveHost = useCallback(
    (hostId: string) => {
      if (!activePanel) return;
      const nextPanels = panels.map((p) =>
        p.id === activePanel.id
          ? {
              ...p,
              hostIds: p.hostIds.filter((id) => id !== hostId),
              ...(p.compareHostIds ? { compareHostIds: p.compareHostIds.filter((id) => id !== hostId) } : {}),
            }
          : p,
      );
      persistPanels(nextPanels);
      if (focusedHostId === hostId) setFocusedHostId(null);
      cleanupOrphanedHosts([hostId], nextPanels);
    },
    [activePanel, cleanupOrphanedHosts, focusedHostId, panels, persistPanels],
  );

  const handleTogglePin = useCallback(
    (hostId: string) => {
      const next = pinnedHostIds.includes(hostId)
        ? pinnedHostIds.filter((id) => id !== hostId)
        : [...pinnedHostIds, hostId];
      persistPinned(next);
    },
    [persistPinned, pinnedHostIds],
  );

  const handleReorderHost = useCallback(
    (hostId: string, direction: 'up' | 'down') => {
      if (!activePanel) return;
      const idx = activePanel.hostIds.indexOf(hostId);
      if (idx < 0) return;
      const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (targetIdx < 0 || targetIdx >= activePanel.hostIds.length) return;
      const reordered = reorderMonitorHosts(activePanel.hostIds, hostId, activePanel.hostIds[targetIdx]);
      persistPanels(panels.map((p) => (p.id === activePanel.id ? { ...p, hostIds: reordered } : p)));
    },
    [activePanel, panels, persistPanels],
  );

  const handleToggleColumn = useCallback(
    (col: string) => {
      const next = hiddenColumns.includes(col)
        ? hiddenColumns.filter((c) => c !== col)
        : [...hiddenColumns, col];
      setHiddenColumns(next);
      void bridge.saveStorage(STORAGE_HIDDEN_COLS, next as unknown as JsonValue);
    },
    [bridge, hiddenColumns],
  );

  const handleToggleWidget = useCallback(
    (widget: OverviewWidgetKey) => {
      const exists = visibleWidgets.includes(widget);
      const next = exists
        ? visibleWidgets.length > 1
          ? visibleWidgets.filter((w) => w !== widget)
          : visibleWidgets
        : [...visibleWidgets, widget];
      setVisibleWidgets(next);
      void bridge.saveStorage(STORAGE_VISIBLE_WIDGETS, next as unknown as JsonValue);
    },
    [bridge, visibleWidgets],
  );

  const handleSaveThresholds = useCallback(
    (next: AlertThresholds) => {
      const normalized = normalizeAlertThresholds(next);
      setThresholds(normalized);
      void bridge.saveStorage(STORAGE_THRESHOLDS, normalized as unknown as JsonValue);
    },
    [bridge],
  );

  const handleSavePanelOverrides = useCallback(
    (next: AlertThresholds | null) => {
      if (!activePanel) return;
      const normalized = next ? normalizeAlertThresholds(next) : undefined;
      const updated = panels.map((p) => {
        if (p.id !== activePanel.id) return p;
        const copy: MonitorPanel = { ...p };
        if (normalized) copy.thresholdOverrides = normalized;
        else delete copy.thresholdOverrides;
        return copy;
      });
      persistPanels(updated);
    },
    [activePanel, panels, persistPanels],
  );

  const handleMuteAlert = useCallback(
    (options: { hostId?: string | null; metric?: AlertMetric | null; durationMinutes: 15 | 60 | 1440; label?: string }) => {
      const rule = createMuteRule(options, Date.now());
      const pruned = pruneExpiredMutes(mutes, Date.now());
      persistMutes([rule, ...pruned]);
    },
    [mutes, persistMutes],
  );

  const handleRemoveMute = useCallback(
    (muteId: string) => {
      persistMutes(mutes.filter((m) => m.id !== muteId));
    },
    [mutes, persistMutes],
  );

  const handleSaveHostChecks = useCallback(
    (hostId: string, nextForHost: HostHealthCheck[]) => {
      const others = healthChecks.filter((c) => c.hostId !== hostId);
      persistHealthChecks([...others, ...nextForHost]);
    },
    [healthChecks, persistHealthChecks],
  );

  const handleSavePanelModal = useCallback(() => {
    if (!panelModal || !panelModal.name.trim()) return;
    if (panelModal.mode === 'create') {
      const created: MonitorPanel = {
        id: `panel-${Date.now()}`,
        name: panelModal.name.trim().slice(0, 120),
        description: panelModal.description.trim().slice(0, 1000),
        hostIds: [],
        view: 'charts',
        interval: DEFAULT_MONITOR_INTERVAL,
        range: 15,
        sort: 'manual',
      };
      const next = normalizeMonitorPanels([...panels, created]);
      persistPanels(next);
      selectPanel(created.id);
    } else if (panelModal.id) {
      const next = normalizeMonitorPanels(
        panels.map((p) =>
          p.id === panelModal.id
            ? {
                ...p,
                name: panelModal.name.trim().slice(0, 120),
                description: panelModal.description.trim().slice(0, 1000),
              }
            : p,
        ),
      );
      persistPanels(next);
    }
    setPanelModal(null);
  }, [panelModal, panels, persistPanels, selectPanel]);

  const executeDeletePanel = useCallback(
    (panelId: string) => {
      if (panels.length <= 1) return;
      const target = panels.find((p) => p.id === panelId);
      const next = panels.filter((p) => p.id !== panelId);
      persistPanels(next);
      if (activePanelId === panelId) {
        selectPanel(next[0].id);
      }
      if (target) {
        cleanupOrphanedHosts(target.hostIds, next);
      }
      setPendingDeletePanelId(null);
    },
    [activePanelId, cleanupOrphanedHosts, panels, persistPanels, selectPanel],
  );

  const handleDeletePanel = useCallback(
    async (panelId: string) => {
      if (panels.length <= 1) return;
      const target = panels.find((p) => p.id === panelId);
      const confirmed = await bridge.confirmAction({
        title: t('confirmDeletePanelTitle'),
        message: `${t('confirmDeletePanelBody')} (${target?.name ?? panelId})`,
        confirmLabel: t('deletePanel'),
        destructive: true,
      });
      if (confirmed === true) {
        executeDeletePanel(panelId);
      } else if (confirmed === null) {
        setPendingDeletePanelId(panelId);
      }
    },
    [bridge, executeDeletePanel, panels, t],
  );

  const handleDuplicatePanel = useCallback(
    (panel: MonitorPanel) => {
      const dup: MonitorPanel = {
        ...panel,
        id: `panel-${Date.now()}`,
        name: `${panel.name} Copy`,
      };
      const next = normalizeMonitorPanels([...panels, dup]);
      persistPanels(next);
      selectPanel(dup.id);
    },
    [panels, persistPanels, selectPanel],
  );

  const handleExportSnapshot = useCallback(
    async (format: 'json' | 'md', hostId?: string) => {
      const nowIso = new Date().toISOString();
      const baseName = hostId
        ? `monitor-${(hostCatalog[hostId]?.label || 'host').replace(/[^a-zA-Z0-9_-]/g, '_')}`
        : `monitor-${(activePanel?.name || 'fleet').replace(/[^a-zA-Z0-9_-]/g, '_')}`;

      if (format === 'md') {
        const targetHosts = hostId
          ? activePanelHosts.filter((h) => h.hostId === hostId)
          : activePanelHosts;
        const md = formatMarkdownDiagnostics({
          title: hostId ? (hostCatalog[hostId]?.label || 'Host') : (activePanel?.name || 'Fleet'),
          generatedAt: nowIso,
          hosts: targetHosts.map((h) => {
            const st = engineSnap.hosts[h.hostId];
            const s = st?.stats;
            return {
              label: h.label,
              hostname: h.hostname,
              status: st?.status ?? 'idle',
              cpu: s?.cpu ?? null,
              memPercent: formatMemoryPercent(s?.memUsed, s?.memTotal),
              diskPercent: s?.diskPercent ?? null,
              load: formatLoadAverage(s?.loadAverage),
              latency: formatLatency(st?.mode === 'probe' ? st.probe?.rttMs : (s?.latencyMs ?? s?.responseLatencyMs)),
              os: s?.osName || h.os,
            };
          }),
          activeAlerts: engineSnap.alerts
            .filter((a) => !a.resolvedAt && (!hostId || a.hostId === hostId))
            .map((a) => ({ severity: a.severity, message: a.message })),
        });
        const ok = await bridge.saveMarkdownReport(`${baseName}.md`, md);
        flashToast(ok ? t('exportedOk') : t('exportFailed'), ok ? 'ok' : 'warn');
        return;
      }

      const payload = hostId
        ? {
            exportedAt: nowIso,
            host: hostCatalog[hostId],
            runtime: engineSnap.hosts[hostId],
          }
        : {
            exportedAt: nowIso,
            panel: activePanel,
            hosts: activePanelHosts.map((h) => ({ host: h, runtime: engineSnap.hosts[h.hostId] })),
            alerts: engineSnap.alerts,
          };
      const ok = await bridge.saveJsonSnapshot(`${baseName}.json`, payload);
      flashToast(ok ? t('exportedOk') : t('exportFailed'), ok ? 'ok' : 'warn');
    },
    [activePanel, activePanelHosts, bridge, engineSnap, flashToast, hostCatalog, t],
  );

  M.usePluginShortcuts((shortcut) => {
    if (shortcut === 'escape') {
      if (panelModal) setPanelModal(null);
      else if (pendingDeletePanelId) setPendingDeletePanelId(null);
      else if (focusedHostId) setFocusedHostId(null);
      else if (showGlobalAlerts) setShowGlobalAlerts(false);
    }
  });

  const activeUnackedAlerts = useMemo(
    () => engineSnap.alerts.filter((a) => !a.resolvedAt && !a.acknowledged && !isAlertMuted(a, mutes, now)),
    [engineSnap.alerts, mutes, now],
  );
  const activeAlertsCount = activeUnackedAlerts.length;
  const activeHasCritical = activeUnackedAlerts.some((a) => a.severity === 'critical');

  const pinnedSet = useMemo(() => new Set(pinnedHostIds), [pinnedHostIds]);
  const focusedHost = focusedHostId ? activePanelHosts.find((h) => h.hostId === focusedHostId) ?? hostCatalog[focusedHostId] ?? null : null;
  const brandIconSrc =
    theme.toLowerCase().includes('light') ? 'asset:assets/plugin-icon-light.png' : 'asset:assets/plugin-icon-dark.png';

  return (
    <M.Stack direction="col" layout={{ width: '100%', height: '100%', minHeight: 0, flex: 1 }}>
      <M.SplitPane direction="horizontal" initialSize={224} minSize={180} maxSize={340} collapsible layout={{ width: '100%', height: '100%', flex: 1 }}>
        {/* Left Navigation & Panels Rail */}
        <M.Stack direction="col" layout={{ width: '100%', height: '100%', minHeight: 0, flex: 1, surface: 'subtle' }}>
          <M.Stack direction="row" gap={8} align="center" justify="between" layout={{ height: 48, px: 12, border: 'bottom', flexShrink: 0 }}>
            <M.Stack direction="row" gap={8} align="center" layout={{ flex: 1, minWidth: 0 }}>
              <M.Image src={brandIconSrc} alt="Monitor" width={22} height={22} layout={{ radius: 'sm', flexShrink: 0 }} />
              <M.Text variant="body" size="md" weight="semibold" truncate>{t('appTitle')}</M.Text>
            </M.Stack>
            <M.Button anchorId="nm-panel-trigger" onClick={() => setPanelModal({ mode: 'create', name: '', description: '' })} title={t('newPanel')} size="xs" variant="ghost">
              +
            </M.Button>
          </M.Stack>

          <M.ScrollArea layout={{ flex: 1, minHeight: 0, width: '100%', px: 8, py: 8 }}>
            <M.Stack direction="col" gap={2} layout={{ width: '100%' }}>
              <M.Stack direction="row" gap={6} align="center" justify="between" layout={{ px: 8, py: 4 }}>
                <M.Text variant="caption" size="xs" tone="muted" weight="semibold">{t('panels')}</M.Text>
                <M.Text variant="mono" size="xs" tone="muted">{panels.length}</M.Text>
              </M.Stack>
              {panels.map((p) => {
                const isSelected = !showGlobalAlerts && p.id === activePanel?.id;
                return (
                  <M.Button key={p.id} onClick={() => selectPanel(p.id)} size="sm" variant="ghost" active={isSelected} layout={{ width: '100%' }}>
                    <M.Stack direction="row" gap={8} align="center" justify="between" layout={{ width: '100%', flex: 1, minWidth: 0 }}>
                      <M.Text variant="body" size="sm" weight={isSelected ? 'semibold' : 'normal'} truncate>{p.name}</M.Text>
                      <M.Badge size="xs" tone={isSelected ? 'primary' : 'muted'}>{p.hostIds.length}</M.Badge>
                    </M.Stack>
                  </M.Button>
                );
              })}

              <M.Stack direction="row" gap={6} align="center" justify="between" layout={{ px: 8, pt: 12, pb: 4 }}>
                <M.Text variant="caption" size="xs" tone="muted" weight="semibold">{t('tabAlerts')}</M.Text>
              </M.Stack>
              <M.Button
                onClick={() => {
                  setShowGlobalAlerts(true);
                  setFocusedHostId(null);
                }}
                size="sm"
                variant="ghost"
                active={showGlobalAlerts}
                layout={{ width: '100%' }}
              >
                <M.Stack direction="row" gap={8} align="center" justify="between" layout={{ width: '100%', flex: 1, minWidth: 0 }}>
                  <M.Text variant="body" size="sm" weight={showGlobalAlerts ? 'semibold' : 'normal'} truncate>{t('alertsTitle')}</M.Text>
                  {activeAlertsCount > 0 ? (
                    <M.Badge size="xs" tone={activeHasCritical ? 'danger' : 'warning'}>
                      {activeAlertsCount}
                    </M.Badge>
                  ) : (
                    <M.Badge size="xs" tone="muted">0</M.Badge>
                  )}
                </M.Stack>
              </M.Button>
            </M.Stack>
          </M.ScrollArea>

          {activePanel && (
            <M.Stack direction="col" gap={6} layout={{ px: 10, py: 10, border: 'top', flexShrink: 0 }}>
              <M.Button
                onClick={() =>
                  setPanelModal({
                    mode: 'edit',
                    id: activePanel.id,
                    name: activePanel.name,
                    description: activePanel.description,
                  })
                }
                size="sm"
                variant="secondary"
                layout={{ width: '100%' }}
              >
                {t('editPanel')}
              </M.Button>
              <M.Stack direction="row" gap={6} align="center" layout={{ width: '100%' }}>
                <M.Button onClick={() => handleDuplicatePanel(activePanel)} size="xs" variant="ghost" layout={{ flex: 1, width: '100%' }}>
                  {t('duplicatePanel')}
                </M.Button>
                <M.Button onClick={() => void handleDeletePanel(activePanel.id)} disabled={panels.length <= 1} size="xs" variant="destructive" layout={{ flex: 1, width: '100%' }}>
                  {t('deletePanel')}
                </M.Button>
              </M.Stack>
            </M.Stack>
          )}
        </M.Stack>

        {/* Right Main Canvas */}
        <M.Stack direction="col" layout={{ width: '100%', height: '100%', minHeight: 0, flex: 1, surface: 'background' }}>
          {!bridge.supportsHostExec && (
            <M.Stack direction="row" gap={10} align="center" justify="between" layout={{ px: 16, py: 7, surface: 'warning-soft', border: 'bottom', flexShrink: 0 }}>
              <M.Text variant="caption" tone="warning">{t('execUnavailable')}</M.Text>
            </M.Stack>
          )}

          {statusToast && (
            <M.Stack
              direction="row"
              gap={6}
              align="center"
              justify="between"
              layout={{
                px: 16,
                py: 6,
                surface: statusToast.tone === 'ok' ? 'success-soft' : 'warning-soft',
                border: 'bottom',
                flexShrink: 0,
              }}
            >
              <M.Text variant="caption" tone={statusToast.tone === 'ok' ? 'success' : 'warning'} weight="medium">
                {statusToast.text}
              </M.Text>
            </M.Stack>
          )}

          {showGlobalAlerts ? (
            <>
              <M.Stack direction="row" gap={10} align="center" wrap justify="between" layout={{ minHeight: 48, px: 16, py: 8, border: 'bottom', flexShrink: 0 }}>
                <M.Stack direction="row" gap={10} align="baseline" wrap layout={{ flex: 1, minWidth: 0 }}>
                  <M.Text variant="h2" weight="semibold">{t('tabAlerts')}</M.Text>
                  <M.Text variant="caption" tone="muted">{t('appSubtitle')}</M.Text>
                </M.Stack>
              </M.Stack>
              <Suspense fallback={<M.ScrollArea layout={{ flex: 1, minHeight: 0, width: '100%', p: 16 }}><M.Text variant="caption" tone="muted">{t('loadingData')}</M.Text></M.ScrollArea>}>
                <AlertsTab
                  alerts={engineSnap.alerts}
                  mutes={mutes}
                  thresholds={effectiveThresholds}
                  panelName={activePanel?.name}
                  hasPanelOverrides={Boolean(activePanel?.thresholdOverrides)}
                  now={now}
                  locale={locale}
                  t={t}
                  onSaveThresholds={handleSaveThresholds}
                  onSavePanelOverrides={handleSavePanelOverrides}
                  onAckAlert={(id) => engine.acknowledgeAlert(id)}
                  onAckAll={(hostId) => engine.acknowledgeAllAlerts(hostId)}
                  onClearResolved={(hostId) => engine.clearResolvedAlerts(hostId)}
                  onMuteAlert={handleMuteAlert}
                  onRemoveMute={handleRemoveMute}
                />
              </Suspense>
            </>
          ) : focusedHost && activePanel ? (
            <Suspense fallback={<M.ScrollArea layout={{ flex: 1, minHeight: 0, width: '100%', p: 16 }}><M.Text variant="caption" tone="muted">{t('loadingData')}</M.Text></M.ScrollArea>}>
              <HostWorkbench
                host={focusedHost}
                state={engineSnap.hosts[focusedHost.hostId]}
                interval={activePanel.interval}
                range={activePanel.range}
                alerts={engineSnap.alerts}
                mutes={mutes}
                healthChecks={healthChecks}
                thresholds={effectiveThresholds}
                panelName={activePanel.name}
                hasPanelOverrides={Boolean(activePanel.thresholdOverrides)}
                visibleWidgets={visibleWidgets}
                engine={engine}
                bridge={bridge}
                now={now}
                locale={locale}
                t={t}
                onBack={() => setFocusedHostId(null)}
                onChangeRange={(r) => handleUpdatePanel({ range: r })}
                onToggleWidget={handleToggleWidget}
                onRetry={() => engine.retryHost(focusedHost.hostId)}
                onOpenSession={(mode) => void bridge.openHostSession(focusedHost, mode)}
                onExportSnapshot={(fmt) => void handleExportSnapshot(fmt, focusedHost.hostId)}
                onSaveThresholds={handleSaveThresholds}
                onSavePanelOverrides={handleSavePanelOverrides}
                onSaveHostChecks={handleSaveHostChecks}
                onAckAlert={(id) => engine.acknowledgeAlert(id)}
                onAckAll={(hostId) => engine.acknowledgeAllAlerts(hostId)}
                onClearResolved={(hostId) => engine.clearResolvedAlerts(hostId)}
                onMuteAlert={handleMuteAlert}
                onRemoveMute={handleRemoveMute}
              />
            </Suspense>
          ) : activePanel ? (
            <>
              <M.Stack direction="row" gap={10} align="center" wrap justify="between" layout={{ minHeight: 48, px: 16, py: 8, border: 'bottom', flexShrink: 0 }}>
                <M.Stack direction="row" gap={10} align="baseline" wrap layout={{ flex: 1, minWidth: 0 }}>
                  <M.Text variant="h2" weight="semibold">{activePanel.name}</M.Text>
                  {activePanel.description && <M.Text variant="caption" tone="muted">{activePanel.description}</M.Text>}
                </M.Stack>
              </M.Stack>
              <FleetOverview
                panel={activePanel}
                hosts={activePanelHosts}
                runtimeHosts={engineSnap.hosts}
                pinnedHostIds={pinnedSet}
                hiddenColumns={hiddenColumns}
                thresholds={effectiveThresholds}
                running={running}
                now={now}
                theme={theme}
                locale={locale}
                t={t}
                onUpdatePanel={handleUpdatePanel}
                onToggleRunning={() => setRunning((r) => !r)}
                onRefreshNow={() => engine.refreshAllNow()}
                onAddHosts={() => void handleAddHosts()}
                onRemoveHost={handleRemoveHost}
                onTogglePin={handleTogglePin}
                onReorderHost={handleReorderHost}
                onToggleColumn={handleToggleColumn}
                onInspectHost={(id) => setFocusedHostId(id)}
                onRetryHost={(id) => engine.retryHost(id)}
                onOpenSession={(host, mode) => void bridge.openHostSession(host, mode)}
                onExportSnapshot={(fmt) => void handleExportSnapshot(fmt)}
              />
            </>
          ) : null}
        </M.Stack>
      </M.SplitPane>

      {/* Panel Create / Edit Modal */}
      {panelModal && (
        <M.Popover open anchor="nm-panel-trigger" width={384} onClose={() => setPanelModal(null)}>
          <M.Stack direction="col" gap={16} layout={{ p: 20 }}>
            <M.Text variant="h3" fontSize={16} lineHeight={22} weight="semibold">
              {panelModal.mode === 'create' ? t('newPanel') : t('editPanel')}
            </M.Text>
            <M.Stack direction="col" gap={6}>
              <M.Text size="sm" weight="medium">{t('panelName')}</M.Text>
              <M.Input
                size="md"
                type="text"
                value={panelModal.name}
                placeholder={t('panelNamePlaceholder')}
                fontSize={13}
                layout={{ ...panelField, height: 36, ariaLabel: t('panelName'), tabIndex: 0, autoFocus: true }}
                onChange={(name) => setPanelModal((m) => (m ? { ...m, name } : null))}
              />
            </M.Stack>
            <M.Stack direction="col" gap={6}>
              <M.Stack direction="row" align="center" gap={6}>
                <M.Text size="sm" weight="medium">{t('panelDescription')}</M.Text>
                <M.Text variant="caption" tone="muted">{t('optional')}</M.Text>
              </M.Stack>
              <M.Textarea
                rows={3}
                value={panelModal.description}
                placeholder={t('panelDescriptionPlaceholder')}
                fontSize={13}
                lineHeight={20}
                layout={{ ...panelField, height: 80, pt: 8, pb: 8, ariaLabel: t('panelDescription'), tabIndex: 0 }}
                onChange={(description) => setPanelModal((m) => (m ? { ...m, description } : null))}
              />
            </M.Stack>
            <M.Stack direction="row" gap={8} align="center" justify="end" layout={{ pt: 2 }}>
              <M.Button onClick={() => setPanelModal(null)} size="md" variant="outline" layout={{ minWidth: 72 }}>
                {t('cancel')}
              </M.Button>
              <M.Button onClick={handleSavePanelModal} disabled={!panelModal.name.trim()} size="md" variant="primary" layout={{ minWidth: 72 }}>
                {t('save')}
              </M.Button>
            </M.Stack>
          </M.Stack>
        </M.Popover>
      )}

      {/* Fallback Panel Delete Confirm Modal (when host ui.confirm is unavailable) */}
      {pendingDeletePanelId && (
        <M.Popover open anchor="nm-panel-trigger" width={340} onClose={() => setPendingDeletePanelId(null)}>
          <M.Stack direction="col" gap={10} layout={{ p: 4 }}>
            <M.Text variant="h3" weight="semibold">{t('confirmDeletePanelTitle')}</M.Text>
            <M.Text variant="caption" tone="muted">{t('confirmDeletePanelBody')}</M.Text>
            <M.Stack direction="row" gap={8} align="center" justify="end" layout={{ pt: 2 }}>
              <M.Button onClick={() => setPendingDeletePanelId(null)} size="sm" variant="secondary">
                {t('cancel')}
              </M.Button>
              <M.Button onClick={() => executeDeletePanel(pendingDeletePanelId)} size="sm" variant="destructive">
                {t('deletePanel')}
              </M.Button>
            </M.Stack>
          </M.Stack>
        </M.Popover>
      )}
    </M.Stack>
  );
}
