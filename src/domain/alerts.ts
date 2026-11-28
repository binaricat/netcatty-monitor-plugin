import { formatMemoryPercent } from './formatting';
import type {
  AlertEvent,
  AlertMetric,
  AlertMuteRule,
  AlertSeverity,
  AlertThresholds,
  ContainerRow,
  HealthSummary,
  HostRuntimeState,
  SystemdServiceRow,
} from './types';

export const DEFAULT_ALERT_THRESHOLDS: AlertThresholds = {
  cpuWarning: 80,
  cpuCritical: 95,
  iowaitWarning: 20,
  iowaitCritical: 40,
  memoryWarning: 85,
  memoryCritical: 95,
  swapWarning: 60,
  swapCritical: 85,
  diskWarning: 80,
  diskCritical: 92,
  inodeWarning: 80,
  inodeCritical: 95,
  loadPerCoreWarning: 1.5,
  loadPerCoreCritical: 3.0,
  netDropsWarning: 10,
  netDropsCritical: 100,
  latencyWarningMs: 180,
  latencyCriticalMs: 400,
  consecutivePolls: 2,
  alertOnOffline: true,
};

export function normalizeAlertThresholds(raw: unknown): AlertThresholds {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_ALERT_THRESHOLDS };
  const r = raw as Record<string, unknown>;
  const num = (key: keyof AlertThresholds, min: number, max: number) => {
    const val = Number(r[key]);
    const fallback = DEFAULT_ALERT_THRESHOLDS[key] as number;
    return Number.isFinite(val) ? Math.max(min, Math.min(max, val)) : fallback;
  };
  const pair = (
    warnKey: keyof AlertThresholds,
    critKey: keyof AlertThresholds,
    wMin: number,
    wMax: number,
    cMin: number,
    cMax: number,
  ): [number, number] => {
    const w = num(warnKey, wMin, wMax);
    const c = Math.max(w, num(critKey, cMin, cMax));
    return [w, Math.min(cMax, c)];
  };

  const [cpuWarning, cpuCritical] = pair('cpuWarning', 'cpuCritical', 10, 100, 10, 100);
  const [iowaitWarning, iowaitCritical] = pair('iowaitWarning', 'iowaitCritical', 5, 100, 10, 100);
  const [memoryWarning, memoryCritical] = pair('memoryWarning', 'memoryCritical', 10, 100, 10, 100);
  const [swapWarning, swapCritical] = pair('swapWarning', 'swapCritical', 10, 100, 10, 100);
  const [diskWarning, diskCritical] = pair('diskWarning', 'diskCritical', 10, 100, 10, 100);
  const [inodeWarning, inodeCritical] = pair('inodeWarning', 'inodeCritical', 10, 100, 10, 100);
  const [loadPerCoreWarning, loadPerCoreCritical] = pair('loadPerCoreWarning', 'loadPerCoreCritical', 0.2, 20, 0.5, 40);
  const [netDropsWarning, netDropsCritical] = pair('netDropsWarning', 'netDropsCritical', 1, 100_000, 5, 1_000_000);
  const [latencyWarningMs, latencyCriticalMs] = pair('latencyWarningMs', 'latencyCriticalMs', 20, 5000, 50, 10000);

  return {
    cpuWarning,
    cpuCritical,
    iowaitWarning,
    iowaitCritical,
    memoryWarning,
    memoryCritical,
    swapWarning,
    swapCritical,
    diskWarning,
    diskCritical,
    inodeWarning,
    inodeCritical,
    loadPerCoreWarning,
    loadPerCoreCritical,
    netDropsWarning,
    netDropsCritical,
    latencyWarningMs,
    latencyCriticalMs,
    consecutivePolls: Math.round(num('consecutivePolls', 1, 10)),
    alertOnOffline: typeof r.alertOnOffline === 'boolean' ? r.alertOnOffline : DEFAULT_ALERT_THRESHOLDS.alertOnOffline,
  };
}

export function resolveEffectiveThresholds(
  globalThresholds: AlertThresholds,
  panelOverrides?: Partial<AlertThresholds>,
): AlertThresholds {
  if (!panelOverrides || Object.keys(panelOverrides).length === 0) {
    return globalThresholds;
  }
  return normalizeAlertThresholds({ ...globalThresholds, ...panelOverrides });
}

export interface EvaluatedViolation {
  metric: AlertMetric;
  severity: AlertSeverity;
  value: number | null;
  threshold: number | null;
  label: string;
}

export function evaluateHostHealth(
  state: HostRuntimeState | undefined,
  thresholds: AlertThresholds = DEFAULT_ALERT_THRESHOLDS,
): { health: HealthSummary; violations: EvaluatedViolation[] } {
  if (!state || state.status === 'idle' || state.status === 'queued' || state.status === 'connecting') {
    return {
      health: { score: 100, level: 'pending', badges: [] },
      violations: [],
    };
  }
  if (state.status === 'offline' || state.status === 'error' || state.status === 'disconnected' || state.status === 'login') {
    const violations: EvaluatedViolation[] = thresholds.alertOnOffline
      ? [{ metric: 'offline', severity: 'critical', value: null, threshold: null, label: state.status.toUpperCase() }]
      : [];
    return {
      health: {
        score: 0,
        level: 'offline',
        badges: violations.map((v) => ({ metric: v.metric, severity: v.severity, label: v.label })),
      },
      violations,
    };
  }
  if (state.mode === 'probe' && state.probe) {
    const violations: EvaluatedViolation[] = [];
    let penalty = 0;
    const rtt = state.probe.rttMs;
    if (rtt != null && Number.isFinite(rtt)) {
      if (rtt >= thresholds.latencyCriticalMs) {
        violations.push({ metric: 'latencyMs', severity: 'critical', value: rtt, threshold: thresholds.latencyCriticalMs, label: `${Math.round(rtt)}ms` });
        penalty += 30;
      } else if (rtt >= thresholds.latencyWarningMs) {
        violations.push({ metric: 'latencyMs', severity: 'warning', value: rtt, threshold: thresholds.latencyWarningMs, label: `${Math.round(rtt)}ms` });
        penalty += 14;
      }
    }
    const score = Math.max(0, Math.min(100, 100 - penalty));
    const level: HealthSummary['level'] = violations.some((v) => v.severity === 'critical')
      ? 'critical'
      : violations.some((v) => v.severity === 'warning')
        ? 'warning'
        : 'healthy';
    return {
      health: {
        score,
        level,
        badges: violations.map((v) => ({ metric: v.metric, severity: v.severity, label: v.label })),
      },
      violations,
    };
  }
  if (!state.stats) {
    return {
      health: { score: 100, level: 'pending', badges: [] },
      violations: [],
    };
  }

  const stats = state.stats;
  const violations: EvaluatedViolation[] = [];
  let penalty = 0;

  const checkUpper = (
    metric: AlertMetric,
    value: number | null | undefined,
    warn: number,
    crit: number,
    format: (v: number) => string,
  ) => {
    if (value == null || !Number.isFinite(value)) return;
    if (value >= crit) {
      violations.push({ metric, severity: 'critical', value, threshold: crit, label: format(value) });
      penalty += 30;
    } else if (value >= warn) {
      violations.push({ metric, severity: 'warning', value, threshold: warn, label: format(value) });
      penalty += 14;
    }
  };

  checkUpper('cpu', stats.cpu, thresholds.cpuWarning, thresholds.cpuCritical, (v) => `CPU ${Math.round(v)}%`);
  checkUpper('cpuIowait', stats.cpuIowait, thresholds.iowaitWarning, thresholds.iowaitCritical, (v) => `IOWAIT ${v.toFixed(1)}%`);

  const memPct = formatMemoryPercent(stats.memUsed, stats.memTotal);
  checkUpper('memory', memPct, thresholds.memoryWarning, thresholds.memoryCritical, (v) => `MEM ${Math.round(v)}%`);

  const swapPct = formatMemoryPercent(stats.swapUsed, stats.swapTotal);
  checkUpper('swap', swapPct, thresholds.swapWarning, thresholds.swapCritical, (v) => `SWAP ${Math.round(v)}%`);

  const maxDiskPct = stats.disks.reduce<number | null>(
    (acc, d) => (typeof d.percent === 'number' && Number.isFinite(d.percent) ? (acc == null ? d.percent : Math.max(acc, d.percent)) : acc),
    stats.diskPercent,
  );
  checkUpper('disk', maxDiskPct, thresholds.diskWarning, thresholds.diskCritical, (v) => `DISK ${Math.round(v)}%`);

  const maxInodePct = stats.disks.reduce<number | null>(
    (acc, d) =>
      typeof d.inodePercent === 'number' && Number.isFinite(d.inodePercent)
        ? acc == null
          ? d.inodePercent
          : Math.max(acc, d.inodePercent)
        : acc,
    null,
  );
  checkUpper('inode', maxInodePct, thresholds.inodeWarning, thresholds.inodeCritical, (v) => `INODE ${Math.round(v)}%`);

  if (stats.loadAverage.length > 0 && stats.cpuCores && stats.cpuCores > 0) {
    const loadPerCore = stats.loadAverage[0] / stats.cpuCores;
    checkUpper(
      'loadPerCore',
      loadPerCore,
      thresholds.loadPerCoreWarning,
      thresholds.loadPerCoreCritical,
      (v) => `LOAD ${v.toFixed(2)}x`,
    );
  }

  const netDropsRate =
    typeof stats.netDropsPerSec === 'number' && Number.isFinite(stats.netDropsPerSec)
      ? stats.netDropsPerSec
      : stats.netDropsDelta;
  if (stats.networkReady && typeof netDropsRate === 'number' && netDropsRate > 0) {
    checkUpper(
      'netDrops',
      netDropsRate,
      thresholds.netDropsWarning,
      thresholds.netDropsCritical,
      (v) => `DROPS ${v >= 10 ? Math.round(v) : v.toFixed(1)}/s`,
    );
  }

  const latency = stats.latencyMs ?? stats.responseLatencyMs;
  checkUpper(
    'latencyMs',
    latency,
    thresholds.latencyWarningMs,
    thresholds.latencyCriticalMs,
    (v) => `${Math.round(v)}ms`,
  );

  const score = Math.max(0, Math.min(100, 100 - penalty));
  const hasCritical = violations.some((v) => v.severity === 'critical');
  const hasWarning = violations.some((v) => v.severity === 'warning');
  const level: HealthSummary['level'] = hasCritical ? 'critical' : hasWarning ? 'warning' : 'healthy';

  return {
    health: {
      score,
      level,
      badges: violations.map((v) => ({ metric: v.metric, severity: v.severity, label: v.label })),
    },
    violations,
  };
}

export function evaluateServiceAndContainerViolations(
  services: readonly SystemdServiceRow[],
  containers: readonly ContainerRow[],
): EvaluatedViolation[] {
  const violations: EvaluatedViolation[] = [];
  const failedServices = services.filter((s) => s.activeState.toLowerCase() === 'failed');
  if (failedServices.length > 0) {
    const preview = failedServices.slice(0, 2).map((s) => s.unit).join(', ');
    violations.push({
      metric: 'failedServices',
      severity: failedServices.length >= 3 ? 'critical' : 'warning',
      value: failedServices.length,
      threshold: 1,
      label: `FAILED SVC (${failedServices.length}: ${preview})`,
    });
  }
  const downContainers = containers.filter((c) => {
    const st = c.state.toLowerCase();
    return st === 'dead' || st === 'restarting' || (st === 'exited' && !/\(0\)/.test(c.status));
  });
  if (downContainers.length > 0) {
    const preview = downContainers.slice(0, 2).map((c) => c.name).join(', ');
    violations.push({
      metric: 'containerDown',
      severity: 'warning',
      value: downContainers.length,
      threshold: 1,
      label: `CONTAINER DOWN (${downContainers.length}: ${preview})`,
    });
  }
  return violations;
}

/**
 * Hysteresis filter: prevents alert flapping by requiring `consecutivePolls` consecutive
 * breaches for a (hostId, metric) pair before emitting an alert into the incident feed.
 */
export function applyAlertHysteresis(
  streaks: Map<string, number>,
  hostId: string,
  violations: readonly EvaluatedViolation[],
  consecutivePolls: number,
  options: { immediateMetrics?: ReadonlySet<AlertMetric> } = {},
): EvaluatedViolation[] {
  const required = Math.max(1, Math.round(consecutivePolls || 1));
  const activeMetrics = new Set(violations.map((v) => v.metric));
  const prefix = `${hostId}:`;
  for (const key of [...streaks.keys()]) {
    if (key.startsWith(prefix)) {
      const metric = key.slice(prefix.length) as AlertMetric;
      if (!activeMetrics.has(metric)) streaks.delete(key);
    }
  }
  const confirmed: EvaluatedViolation[] = [];
  for (const v of violations) {
    const key = `${prefix}${v.metric}`;
    const count = (streaks.get(key) ?? 0) + 1;
    streaks.set(key, count);
    if (count >= required || options.immediateMetrics?.has(v.metric)) {
      confirmed.push(v);
    }
  }
  return confirmed;
}

export function mergeAlertFeed(
  existing: readonly AlertEvent[],
  hostId: string,
  hostLabel: string,
  violations: readonly EvaluatedViolation[],
  now = Date.now(),
  maxEvents = 200,
  options: { scopedMetrics?: ReadonlySet<AlertMetric> } = {},
): AlertEvent[] {
  const next = existing.map((ev) => ({ ...ev }));
  const activeMetrics = new Set(violations.map((v) => v.metric));

  for (const ev of next) {
    if (
      ev.hostId === hostId &&
      !ev.resolvedAt &&
      !activeMetrics.has(ev.metric) &&
      (!options.scopedMetrics || options.scopedMetrics.has(ev.metric))
    ) {
      ev.resolvedAt = now;
    }
  }

  for (const v of violations) {
    const open = next.find((ev) => ev.hostId === hostId && ev.metric === v.metric && !ev.resolvedAt);
    if (open) {
      if (open.severity !== v.severity) {
        open.severity = v.severity;
        open.acknowledged = false;
      }
      open.value = v.value;
      open.threshold = v.threshold;
      open.message = `${hostLabel}: ${v.label}`;
      open.at = now;
    } else {
      next.unshift({
        id: `${hostId}:${v.metric}:${now}`,
        hostId,
        hostLabel,
        metric: v.metric,
        severity: v.severity,
        value: v.value,
        threshold: v.threshold,
        message: `${hostLabel}: ${v.label}`,
        startedAt: now,
        at: now,
        acknowledged: false,
        resolvedAt: null,
      });
    }
  }

  return next.slice(0, maxEvents);
}

export function normalizeAlertEvents(raw: unknown): AlertEvent[] {
  if (!Array.isArray(raw)) return [];
  const validMetrics = new Set<string>([
    'cpu', 'cpuIowait', 'memory', 'swap', 'disk', 'inode',
    'loadPerCore', 'netDrops', 'latencyMs', 'offline', 'failedServices', 'containerDown',
  ]);
  const out: AlertEvent[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (
      typeof r.id !== 'string' ||
      typeof r.hostId !== 'string' ||
      typeof r.hostLabel !== 'string' ||
      typeof r.metric !== 'string' ||
      !validMetrics.has(r.metric) ||
      typeof r.message !== 'string' ||
      typeof r.at !== 'number'
    ) {
      continue;
    }
    const sev = r.severity === 'critical' || r.severity === 'warning' || r.severity === 'info' ? r.severity : 'warning';
    out.push({
      id: r.id,
      hostId: r.hostId,
      hostLabel: r.hostLabel,
      metric: r.metric as AlertMetric,
      severity: sev,
      value: typeof r.value === 'number' && Number.isFinite(r.value) ? r.value : null,
      threshold: typeof r.threshold === 'number' && Number.isFinite(r.threshold) ? r.threshold : null,
      message: r.message,
      startedAt: typeof r.startedAt === 'number' ? r.startedAt : r.at,
      at: r.at,
      acknowledged: Boolean(r.acknowledged),
      resolvedAt: typeof r.resolvedAt === 'number' ? r.resolvedAt : null,
    });
  }
  return out.slice(0, 200);
}

export function normalizeAlertMutes(raw: unknown, now = Date.now()): AlertMuteRule[] {
  if (!Array.isArray(raw)) return [];
  const out: AlertMuteRule[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (typeof r.id !== 'string' || typeof r.expiresAt !== 'number' || r.expiresAt <= now) continue;
    out.push({
      id: r.id,
      hostId: typeof r.hostId === 'string' && r.hostId ? r.hostId : null,
      metric: typeof r.metric === 'string' && r.metric ? (r.metric as AlertMetric) : null,
      expiresAt: r.expiresAt,
      ...(typeof r.label === 'string' ? { label: r.label } : {}),
    });
  }
  return out.slice(0, 100);
}

export function pruneExpiredMutes(mutes: readonly AlertMuteRule[], now = Date.now()): AlertMuteRule[] {
  return mutes.filter((m) => m.expiresAt > now);
}

export function isAlertMuted(
  alert: Pick<AlertEvent, 'hostId' | 'metric'>,
  mutes: readonly AlertMuteRule[],
  now = Date.now(),
): boolean {
  return mutes.some((m) => {
    if (m.expiresAt <= now) return false;
    const hostMatch = !m.hostId || m.hostId === alert.hostId;
    const metricMatch = !m.metric || m.metric === alert.metric;
    return hostMatch && metricMatch;
  });
}

export function createMuteRule(
  options: { hostId?: string | null; metric?: AlertMetric | null; durationMinutes: 15 | 60 | 1440; label?: string },
  now = Date.now(),
): AlertMuteRule {
  const hostPart = options.hostId ?? 'all';
  const metricPart = options.metric ?? 'all';
  return {
    id: `mute:${hostPart}:${metricPart}:${now}`,
    hostId: options.hostId ?? null,
    metric: options.metric ?? null,
    expiresAt: now + options.durationMinutes * 60_000,
    ...(options.label ? { label: options.label } : {}),
  };
}

export interface AlertSidebarBadge {
  count: number;
  tone: 'warning' | 'danger';
  tooltip: string;
}

export function computeAlertBadge(
  alerts: readonly AlertEvent[],
  locale: 'en' | 'zh-CN' = 'en',
  mutes: readonly AlertMuteRule[] = [],
  now = Date.now(),
): AlertSidebarBadge | null {
  const active = alerts.filter((a) => !a.resolvedAt && !a.acknowledged && !isAlertMuted(a, mutes, now));
  if (active.length === 0) return null;

  const count = Math.min(999, active.length);
  const criticalCount = active.filter((a) => a.severity === 'critical').length;
  const tone: 'warning' | 'danger' = criticalCount > 0 ? 'danger' : 'warning';
  const topMsg = (active[0]?.message ?? '').replace(/[\r\n\t\x00-\x1f\x7f]/g, ' ').trim();

  const summary =
    locale === 'zh-CN'
      ? criticalCount > 0
        ? `${count} 条告警（${criticalCount} 条严重）${topMsg ? `：${topMsg}` : ''}`
        : `${count} 条告警${topMsg ? `：${topMsg}` : ''}`
      : criticalCount > 0
        ? `${count} active alert${count === 1 ? '' : 's'} (${criticalCount} critical)${topMsg ? `: ${topMsg}` : ''}`
        : `${count} active alert${count === 1 ? '' : 's'}${topMsg ? `: ${topMsg}` : ''}`;

  return {
    count,
    tone,
    tooltip: summary.slice(0, 160),
  };
}
