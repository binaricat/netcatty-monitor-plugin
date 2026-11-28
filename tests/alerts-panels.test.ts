import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyAlertHysteresis,
  computeAlertBadge,
  createMuteRule,
  DEFAULT_ALERT_THRESHOLDS,
  evaluateHostHealth,
  evaluateServiceAndContainerViolations,
  isAlertMuted,
  mergeAlertFeed,
  normalizeAlertThresholds,
  pruneExpiredMutes,
  resolveEffectiveThresholds,
} from '../src/domain/alerts.js';
import {
  normalizeMonitorPanels,
  normalizeVisibleWidgets,
  rebaseMonitorPanel,
  reorderMonitorHosts,
} from '../src/domain/panels.js';
import type { HostRuntimeState } from '../src/domain/types.js';

function makeLiveState(overrides: Partial<NonNullable<HostRuntimeState['stats']>> = {}): HostRuntimeState {
  return {
    hostId: 'hb_1',
    status: 'live',
    updatedAt: 1000,
    points: [],
    stats: {
      osFamily: 'linux',
      cpu: 25,
      cpuCores: 4,
      cpuPerCore: [25, 25, 25, 25],
      gpu: null,
      gpuName: null,
      gpuMemUsed: null,
      gpuMemTotal: null,
      gpus: [],
      thermals: [],
      memTotal: 16384,
      memUsed: 4096,
      memFree: 8192,
      memBuffers: 1024,
      memCached: 3072,
      swapTotal: 2048,
      swapUsed: 0,
      diskPercent: 42,
      diskUsed: 42,
      diskTotal: 100,
      disks: [{ mountPoint: '/', percent: 42, used: 42, total: 100 }],
      diskReadSpeed: null,
      diskWriteSpeed: null,
      networkReady: true,
      netRxSpeed: 1000,
      netTxSpeed: 500,
      latencyMs: 25,
      responseLatencyMs: 30,
      netInterfaces: [],
      hostname: 'web-01',
      osName: 'Ubuntu 24.04',
      kernelRelease: '6.8.0',
      uptimeSeconds: 7200,
      loadAverage: [0.5, 0.4, 0.3],
      ...overrides,
    },
  };
}

test('normalizeAlertThresholds enforces critical >= warning and supports panel overrides', () => {
  const norm = normalizeAlertThresholds({
    cpuWarning: 90,
    cpuCritical: 70,
    swapWarning: 80,
    swapCritical: 50,
    latencyWarningMs: 500,
    latencyCriticalMs: 200,
  });
  assert.equal(norm.cpuWarning, 90);
  assert.equal(norm.cpuCritical, 90);
  assert.equal(norm.swapWarning, 80);
  assert.equal(norm.swapCritical, 80);
  assert.equal(norm.latencyWarningMs, 500);
  assert.equal(norm.latencyCriticalMs, 500);

  const effective = resolveEffectiveThresholds(DEFAULT_ALERT_THRESHOLDS, { cpuWarning: 65, cpuCritical: 85 });
  assert.equal(effective.cpuWarning, 65);
  assert.equal(effective.cpuCritical, 85);
  assert.equal(effective.memoryWarning, DEFAULT_ALERT_THRESHOLDS.memoryWarning);
});

test('evaluateHostHealth computes health score and violations across metrics including netDropsPerSec', () => {
  const healthy = evaluateHostHealth(makeLiveState(), DEFAULT_ALERT_THRESHOLDS);
  assert.equal(healthy.health.level, 'healthy');
  assert.equal(healthy.health.score, 100);
  assert.equal(healthy.violations.length, 0);

  const degraded = evaluateHostHealth(
    makeLiveState({ cpu: 97, memUsed: 14500, latencyMs: 250, netDropsPerSec: 15, netDropsDelta: 2 }),
    DEFAULT_ALERT_THRESHOLDS,
  );
  assert.equal(degraded.health.level, 'critical');
  assert.ok(degraded.health.score < 60);
  assert.equal(degraded.violations.some((v) => v.metric === 'cpu' && v.severity === 'critical'), true);
  assert.equal(degraded.violations.some((v) => v.metric === 'memory' && v.severity === 'warning'), true);
  assert.equal(degraded.violations.some((v) => v.metric === 'latencyMs' && v.severity === 'warning'), true);
  assert.equal(degraded.violations.some((v) => v.metric === 'netDrops' && v.severity === 'warning'), true);
});

test('evaluateServiceAndContainerViolations detects failed systemd units and down containers', () => {
  const violations = evaluateServiceAndContainerViolations(
    [
      { unit: 'nginx.service', loadState: 'loaded', activeState: 'active', subState: 'running', description: 'web' },
      { unit: 'redis.service', loadState: 'loaded', activeState: 'failed', subState: 'failed', description: 'cache' },
    ],
    [
      { runtime: 'docker', id: 'abc', name: 'api', image: 'api:1', state: 'running', status: 'Up 1h', ports: '' },
      { runtime: 'docker', id: 'def', name: 'worker', image: 'w:1', state: 'exited', status: 'Exited (137) 2m ago', ports: '' },
    ],
  );
  assert.equal(violations.some((v) => v.metric === 'failedServices'), true);
  assert.equal(violations.some((v) => v.metric === 'containerDown'), true);
});

test('mergeAlertFeed deduplicates active alerts and auto-resolves cleared metrics', () => {
  const { violations } = evaluateHostHealth(makeLiveState({ cpu: 96 }), DEFAULT_ALERT_THRESHOLDS);
  let feed = mergeAlertFeed([], 'hb_1', 'web-01', violations, 10_000);
  assert.equal(feed.length, 1);
  assert.equal(feed[0].resolvedAt, null);

  feed = mergeAlertFeed(feed, 'hb_1', 'web-01', violations, 15_000);
  assert.equal(feed.length, 1);
  assert.equal(feed[0].at, 15_000);

  feed = mergeAlertFeed(feed, 'hb_1', 'web-01', [], 20_000);
  assert.equal(feed[0].resolvedAt, 20_000);
});

test('computeAlertBadge tracks warning/critical tones, ack/resolve/mute clearing, and EN/zh-CN tooltips', () => {
  assert.equal(computeAlertBadge([]), null);

  const warnAlert = {
    id: 'a1',
    hostId: 'hb_1',
    hostLabel: 'web-01',
    metric: 'cpu' as const,
    severity: 'warning' as const,
    value: 84,
    threshold: 80,
    message: 'web-01: CPU 84%\nline2',
    at: 1000,
    acknowledged: false,
    resolvedAt: null,
  };
  const warnBadge = computeAlertBadge([warnAlert], 'en');
  assert.deepEqual(warnBadge, {
    count: 1,
    tone: 'warning',
    tooltip: '1 active alert: web-01: CPU 84% line2',
  });

  // Muting the alert suppresses it from the badge until expiry
  const mute = createMuteRule({ hostId: 'hb_1', metric: 'cpu', durationMinutes: 15 }, 1000);
  assert.equal(isAlertMuted(warnAlert, [mute], 5000), true);
  assert.equal(computeAlertBadge([warnAlert], 'en', [mute], 5000), null);
  assert.equal(pruneExpiredMutes([mute], mute.expiresAt + 1).length, 0);

  const critAlert = {
    ...warnAlert,
    id: 'a2',
    metric: 'memory' as const,
    severity: 'critical' as const,
    message: 'web-01: MEM 97%',
  };
  const critBadgeEn = computeAlertBadge([critAlert, warnAlert], 'en');
  assert.equal(critBadgeEn?.count, 2);
  assert.equal(critBadgeEn?.tone, 'danger');
  assert.match(critBadgeEn?.tooltip ?? '', /2 active alerts \(1 critical\)/);

  const critBadgeZh = computeAlertBadge([critAlert, warnAlert], 'zh-CN');
  assert.equal(critBadgeZh?.count, 2);
  assert.equal(critBadgeZh?.tone, 'danger');
  assert.match(critBadgeZh?.tooltip ?? '', /2 条告警（1 条严重）/);

  assert.equal(
    computeAlertBadge([
      { ...warnAlert, acknowledged: true },
      { ...critAlert, resolvedAt: 2000 },
    ]),
    null,
  );
});

test('panel normalization preserves per-panel thresholdOverrides and dedupe/reorder parity', () => {
  const normalized = normalizeMonitorPanels([
    {
      id: 'b',
      name: 'Production',
      hostIds: ['h1', 'h1', 'h2'],
      interval: 5,
      range: 15,
      view: 'charts',
      thresholdOverrides: { cpuWarning: 70, cpuCritical: 85 },
    },
    { id: 'a', name: 'Production', hostIds: ['h3'], interval: 99, range: 999 },
  ]);
  assert.equal(normalized.length, 2);
  assert.equal(normalized[0].name, 'Production (2)');
  assert.equal(normalized[0].thresholdOverrides?.cpuWarning, 70);
  assert.equal(normalized[0].thresholdOverrides?.cpuCritical, 85);
  assert.deepEqual(normalized[0].hostIds, ['h1', 'h2']);
  assert.equal(normalized[1].name, 'Production');

  assert.deepEqual(reorderMonitorHosts(['h1', 'h2', 'h3'], 'h3', 'h1'), ['h3', 'h1', 'h2']);

  const updated = rebaseMonitorPanel(normalized, normalized[0], {
    ...normalized[0],
    description: 'Updated',
  });
  assert.equal(updated[0].description, 'Updated');

  assert.deepEqual(normalizeVisibleWidgets(['cpuBreakdown', 'invalid' as never, 'cpuBreakdown', 'gpuThermals']), [
    'cpuBreakdown',
    'gpuThermals',
  ]);
});

test('commercial alert rules (iowait, inode, netDrops) and hysteresis filter transient spikes', () => {
  const { violations } = evaluateHostHealth(
    makeLiveState({
      cpuIowait: 42,
      disks: [{ mountPoint: '/', percent: 42, used: 42, total: 100, inodePercent: 96 }],
      netDropsPerSec: 16,
    }),
    DEFAULT_ALERT_THRESHOLDS,
  );
  assert.equal(violations.some((v) => v.metric === 'cpuIowait' && v.severity === 'critical'), true);
  assert.equal(violations.some((v) => v.metric === 'inode' && v.severity === 'critical'), true);
  assert.equal(violations.some((v) => v.metric === 'netDrops' && v.severity === 'warning'), true);

  const streaks = new Map<string, number>();
  const firstPass = applyAlertHysteresis(streaks, 'hb_1', violations, 2, { immediateMetrics: new Set(['offline']) });
  assert.equal(firstPass.length, 0);

  const secondPass = applyAlertHysteresis(streaks, 'hb_1', violations, 2, { immediateMetrics: new Set(['offline']) });
  assert.equal(secondPass.length, violations.length);

  const offlinePass = applyAlertHysteresis(
    streaks,
    'hb_2',
    [{ metric: 'offline', severity: 'critical', value: null, threshold: null, label: 'Host unreachable' }],
    3,
    { immediateMetrics: new Set(['offline']) },
  );
  assert.equal(offlinePass.length, 1);

  const recovered = applyAlertHysteresis(streaks, 'hb_1', [], 2);
  assert.equal(recovered.length, 0);
  const spikeAgain = applyAlertHysteresis(streaks, 'hb_1', violations, 2);
  assert.equal(spikeAgain.length, 0);
});
