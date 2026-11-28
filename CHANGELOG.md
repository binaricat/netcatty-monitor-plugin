# Changelog

## 0.1.0

- Initial standalone release of **Netcatty Monitor** (`com.binaricat.netcatty-monitor`) for Netcatty's Host-Rendered Plugin Platform (`main.browser`).
- **Fleet Overview**: 4 view modes (`Cards`, `Table`, `Wallboard / NOC`, `Compare` 2–6 hosts), unified 6-icon KPI strip, `1m/5m/15m/30m/1h` windows, pinned hosts, customizable table columns, one-click Terminal / SFTP / Remote Desktop actions, and JSON / Markdown diagnostics export.
- **Deep Telemetry**: Linux CPU breakdown (`user`/`sys`/`iowait`/`steal`), `ctxt/s`/`intr/s`/`run`/`blk`, Active/Slab memory + Linux PSI, storage inodes + Read/Write IOPS + `%util` + Queue Depth, network `pps`/errors/drops + TCP retransmits/s, NVIDIA/AMD GPU + thermals, Open FDs, active users, pending reboot; plus macOS, FreeBSD/OpenBSD/NetBSD, Windows-OpenSSH, and RDP/VNC reachability probes (`vault.probeHost`).
- **Operational Tabs**: Live Processes (Top-5 strip, state filters, confirm-gated `SIGHUP`/`SIGTERM`/`SIGKILL`), `systemd` + Docker/Podman Services & Containers (confirm-gated `start`/`stop`/`restart`/`reload` + live log tail), Network & Ports + System Security Audit, and Hysteresis Alert Engine (`consecutivePolls=2`) with live Vault sidebar badge (`views.setBadge`).
- **Design & Assets**: Flat zero-gradient dual-theme Netcatty Cat-Mascot Monitor brand icons (`assets/plugin-icon-{light,dark}.{svg,png}`), 6 crisp Lucide-style KPI icons (`assets/ui/*.svg`), and Netcatty-native calm 0px-card stylesheet.
