/**
 * Boot integration. The daemon survives a reboot only if the OS starts it again, so `install` writes
 * the native service definition for the platform and enables it: systemd (user), launchd (agent) or
 * a Windows scheduled task with a self-restarting wrapper.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { commandExists, systemdUserAvailable } from "./proc.ts";

export type ServiceManager = "systemd" | "launchd" | "schtasks" | "none";

export interface ServiceContext {
  root: string;
  port: number;
  node: string;
  loader: string;
  daemonEntry: string;
  logs: { supervisor: string };
  inhibitSleep: boolean;
}

export const SYSTEMD_UNIT = "mistgram.service";
export const LAUNCHD_LABEL = "dev.mistgram.daemon";
export const WINDOWS_TASK = "Mistgram Daemon";

export function detectServiceManager(): ServiceManager {
  if (process.platform === "win32") return commandExists("schtasks") ? "schtasks" : "none";
  if (process.platform === "darwin") return commandExists("launchctl") ? "launchd" : "none";
  if (process.platform === "linux") return systemdUserAvailable() ? "systemd" : "none";
  return "none";
}

export function systemdUnitPath(): string {
  return join(homedir(), ".config", "systemd", "user", SYSTEMD_UNIT);
}

export function launchdPlistPath(): string {
  return join(homedir(), "Library", "LaunchAgents", `${LAUNCHD_LABEL}.plist`);
}

export function windowsWrapperPath(ctx: ServiceContext): string {
  return join(ctx.root, ".mistgram", "daemon", "mistgram-daemon.cmd");
}

function quote(value: string): string {
  return `"${value}"`;
}

export function systemdUnit(ctx: ServiceContext): string {
  const args = [ctx.node, "--import", ctx.loader, ctx.daemonEntry, "run", "--root", ctx.root, "--port", String(ctx.port)];
  if (ctx.inhibitSleep) args.push("--inhibit-sleep");
  return `[Unit]
Description=Mistgram daemon (autonomous coding agent, supervised)
Documentation=file://${ctx.root}/README.md
After=network-online.target
Wants=network-online.target
# Never let systemd give up on a crash loop: the supervisor backs off instead.
StartLimitIntervalSec=0

[Service]
Type=simple
WorkingDirectory=${ctx.root}
Environment=NODE_ENV=production
Environment=PORT=${ctx.port}
Environment=MISTGRAM_ROOT=${ctx.root}
ExecStart=${args.map(quote).join(" ")}
# Restart on any exit, including a clean one, and after a crash or an OOM kill.
Restart=always
RestartSec=2
KillMode=mixed
KillSignal=SIGTERM
TimeoutStopSec=25
StandardOutput=append:${ctx.logs.supervisor}
StandardError=append:${ctx.logs.supervisor}

[Install]
WantedBy=default.target
`;
}

export function launchdPlist(ctx: ServiceContext): string {
  const args = [ctx.node, "--import", ctx.loader, ctx.daemonEntry, "run", "--root", ctx.root, "--port", String(ctx.port)];
  if (ctx.inhibitSleep) args.push("--inhibit-sleep");
  const argXml = args.map((arg) => `    <string>${escapeXml(arg)}</string>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LAUNCHD_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${argXml}
  </array>
  <key>WorkingDirectory</key>
  <string>${escapeXml(ctx.root)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>NODE_ENV</key>
    <string>production</string>
    <key>PORT</key>
    <string>${ctx.port}</string>
    <key>MISTGRAM_ROOT</key>
    <string>${escapeXml(ctx.root)}</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>3</integer>
  <key>StandardOutPath</key>
  <string>${escapeXml(ctx.logs.supervisor)}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(ctx.logs.supervisor)}</string>
</dict>
</plist>
`;
}

/**
 * A Windows scheduled task cannot restart a program on crash, so the wrapper loops: the supervisor
 * inside it owns the server, and the loop owns the supervisor.
 */
export function windowsWrapper(ctx: ServiceContext): string {
  const args = [quote(ctx.node), "--import", quote(ctx.loader), quote(ctx.daemonEntry), "run", "--root", quote(ctx.root), "--port", String(ctx.port)];
  if (ctx.inhibitSleep) args.push("--inhibit-sleep");
  return `@echo off
setlocal
set "NODE_ENV=production"
set "PORT=${ctx.port}"
set "MISTGRAM_ROOT=${ctx.root}"
cd /d "${ctx.root}"
:mistgram_loop
${args.join(" ")} >> "${ctx.logs.supervisor}" 2>&1
timeout /t 3 /nobreak >nul
goto mistgram_loop
`;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export interface ServiceResult {
  ok: boolean;
  manager: ServiceManager;
  detail: string;
  commands: string[];
}

function run(command: string, args: string[]): { ok: boolean; output: string } {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: 20_000, windowsHide: true });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
  return { ok: !result.error && result.status === 0, output };
}

export function installService(ctx: ServiceContext, manager = detectServiceManager()): ServiceResult {
  const commands: string[] = [];
  if (manager === "systemd") {
    const unitPath = systemdUnitPath();
    mkdirSync(dirname(unitPath), { recursive: true });
    writeFileSync(unitPath, systemdUnit(ctx));
    commands.push(`wrote ${unitPath}`);
    const reload = run("systemctl", ["--user", "daemon-reload"]);
    commands.push("systemctl --user daemon-reload");
    if (!reload.ok) return { ok: false, manager, detail: reload.output || "systemctl --user failed", commands };
    const enable = run("systemctl", ["--user", "enable", "--now", SYSTEMD_UNIT]);
    commands.push(`systemctl --user enable --now ${SYSTEMD_UNIT}`);
    if (!enable.ok) return { ok: false, manager, detail: enable.output || "enable failed", commands };
    // Without linger a user service stops at logout; this keeps it running until the machine is off.
    const linger = run("loginctl", ["enable-linger", process.env.USER ?? process.env.LOGNAME ?? ""]);
    commands.push("loginctl enable-linger");
    return {
      ok: true,
      manager,
      detail: linger.ok
        ? "enabled and started; lingers after logout"
        : `enabled and started (linger failed: ${linger.output || "loginctl unavailable"} — the service still starts on login)`,
      commands,
    };
  }

  if (manager === "launchd") {
    const plistPath = launchdPlistPath();
    mkdirSync(dirname(plistPath), { recursive: true });
    writeFileSync(plistPath, launchdPlist(ctx));
    commands.push(`wrote ${plistPath}`);
    const domain = `gui/${process.getuid?.() ?? 501}`;
    run("launchctl", ["bootout", `${domain}/${LAUNCHD_LABEL}`]);
    const bootstrap = run("launchctl", ["bootstrap", domain, plistPath]);
    commands.push(`launchctl bootstrap ${domain} ${plistPath}`);
    if (!bootstrap.ok) return { ok: false, manager, detail: bootstrap.output || "launchctl bootstrap failed", commands };
    run("launchctl", ["kickstart", "-k", `${domain}/${LAUNCHD_LABEL}`]);
    commands.push(`launchctl kickstart -k ${domain}/${LAUNCHD_LABEL}`);
    return { ok: true, manager, detail: "agent loaded; starts at login and restarts on any exit", commands };
  }

  if (manager === "schtasks") {
    const wrapper = windowsWrapperPath(ctx);
    mkdirSync(dirname(wrapper), { recursive: true });
    writeFileSync(wrapper, windowsWrapper(ctx));
    commands.push(`wrote ${wrapper}`);
    const create = run("schtasks", ["/Create", "/F", "/SC", "ONLOGON", "/TN", WINDOWS_TASK, "/TR", wrapper]);
    commands.push(`schtasks /Create /F /SC ONLOGON /TN "${WINDOWS_TASK}"`);
    if (!create.ok) return { ok: false, manager, detail: create.output || "schtasks failed", commands };
    run("schtasks", ["/Run", "/TN", WINDOWS_TASK]);
    commands.push(`schtasks /Run /TN "${WINDOWS_TASK}"`);
    return {
      ok: true,
      manager,
      detail: "scheduled task created for logon; the wrapper restarts the supervisor forever",
      commands,
    };
  }

  return {
    ok: false,
    manager: "none",
    detail:
      "No supported service manager was found (systemd user manager, launchd or Task Scheduler). " +
      "`daemon start` still survives a closed terminal; add a boot hook that runs `daemon start`.",
    commands,
  };
}

export function uninstallService(manager = detectServiceManager()): ServiceResult {
  const commands: string[] = [];
  if (manager === "systemd") {
    run("systemctl", ["--user", "disable", "--now", SYSTEMD_UNIT]);
    commands.push(`systemctl --user disable --now ${SYSTEMD_UNIT}`);
    const unitPath = systemdUnitPath();
    if (existsSync(unitPath)) {
      rmSync(unitPath, { force: true });
      commands.push(`removed ${unitPath}`);
    }
    run("systemctl", ["--user", "daemon-reload"]);
    return { ok: true, manager, detail: "unit removed and stopped", commands };
  }
  if (manager === "launchd") {
    const domain = `gui/${process.getuid?.() ?? 501}`;
    run("launchctl", ["bootout", `${domain}/${LAUNCHD_LABEL}`]);
    commands.push(`launchctl bootout ${domain}/${LAUNCHD_LABEL}`);
    const plistPath = launchdPlistPath();
    if (existsSync(plistPath)) {
      rmSync(plistPath, { force: true });
      commands.push(`removed ${plistPath}`);
    }
    return { ok: true, manager, detail: "agent unloaded and removed", commands };
  }
  if (manager === "schtasks") {
    run("schtasks", ["/End", "/TN", WINDOWS_TASK]);
    run("schtasks", ["/Delete", "/F", "/TN", WINDOWS_TASK]);
    commands.push(`schtasks /Delete /F /TN "${WINDOWS_TASK}"`);
    return { ok: true, manager, detail: "scheduled task deleted", commands };
  }
  return { ok: false, manager: "none", detail: "No service manager to uninstall from.", commands };
}

export function serviceState(manager = detectServiceManager()): { installed: boolean; running: boolean; detail: string } {
  if (manager === "systemd") {
    const unitPath = systemdUnitPath();
    const installed = existsSync(unitPath);
    const active = run("systemctl", ["--user", "is-active", SYSTEMD_UNIT]);
    return { installed, running: active.output.trim() === "active", detail: active.output.trim() || "unknown" };
  }
  if (manager === "launchd") {
    const installed = existsSync(launchdPlistPath());
    const domain = `gui/${process.getuid?.() ?? 501}`;
    const listed = run("launchctl", ["print", `${domain}/${LAUNCHD_LABEL}`]);
    return { installed, running: listed.ok, detail: listed.ok ? "loaded" : "not loaded" };
  }
  if (manager === "schtasks") {
    const query = run("schtasks", ["/Query", "/TN", WINDOWS_TASK]);
    return { installed: query.ok, running: query.ok, detail: query.ok ? "task registered" : "not registered" };
  }
  return { installed: false, running: false, detail: "no service manager" };
}
