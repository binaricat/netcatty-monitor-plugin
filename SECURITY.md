# Security Policy

## Sandbox & Privilege Model

Netcatty Monitor (`com.binaricat.netcatty-monitor`) runs strictly inside Netcatty's ordinary offline **browser plugin sandbox** (`main.browser: "browser.js"`, zero Node companion process, zero iframes, zero inline `<svg>`/`<canvas>`, zero `eval`/`new Function`).

- **No credential access**: The plugin never sees SSH passwords, private keys, or raw credentials. Host operations run exclusively through Netcatty's host-mediated durable bindings (`vault.metadata`, `vault.hostExec`, `vault.probeHost`).
- **Bounded & validated commands**: Every collector command stays under Netcatty's host-exec 8192-byte limit. Process PIDs (`pid > 1`), `systemd` unit names, Docker/Podman container IDs, and allowed actions (`start`/`stop`/`restart`/`reload`, `SIGTERM`/`SIGKILL`/`SIGHUP`/`SIGINT`) are strictly validated against allowlists before constructing any command.
- **Explicit confirmation**: All mutating operations (process signals, service lifecycle actions, container lifecycle actions) require explicit user confirmation via `context.ui.confirm` (with inline fallback).

## Reporting a Vulnerability

Please report security issues privately or via GitHub Security Advisories on `binaricat/netcatty-monitor-plugin` with synthetic reproduction steps. Do not include real server hostnames, credentials, or production telemetry dumps.
