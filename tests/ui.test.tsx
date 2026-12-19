import { chartHistory } from '../src/ui/chartHistory.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { registerHostReactView } from '@netcatty/plugin-sdk/semantic';
import type { PluginViews } from '@netcatty/plugin-sdk';
import type { HostUiUpdateV2, JsonValue, SemanticNode } from '@netcatty/plugin-contract';
import { DEFAULT_ALERT_THRESHOLDS } from '../src/domain/alerts.js';
import { createTranslator } from '../src/domain/i18n.js';
import type { HostRuntimeState, MonitorHostRef, MonitorPanel } from '../src/domain/types.js';
import { MonitorEngine } from '../src/services/monitorEngine.js';
import type { MonitorHostBridge } from '../src/services/hostBridge.js';

// Render through the same reconciler used by both apps, without a DOM shim.
function renderSnapshot(view: React.ReactNode, measure?: (bytes: number) => void) {
  const messages: HostUiUpdateV2[] = [];
  let receive!: (value: JsonValue) => void;
  const reg = registerHostReactView({
    onDidReceiveMessage(_, cb) { receive = cb; return { dispose() {} }; },
    postMessage(_, packet) { messages.push(structuredClone(packet as HostUiUpdateV2)); },
  } as PluginViews, 'monitor', () => view);
  function describe(node: SemanticNode): string {
    if (node.kind === 'text') return node.text;
    assert.doesNotMatch(node.kind, /^(svg|canvas)$/i);
    return '[' + node.kind + ' ' + JSON.stringify(node.props) + ']' + (node.children ?? []).map(describe).join('');
  }
  try {
    receive({kind:'host-ui.open', instanceId:'fixture'});
    assert.equal(messages[0]?.kind, 'host-ui.v2.update');
    measure?.(Buffer.byteLength(JSON.stringify(messages[0])));
    return messages[0].ops.map(op => op.op === 'insert' ? describe(op.node) : '').join('');
  } finally {
    reg.dispose();
  }
}

const { FleetOverview } = await import('../src/ui/FleetOverview.js');
const { OverviewTab } = await import('../src/ui/tabs/OverviewTab.js');
const HealthChecksTab = (await import('../src/ui/tabs/HealthChecksTab.js')).default;

const sampleHost: MonitorHostRef = {
  hostId: 'hb_prod_1',
  hostBindingToken: 'hb_prod_1',
  label: 'prod-eu-01',
  hostname: '10.0.1.24',
  port: 22,
  username: 'ops',
  group: 'Production',
  tags: ['web', 'eu'],
  notes: 'Primary ingress node',
};

const sampleState: HostRuntimeState = {
  hostId: 'hb_prod_1',
  status: 'live',
  updatedAt: Date.now(),
  liveSamples: 19,
  totalSamples: 20,
  sessionRxBytes: 5_000_000,
  sessionTxBytes: 2_500_000,
  points: [
    { at: Date.now() - 10_000, cpu: 32, memory: 58, disk: 48, rx: 120_000, tx: 60_000, diskRead: 40_000, diskWrite: 20_000, latencyMs: 22 },
    { at: Date.now(), cpu: 41, memory: 61, disk: 48, rx: 140_000, tx: 75_000, diskRead: 50_000, diskWrite: 25_000, latencyMs: 19 },
  ],
  stats: {
    osFamily: 'linux',
    cpu: 41,
    cpuCores: 4,
    cpuPerCore: [38, 44, 40, 42],
    cpuIowait: 1.2,
    cpuSteal: 0.1,
    gpu: 55,
    gpuName: 'NVIDIA L4',
    gpuMemUsed: 4096,
    gpuMemTotal: 24576,
    gpus: [{ index: 0, name: 'NVIDIA L4', vendor: 'nvidia', utilization: 55, memoryUsed: 4096, memoryTotal: 24576, temperatureC: 58, powerWatts: 62.5 }],
    thermals: [{ id: 'pkg', label: 'x86_pkg_temp', temperatureC: 54.0 }],
    memTotal: 16384,
    memUsed: 10000,
    memFree: 2048,
    memBuffers: 512,
    memCached: 3824,
    swapTotal: 2048,
    swapUsed: 128,
    diskPercent: 48,
    diskUsed: 96,
    diskTotal: 200,
    disks: [
      { mountPoint: '/', percent: 48, used: 96, total: 200, filesystemType: 'ext4', diskReadSpeed: 50_000, diskWriteSpeed: 25_000 },
      { mountPoint: '/boot', percent: 35, used: 0.35, total: 1, filesystemType: 'ext4' },
    ],
    diskReadSpeed: 50_000,
    diskWriteSpeed: 25_000,
    networkReady: true,
    netRxSpeed: 140_000,
    netTxSpeed: 75_000,
    latencyMs: 19,
    responseLatencyMs: 24,
    netInterfaces: [{ name: 'eth0', rxBytes: 1_000_000, txBytes: 500_000, rxSpeed: 140_000, txSpeed: 75_000 }],
    hostname: 'prod-eu-01.internal',
    osName: 'Ubuntu 24.04 LTS',
    kernelRelease: '6.8.0-45-generic',
    uptimeSeconds: 184_000,
    loadAverage: [0.82, 0.75, 0.68],
  },
};

const samplePanel: MonitorPanel = {
  id: 'default',
  name: 'Production',
  description: '',
  hostIds: ['hb_prod_1'],
  view: 'charts',
  interval: 5,
  range: 15,
  sort: 'manual',
};

const stubBridge: MonitorHostBridge = {
  supportsHostExec: true,
  supportsHostProbe: true,
  async selectHosts() { return []; },
  async resolveHostBindings() { return []; },
  async revokeHostBinding() { return true; },
  async execHostCommand() { return { stdout: '', stderr: '', exitCode: 0, latencyMs: 10, responseLatencyMs: 10 }; },
  async probeHost() { return { reachable: true, protocol: 'rdp', port: 3389, rttMs: 10, bannerVerified: true, checkedAt: Date.now() }; },
  async openHostSession() { return true; },
  async setViewBadge() {},
  async confirmAction() { return true; },
  async copyText() { return true; },
  async saveJsonSnapshot() { return true; },
  async saveMarkdownReport() { return true; },
  async loadStorage() { return undefined; },
  async saveStorage() {},
};

test('FleetOverview renders zero inline <svg>/<canvas>, theme-aware empty icon, and Remove Host on Cards', () => {
  const html = renderSnapshot(
    <FleetOverview
      panel={samplePanel}
      hosts={[sampleHost]}
      runtimeHosts={{ hb_prod_1: sampleState }}
      pinnedHostIds={new Set(['hb_prod_1'])}
      hiddenColumns={[]}
      thresholds={DEFAULT_ALERT_THRESHOLDS}
      running
      theme="light"
      locale="en"
      t={createTranslator('en')}
      onUpdatePanel={() => {}}
      onToggleRunning={() => {}}
      onRefreshNow={() => {}}
      onAddHosts={() => {}}
      onRemoveHost={() => {}}
      onTogglePin={() => {}}
      onReorderHost={() => {}}
      onToggleColumn={() => {}}
      onInspectHost={() => {}}
      onRetryHost={() => {}}
      onOpenSession={() => {}}
      onExportSnapshot={() => {}}
    />,
  );
  assert.doesNotMatch(html, /<svg\b|<canvas\b/i, 'Plugin markup must never emit inline <svg> or <canvas>');
  assert.match(html, /\[MetricChart /);
  assert.match(html, /"title":"Remove Host"/);
  for (const icon of ['hosts', 'online', 'warnings', 'critical', 'cpu', 'memory']) {
    assert.match(html, new RegExp(`asset:assets/ui/${icon}\\.svg`), `Expected KPI icon ${icon}.svg`);
  }
  assert.match(html, /prod-eu-01/);
  assert.match(html, /41%/);

  const emptyLight = renderSnapshot(
    <FleetOverview
      panel={{ ...samplePanel, hostIds: [] }}
      hosts={[]}
      runtimeHosts={{}}
      pinnedHostIds={new Set()}
      hiddenColumns={[]}
      thresholds={DEFAULT_ALERT_THRESHOLDS}
      running
      theme="light"
      locale="en"
      t={createTranslator('en')}
      onUpdatePanel={() => {}}
      onToggleRunning={() => {}}
      onRefreshNow={() => {}}
      onAddHosts={() => {}}
      onRemoveHost={() => {}}
      onTogglePin={() => {}}
      onReorderHost={() => {}}
      onToggleColumn={() => {}}
      onInspectHost={() => {}}
      onRetryHost={() => {}}
      onOpenSession={() => {}}
      onExportSnapshot={() => {}}
    />,
  );
  assert.match(emptyLight, /asset:assets\/plugin-icon-light\.png/);
});

test('OverviewTab renders 5 metric-chart widgets, SLA badge, per-core bars, disk grouping, GPU, and bilingual zh-CN labels', () => {
  const html = renderSnapshot(
    <OverviewTab
      host={sampleHost}
      state={sampleState}
      interval={5}
      range={15}
      thresholds={DEFAULT_ALERT_THRESHOLDS}
      locale="zh-CN"
      t={createTranslator('zh-CN')}
    />,
  );
  assert.doesNotMatch(html, /<svg\b|<canvas\b/i);
  const chartCount = (html.match(/\[MetricChart /g) ?? []).length;
  assert.equal(chartCount, 5);
  assert.match(html, /SLA 95\.0%/);
  assert.match(html, /NVIDIA L4/);
  assert.match(html, /x86_pkg_temp/);
  assert.match(html, /系统挂载点/);
});

test('FleetOverview table mode uses PluginDataGrid and AlertsTab renders swap thresholds, mute controls & panel override', async () => {
  const AlertsTab = (await import('../src/ui/tabs/AlertsTab.js')).default;
  const tableHtml = renderSnapshot(
    <FleetOverview
      panel={{ ...samplePanel, view: 'list' }}
      hosts={[sampleHost]}
      runtimeHosts={{ hb_prod_1: sampleState }}
      pinnedHostIds={new Set()}
      hiddenColumns={['tags']}
      thresholds={DEFAULT_ALERT_THRESHOLDS}
      running
      locale="en"
      t={createTranslator('en')}
      onUpdatePanel={() => {}}
      onToggleRunning={() => {}}
      onRefreshNow={() => {}}
      onAddHosts={() => {}}
      onRemoveHost={() => {}}
      onTogglePin={() => {}}
      onReorderHost={() => {}}
      onToggleColumn={() => {}}
      onInspectHost={() => {}}
      onRetryHost={() => {}}
      onOpenSession={() => {}}
      onExportSnapshot={() => {}}
    />,
  );
  assert.doesNotMatch(tableHtml, /<svg\b|<canvas\b/i);
  assert.match(tableHtml, /\[DataGrid /);

  const alertsHtml = renderSnapshot(
    <AlertsTab
      alerts={[
        {
          id: 'a1',
          hostId: 'hb_prod_1',
          hostLabel: 'prod-eu-01',
          metric: 'cpu',
          severity: 'critical',
          value: 98,
          threshold: 95,
          message: 'prod-eu-01: CPU 98%',
          at: Date.now(),
          acknowledged: false,
          resolvedAt: null,
        },
      ]}
      thresholds={DEFAULT_ALERT_THRESHOLDS}
      panelName="Production"
      locale="en"
      t={createTranslator('en')}
      onSaveThresholds={() => {}}
      onSavePanelOverrides={() => {}}
      onAckAlert={() => {}}
      onAckAll={() => {}}
      onClearResolved={() => {}}
      onMuteAlert={() => {}}
      onRemoveMute={() => {}}
    />,
  );
  assert.doesNotMatch(alertsHtml, /<svg\b|<canvas\b/i);
  assert.match(alertsHtml, /prod-eu-01: CPU 98%/);
  assert.match(alertsHtml, /Swap \(%\)/);
  assert.match(alertsHtml, /Mute 15m/);
  assert.match(alertsHtml, /Use custom thresholds for this panel/);
  assert.match(alertsHtml, /Save Thresholds/);
});

test('RDP/VNC probe host renders latency metric-chart and Remote Desktop action with zero inline svg', () => {
  const rdpHost: MonitorHostRef = {
    hostId: 'hb_rdp_1',
    hostBindingToken: 'hb_rdp_1',
    label: 'Windows Jumpbox',
    hostname: '10.0.9.4',
    port: 3389,
    protocol: 'rdp',
  };
  const rdpState: HostRuntimeState = {
    hostId: 'hb_rdp_1',
    mode: 'probe',
    status: 'live',
    updatedAt: Date.now(),
    stats: null,
    probe: {
      reachable: true,
      protocol: 'rdp',
      port: 3389,
      rttMs: 26,
      bannerVerified: true,
      bannerDetail: 'RDP-NLA',
      checkedAt: Date.now(),
    },
    points: [
      { at: Date.now() - 10_000, cpu: null, memory: null, disk: null, rx: null, tx: null, diskRead: null, diskWrite: null, latencyMs: 24 },
      { at: Date.now(), cpu: null, memory: null, disk: null, rx: null, tx: null, diskRead: null, diskWrite: null, latencyMs: 26 },
    ],
  };

  const fleetHtml = renderSnapshot(
    <FleetOverview
      panel={{ ...samplePanel, hostIds: ['hb_rdp_1'], view: 'charts' }}
      hosts={[rdpHost]}
      runtimeHosts={{ hb_rdp_1: rdpState }}
      pinnedHostIds={new Set()}
      hiddenColumns={[]}
      thresholds={DEFAULT_ALERT_THRESHOLDS}
      running
      locale="en"
      t={createTranslator('en')}
      onUpdatePanel={() => {}}
      onToggleRunning={() => {}}
      onRefreshNow={() => {}}
      onAddHosts={() => {}}
      onRemoveHost={() => {}}
      onTogglePin={() => {}}
      onReorderHost={() => {}}
      onToggleColumn={() => {}}
      onInspectHost={() => {}}
      onRetryHost={() => {}}
      onOpenSession={() => {}}
      onExportSnapshot={() => {}}
    />,
  );
  assert.doesNotMatch(fleetHtml, /<svg\b|<canvas\b/i);
  assert.match(fleetHtml, /\[MetricChart /);
  assert.match(fleetHtml, /Remote Desktop/);
  assert.match(fleetHtml, /Banner Verified/);

  const detailHtml = renderSnapshot(
    <OverviewTab
      host={rdpHost}
      state={rdpState}
      interval={5}
      range={15}
      thresholds={DEFAULT_ALERT_THRESHOLDS}
      locale="en"
      t={createTranslator('en')}
    />,
  );
  assert.doesNotMatch(detailHtml, /<svg\b|<canvas\b/i);
  assert.match(detailHtml, /Reachability & TCP Latency/);
  assert.match(detailHtml, /24 ms \/ 25 ms \/ 26 ms/);
});

test('FleetOverview wallboard and compare modes render 5 compare charts (incl. Disk I/O + Latency) with zero inline svg', () => {
  const secondHost: MonitorHostRef = {
    ...sampleHost,
    hostId: 'hb_prod_2',
    hostBindingToken: 'hb_prod_2',
    label: 'prod-us-02',
    hostname: '10.0.2.30',
  };
  const secondState: HostRuntimeState = {
    ...sampleState,
    hostId: 'hb_prod_2',
  };

  const wallboardHtml = renderSnapshot(
    <FleetOverview
      panel={{ ...samplePanel, hostIds: ['hb_prod_1', 'hb_prod_2'], view: 'wallboard' }}
      hosts={[sampleHost, secondHost]}
      runtimeHosts={{ hb_prod_1: sampleState, hb_prod_2: secondState }}
      pinnedHostIds={new Set()}
      hiddenColumns={[]}
      thresholds={DEFAULT_ALERT_THRESHOLDS}
      running
      locale="en"
      t={createTranslator('en')}
      onUpdatePanel={() => {}}
      onToggleRunning={() => {}}
      onRefreshNow={() => {}}
      onAddHosts={() => {}}
      onRemoveHost={() => {}}
      onTogglePin={() => {}}
      onReorderHost={() => {}}
      onToggleColumn={() => {}}
      onInspectHost={() => {}}
      onRetryHost={() => {}}
      onOpenSession={() => {}}
      onExportSnapshot={() => {}}
    />,
  );
  assert.doesNotMatch(wallboardHtml, /<svg\b|<canvas\b/i);
  assert.match(wallboardHtml, /\[Grid [^\]]*"columns":3/);
  assert.match(wallboardHtml, /SLA 95%/);
  assert.match(wallboardHtml, /"title":"Remove Host"/);

  const compareHtml = renderSnapshot(
    <FleetOverview
      panel={{
        ...samplePanel,
        hostIds: ['hb_prod_1', 'hb_prod_2'],
        compareHostIds: ['hb_prod_1', 'hb_prod_2'],
        view: 'compare',
      }}
      hosts={[sampleHost, secondHost]}
      runtimeHosts={{ hb_prod_1: sampleState, hb_prod_2: secondState }}
      pinnedHostIds={new Set()}
      hiddenColumns={[]}
      thresholds={DEFAULT_ALERT_THRESHOLDS}
      running
      locale="en"
      t={createTranslator('en')}
      onUpdatePanel={() => {}}
      onToggleRunning={() => {}}
      onRefreshNow={() => {}}
      onAddHosts={() => {}}
      onRemoveHost={() => {}}
      onTogglePin={() => {}}
      onReorderHost={() => {}}
      onToggleColumn={() => {}}
      onInspectHost={() => {}}
      onRetryHost={() => {}}
      onOpenSession={() => {}}
      onExportSnapshot={() => {}}
    />,
  );
  assert.doesNotMatch(compareHtml, /<svg\b|<canvas\b/i);
  assert.equal((compareHtml.match(/\[MetricChart /g) ?? []).length, 5);
  assert.match(compareHtml, /Disk I\/O \(R \+ W\)/);
  assert.match(compareHtml, /\[DataGrid /);
  assert.match(compareHtml, /Compare CPU/);
});

test('HealthChecksTab renders custom checks, Session Uptime SLA, and zero inline svg', () => {
  const engine = new MonitorEngine(stubBridge);
  try {
    const html = renderSnapshot(
      <HealthChecksTab
        host={sampleHost}
        state={sampleState}
        checks={[
          { id: 'hc1', hostId: 'hb_prod_1', name: 'API Health', kind: 'http', target: 'http://127.0.0.1:8080/health', enabled: true },
        ]}
        engine={engine}
        now={Date.now()}
        locale="en"
        t={createTranslator('en')}
        onSaveHostChecks={() => {}}
      />,
    );
    assert.doesNotMatch(html, /<svg\b|<canvas\b/i);
    assert.match(html, /API Health/);
    assert.match(html, /95\.00%/);
    assert.match(html, /Run All Checks/);
  } finally {
    engine.dispose();
  }
});

test('OverviewTab renders PSI, Inodes, Open FDs, and honors visibleWidgets filtering', () => {
  const richState: HostRuntimeState = {
    ...sampleState,
    stats: {
      ...sampleState.stats!,
      cpuUser: 28.4,
      cpuSystem: 11.3,
      cpuIowait: 1.2,
      cpuSteal: 0.1,
      contextSwitchesPerSec: 18_400,
      interruptsPerSec: 6_200,
      procsRunning: 3,
      procsBlocked: 0,
      psi: { cpuSome10: 1.4, cpuSome60: 1.1, memSome10: 0.2, memSome60: 0.1, memFull10: 0.0, ioSome10: 2.1, ioSome60: 1.8, ioFull10: 0.4 },
      diskReadIops: 420,
      diskWriteIops: 180,
      diskUtilPercent: 34,
      diskQueueDepth: 2,
      netRxPps: 1200,
      netTxPps: 800,
      tcpRetransmitsPerSec: 1.2,
      fdUsed: 2048,
      fdMax: 65536,
      activeUsers: 2,
      rebootRequired: true,
      disks: [
        { mountPoint: '/', percent: 48, used: 96, total: 200, filesystemType: 'ext4', inodePercent: 31 },
      ],
    },
  };

  const fullHtml = renderSnapshot(
    <OverviewTab
      host={sampleHost}
      state={richState}
      interval={5}
      range={15}
      thresholds={DEFAULT_ALERT_THRESHOLDS}
      locale="en"
      t={createTranslator('en')}
    />,
  );
  assert.doesNotMatch(fullHtml, /<svg\b|<canvas\b/i);
  assert.match(fullHtml, /CPU some/);
  assert.match(fullHtml, /Inodes: 31%/);
  assert.match(fullHtml, /Open FDs/);
  assert.match(fullHtml, /NVIDIA L4/);

  const filteredHtml = renderSnapshot(
    <OverviewTab
      host={sampleHost}
      state={richState}
      interval={5}
      range={15}
      thresholds={DEFAULT_ALERT_THRESHOLDS}
      visibleWidgets={['cpuBreakdown', 'memoryPsi']}
      locale="en"
      t={createTranslator('en')}
    />,
  );
  assert.equal((filteredHtml.match(/\[MetricChart /g) ?? []).length, 2);
  assert.doesNotMatch(filteredHtml, /NVIDIA L4/);
});

for (const [view, count] of [['compare', 6], ['charts', 24]] as const) {
  test(`full history on ${count} hosts fits the host frame limit in ${view}`, () => {
    const now = 1_800_000_000_000;
    const hosts = Array.from({ length: count }, (_, i) => ({ ...sampleHost, hostId: 'test-' + i }));
    const hostIds = hosts.map(host => host.hostId);
    const points = Array.from({ length: 1200 }, (_, i) => ({
      ...sampleState.points[0]!, at: now - (1199 - i) * 3000, cpu: i / 12.25,
    }));
    const states = Object.fromEntries(hostIds.map(hostId =>
      [hostId, { ...sampleState, updatedAt: now, hostId, points }]));
    const noop = () => {};
    let bytes = 0;
    const tree = renderSnapshot(
      <FleetOverview panel={{ ...samplePanel, view, hostIds, compareHostIds: hostIds.slice(0, 6), range: 60, interval: 3 }}
        now={now} hosts={hosts} runtimeHosts={states} pinnedHostIds={new Set()} hiddenColumns={[]}
        thresholds={DEFAULT_ALERT_THRESHOLDS} running locale="en" t={createTranslator('en')}
        onUpdatePanel={noop} onToggleRunning={noop} onRefreshNow={noop} onAddHosts={noop}
        onRemoveHost={noop} onTogglePin={noop} onReorderHost={noop} onToggleColumn={noop}
        onInspectHost={noop} onRetryHost={noop} onOpenSession={noop} onExportSnapshot={noop} />,
      size => { bytes = size; },
    );
    assert.equal(tree.match(/\[MetricChart /g)?.length, view === 'compare' ? 5 : 2 * count);
    console.info(`${view} update: ${bytes} bytes`);
    assert.ok(bytes > 0 && bytes < 1024 * 1024, `${view} frame is ${bytes} bytes`);
  });
}

test('dense charts retain exact extrema, gaps, endpoints and the unmodified source history', () => {
  const values = [8, 10, 100, null, 22, 0, 44, 90, 55];
  const history = values.map((cpu, i) => ({ ...sampleState.points[0]!, at: 1000 * i, cpu }));
  const sample = chartHistory(8000, 8000, 1000, 1);
  const result = sample.series(history, p => p.cpu);
  assert.deepEqual(result.map(p => p.value), [8, 100, null, 0, 55]);
  assert.deepEqual(history.map(p => p.cpu), values);
  assert.deepEqual(chartHistory(10000, 500, 1000, 1).series(history, p => p.cpu), []);
  assert.deepEqual(chartHistory(8000, 1000, 1000, 1).series(history, p => p.cpu), [
    { at: 7000, value: 90 }, { at: 8000, value: 55 },
  ]);
  const outage = sample.series([history[0]!, history[8]!], p => p.cpu);
  assert.deepEqual(outage.map(p => p.value), [8, null, 55]);
  assert.ok(outage[0]!.at < outage[1]!.at && outage[1]!.at < outage[2]!.at);
});
