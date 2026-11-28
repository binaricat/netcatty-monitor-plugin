import test from 'node:test';
import assert from 'node:assert/strict';
import { MonitorEngine } from '../src/services/monitorEngine.js';
import type { MonitorHostBridge } from '../src/services/hostBridge.js';

function createMockBridge(
  handler: (cmd: string) => { stdout: string; stderr?: string; exitCode?: number; latencyMs?: number },
  probeObserver?: (opts: { port?: number; protocol?: string }) => void,
): MonitorHostBridge {
  return {
    supportsHostExec: true,
    supportsHostProbe: true,
    async selectHosts() { return []; },
    async resolveHostBindings() { return []; },
    async revokeHostBinding() { return true; },
    async execHostCommand({ command }) {
      const res = handler(command);
      return {
        stdout: res.stdout,
        stderr: res.stderr ?? '',
        exitCode: res.exitCode ?? 0,
        latencyMs: res.latencyMs ?? 15,
        responseLatencyMs: 20,
      };
    },
    async probeHost({ protocol = 'rdp', port }) {
      probeObserver?.({ protocol, port });
      return {
        reachable: true,
        protocol,
        port: port ?? 3389,
        rttMs: 28,
        bannerVerified: true,
        bannerDetail: 'RDP-TLS',
        checkedAt: Date.now(),
      };
    },
    async openHostSession() { return true; },
    async setViewBadge() {},
    async copyText() { return true; },
    async confirmAction() { return true; },
    async saveJsonSnapshot() { return true; },
    async saveMarkdownReport() { return true; },
    async loadStorage() { return undefined; },
    async saveStorage() {},
  };
}

test('MonitorEngine throttles Linux disk probe, tracks Session SLA, wires failedServices alerts, and surfaces exec errors', async () => {
  let clock = 1_000_000;
  let cpuTick = 0;
  let diskExecCount = 0;
  let failPorts = false;
  const bridge = createMockBridge((cmd) => {
    if (cmd.includes('OSFAM:linux')) {
      cpuTick += 1;
      const total = 1000 + cpuTick * 200;
      const idle = 500 + cpuTick * 100;
      return {
        stdout: `OSFAM:linux|CPURAW:${total} ${idle} 4 0|CORES:4|PERCORERAW:250:125,250:125|MEMINFO:8192 2048 256 1024 1024 1024 2048 512 4096|NET:eth0:${cpuTick * 10000}:${cpuTick * 5000}|DISKIO:${100 + cpuTick * 5};sda:100:200|PARTITIONIO:|DISKMOUNTS:|THERMALS:cpu:48000|HOST:node-1|OS:Debian 12|KERNEL:6.1.0|UPTIME:5000|LOAD:0.40 0.35 0.30`,
        latencyMs: 18,
      };
    }
    if (cmd.includes('DISKS:$disks')) {
      diskExecCount += 1;
      return { stdout: 'DISKS:/:40.0:100.0:40:fs=ext4:/dev/sda1' };
    }
    if (cmd.includes('nvidia-smi')) {
      return { stdout: 'GPU:62 4096 16384 NVIDIA L4 ;; 0\tNVIDIA L4\t62\t4096\t16384\t54\t70.0' };
    }
    if (cmd.includes('__NC_SYSTEMD__')) {
      return {
        stdout: [
          '__NC_SYSTEMD__',
          'sshd.service loaded active running OpenSSH',
          'broken.service loaded failed failed Broken daemon',
          '__NC_DOCKER__',
          'deadbeef1234\tworker\timg:1\texited\tExited (1) 5m ago\t',
          '__NC_PODMAN__',
        ].join('\n'),
      };
    }
    if (cmd.includes('__NC_PORTS__')) {
      if (failPorts) return { stdout: '', stderr: 'sh: syntax error', exitCode: 2 };
      return { stdout: '__NC_PORTS__\ntcp LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=100,fd=3))\n__NC_SOCKSUMMARY__\nLISTEN:1' };
    }
    if (cmd.includes('ps -axo pid=')) {
      return { stdout: ' 100 root 5.0 1.2 12000 Ss 10:00 /usr/sbin/sshd -D' };
    }
    if (cmd.includes('ping -c 4')) {
      return { stdout: '4 packets transmitted, 4 received, 0% packet loss' };
    }
    if (cmd.includes('HTTP:')) {
      return { stdout: 'HTTP:200 0.025' };
    }
    return { stdout: '' };
  });

  const engine = new MonitorEngine(bridge, { now: () => clock });
  const host = { hostId: 'hb_node1', hostBindingToken: 'hb_node1', label: 'Node 1', hostname: '10.0.0.10' };

  engine.reconcileHosts([host], { running: true, interval: 60 });
  await new Promise((r) => setTimeout(r, 40));

  const snap1 = engine.getSnapshot();
  assert.equal(snap1.hosts['hb_node1']?.status, 'live');
  assert.equal(snap1.hosts['hb_node1']?.stats?.disks[0]?.mountPoint, '/');
  assert.equal(snap1.hosts['hb_node1']?.stats?.gpu, 62);
  assert.equal(snap1.hosts['hb_node1']?.liveSamples, 1);
  assert.equal(snap1.hosts['hb_node1']?.totalSamples, 1);
  assert.equal(diskExecCount, 1);

  // Trigger second sample 2 seconds later -> Linux disk command is throttled (cached)
  clock += 2000;
  engine.refreshAllNow();
  await new Promise((r) => setTimeout(r, 40));

  const snap2 = engine.getSnapshot();
  assert.equal(snap2.hosts['hb_node1']?.stats?.cpu, 50);
  assert.equal(snap2.hosts['hb_node1']?.points.length, 2);
  assert.equal(snap2.hosts['hb_node1']?.liveSamples, 2);
  assert.equal(diskExecCount, 1, 'Linux disk probe should be throttled within 15s window');

  // Active-tab probes + Wave 1/2 features
  const procs = await engine.fetchProcesses(host);
  assert.equal(procs.length, 1);
  assert.equal(procs[0].pid, 100);

  const { services } = await engine.fetchServicesAndContainers(host);
  assert.equal(services.length, 2);
  // Wired failedServices + containerDown alerts!
  const afterSvcSnap = engine.getSnapshot();
  assert.equal(afterSvcSnap.alerts.some((a) => a.metric === 'failedServices' && !a.resolvedAt), true);
  assert.equal(afterSvcSnap.alerts.some((a) => a.metric === 'containerDown' && !a.resolvedAt), true);

  // Scoped Ack All for other host does NOT ack hb_node1 alerts
  engine.acknowledgeAllAlerts('other_host');
  assert.equal(engine.getSnapshot().alerts.every((a) => !a.acknowledged), true);
  engine.acknowledgeAllAlerts('hb_node1');
  assert.equal(engine.getSnapshot().alerts.every((a) => a.acknowledged), true);

  const { ports, summary } = await engine.fetchPorts(host);
  assert.equal(ports.length, 1);
  assert.equal(summary.listen, 1);

  // Non-zero exitCode surfaces error instead of silently returning []
  failPorts = true;
  await assert.rejects(() => engine.fetchPorts(host), /syntax error/);

  // Wave 2 Network Diagnostics + Health Checks
  const ping = await engine.runNetworkDiagnostic(host, 'ping', '1.1.1.1');
  assert.equal(ping.ok, true);
  const hc = await engine.runHealthCheck(host, {
    id: 'c1',
    hostId: host.hostId,
    name: 'Health',
    kind: 'http',
    target: 'http://127.0.0.1:8080/health',
    enabled: true,
  });
  assert.equal(hc.ok, true);

  // Removing host via reconcileHosts resolves active alerts for removed host
  engine.reconcileHosts([], { running: false, interval: 60 });
  assert.equal(engine.getSnapshot().alerts.every((a) => a.resolvedAt != null), true);

  engine.dispose();
});

test('MonitorEngine caps concurrent execs at 12 and handles Windows fallback', async () => {
  let inFlight = 0;
  let peakInFlight = 0;
  const bridge: MonitorHostBridge = {
    supportsHostExec: true,
    supportsHostProbe: true,
    async selectHosts() { return []; },
    async resolveHostBindings() { return []; },
    async revokeHostBinding() { return true; },
    async probeHost({ protocol = 'rdp', port = 3389 }) {
      return { reachable: true, protocol, port, rttMs: 20, bannerVerified: true, checkedAt: Date.now() };
    },
    async execHostCommand({ command }) {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 15));
      inFlight -= 1;
      if (command.includes('powershell')) {
        return {
          stdout: 'OSFAM:windows|CPU:28|CORES:4|MEMINFO:8192 4096 0 0 0 0|DISKS:C::50.0:200.0:25:NTFS|HOST:WIN-01|OS:Windows Server 2022|KERNEL:10.0|UPTIME:1200',
          stderr: '',
          exitCode: 0,
          latencyMs: 12,
          responseLatencyMs: 16,
        };
      }
      return {
        stdout: 'UNSUPPORTED_OS:MINGW64_NT',
        stderr: '',
        exitCode: 0,
        latencyMs: 12,
        responseLatencyMs: 16,
      };
    },
    async openHostSession() { return true; },
    async setViewBadge() {},
    async copyText() { return true; },
    async confirmAction() { return true; },
    async saveJsonSnapshot() { return true; },
    async saveMarkdownReport() { return true; },
    async loadStorage() { return undefined; },
    async saveStorage() {},
  };

  const engine = new MonitorEngine(bridge);
  const hosts = Array.from({ length: 20 }, (_, i) => ({
    hostId: `hb_win_${i}`,
    hostBindingToken: `hb_win_${i}`,
    label: `win-${i}`,
  }));

  try {
    engine.reconcileHosts(hosts, { running: true, interval: 60 });
    await new Promise((r) => setTimeout(r, 140));
    assert.ok(peakInFlight <= 12, `Expected concurrency <= 12, observed ${peakInFlight}`);
    const snap = engine.getSnapshot();
    const liveCount = Object.values(snap.hosts).filter((h) => h.status === 'live' && h.stats?.osFamily === 'windows').length;
    assert.equal(liveCount, 20);
  } finally {
    engine.dispose();
  }
});

test('MonitorEngine probes standalone RDP/VNC hosts without overriding port and records RTT + offline alerts', async () => {
  let probeOk = true;
  let observedPort: number | undefined = 9999;
  const bridge: MonitorHostBridge = {
    supportsHostExec: true,
    supportsHostProbe: true,
    async selectHosts() { return []; },
    async resolveHostBindings() { return []; },
    async revokeHostBinding() { return true; },
    async execHostCommand() {
      throw new Error('SSH exec should not be called for RDP probe hosts');
    },
    async probeHost({ protocol = 'rdp', port }) {
      observedPort = port;
      return probeOk
        ? { reachable: true, protocol, port: port ?? 3389, rttMs: 32, bannerVerified: true, bannerDetail: 'RDP-NLA', checkedAt: Date.now() }
        : { reachable: false, protocol, port: port ?? 3389, rttMs: null, bannerVerified: false, error: 'Connection refused', checkedAt: Date.now() };
    },
    async openHostSession() { return true; },
    async setViewBadge() {},
    async copyText() { return true; },
    async confirmAction() { return true; },
    async saveJsonSnapshot() { return true; },
    async saveMarkdownReport() { return true; },
    async loadStorage() { return undefined; },
    async saveStorage() {},
  };

  const engine = new MonitorEngine(bridge);
  const rdpHost = { hostId: 'hb_rdp_1', hostBindingToken: 'hb_rdp_1', label: 'Win Jump', hostname: '10.0.5.8', port: 3389, protocol: 'rdp' };

  try {
    engine.reconcileHosts([rdpHost], { running: true, interval: 60 });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(observedPort, undefined, 'probeHost should omit port so host uses authoritative Vault port');
    const snap1 = engine.getSnapshot();
    assert.equal(snap1.hosts['hb_rdp_1']?.mode, 'probe');
    assert.equal(snap1.hosts['hb_rdp_1']?.status, 'live');
    assert.equal(snap1.hosts['hb_rdp_1']?.probe?.rttMs, 32);

    probeOk = false;
    engine.refreshAllNow();
    await new Promise((r) => setTimeout(r, 40));
    const snap2 = engine.getSnapshot();
    assert.equal(snap2.hosts['hb_rdp_1']?.status, 'offline');
    assert.equal(snap2.alerts.some((a) => a.hostId === 'hb_rdp_1' && a.metric === 'offline' && !a.resolvedAt), true);
  } finally {
    engine.dispose();
  }
});

test('MonitorEngine enforces alert hysteresis (including setThresholds) and hardened lifecycle commands', async () => {
  let clock = 2_000_000;
  let latency = 240;
  const executedCommands: string[] = [];
  const bridge = createMockBridge((cmd) => {
    executedCommands.push(cmd);
    if (cmd.includes('OSFAM:linux')) {
      return {
        stdout:
          'OSFAM:linux|CPURAW:1000 500 20 5 300 150|CPUEXTRA:5000 1000 2 0|CORES:4|PERCORERAW:250:125,250:125|MEMINFO:8192 2048 256 1024 1024 1024 2048 512 4096|NET:eth0:10000:5000:100:50:0:0:0:0|TCPRETRANS:12|DISKIO:100;sda:100:200:50:80:400:1|PARTITIONIO:|DISKMOUNTS:|FD:1200:65536|USERS:2|REBOOT:1|THERMALS:|HOST:node-hyst|OS:Ubuntu 24.04|KERNEL:6.8.0|UPTIME:5000|LOAD:0.40 0.35 0.30',
        latencyMs: latency,
      };
    }
    if (cmd.includes('DISKS:$disks')) {
      return { stdout: 'DISKS:/:40.0:100.0:40:fs=ext4:/dev/sda1|INODES:/:12000:100000:12' };
    }
    if (cmd.includes('__NC_FD__')) {
      return {
        stdout: [
          '__NC_FD__',
          '1200:65536',
          '__NC_REBOOT__',
          '1',
          '__NC_WHO__',
          'ops pts/0 2026-11-28 08:00 (10.0.0.5)',
          '__NC_LAST__',
          'ops pts/0 10.0.0.5 Sat Nov 28 08:00 still logged in',
          '__NC_FAILEDAUTH__',
          '4',
        ].join('\n'),
      };
    }
    return { stdout: 'ok' };
  });

  const engine = new MonitorEngine(bridge, { now: () => clock });
  const host = { hostId: 'hb_hyst', hostBindingToken: 'hb_hyst', label: 'Node Hyst', hostname: '10.0.0.99' };

  try {
    // Poll 1: single latency breach suppressed by hysteresis
    engine.reconcileHosts([host], { running: true, interval: 60 });
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(engine.getSnapshot().alerts.filter((a) => !a.resolvedAt).length, 0);

    // Tightening thresholds does NOT bypass hysteresis on a 1-poll streak
    engine.setThresholds({ ...engine.getSnapshot().thresholds, latencyWarningMs: 100 });
    assert.equal(engine.getSnapshot().alerts.filter((a) => !a.resolvedAt).length, 0);

    // Poll 2: consecutive breach fires warning alert
    clock += 5000;
    engine.refreshAllNow();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(engine.getSnapshot().alerts.some((a) => a.hostId === 'hb_hyst' && a.metric === 'latencyMs' && !a.resolvedAt), true);

    // Poll 3: recovery resolves alert
    latency = 15;
    clock += 5000;
    engine.refreshAllNow();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(engine.getSnapshot().alerts.filter((a) => !a.resolvedAt).length, 0);

    await engine.runServiceAction(host, 'nginx.service', 'restart');
    assert.ok(executedCommands.some((c) => c.includes("SYSTEMCTL_PAGER= systemctl --no-ask-password restart -- 'nginx.service'")));

    await engine.runContainerAction(host, 'docker', 'a1b2c3d4e5f6', 'restart');
    assert.ok(executedCommands.some((c) => c.includes("docker restart -- 'a1b2c3d4e5f6'")));
  } finally {
    engine.dispose();
  }
});
