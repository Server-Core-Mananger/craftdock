import fs from "fs-extra";
import { constants as fsConstants, promises as fsp } from "fs";
import net from "net";
import os from "os";
import path from "path";
import { systemInfo } from "@server-core-mananger/craftdock-common";
import { BaseView, type AppLike } from "../base";
import { c, createFlatList, displayWidth, PAL, padDisplay, truncateDisplay, type UiKey } from "../ui";
import { formatBytes } from "../format";
import { t } from "../lang";
import InstanceSubsystem from "../../service/system_instance";
import { javaService } from "../service/java_service";
import { backupService } from "../service/backup_service";
import { opsLog } from "../service/ops_log";
import { PTY_PATH } from "../../const";
import { sevenZipBinaryPath } from "../service/embedded_assets";

type Level = "ok" | "warn" | "bad";

interface CheckRow {
  level: Level;
  name: string;
  value: string;
}

/** Try to connect to a local port: a successful connect means it is in use. */
function portInUse(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (used: boolean) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(used);
    };
    socket.setTimeout(300);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
    socket.connect(port, "127.0.0.1");
  });
}

/** Read `server-port` from an instance's server.properties (best effort). */
async function instancePort(cwd: string): Promise<number | undefined> {
  try {
    const text = await fsp.readFile(path.join(cwd, "server.properties"), "utf-8");
    const match = /^\s*server-port\s*=\s*(\d+)/m.exec(text);
    return match ? Number(match[1]) : undefined;
  } catch (error) {
    return undefined;
  }
}

/**
 * Environment self-check: one screen with everything that commonly breaks a
 * Minecraft server (PTY, 7-Zip, Java, disk, memory, ports).
 */
export class DiagnosticsView extends BaseView {
  private list: any;
  private rows: CheckRow[] = [];
  private scanning = false;
  private lastRun = 0;

  constructor(app: AppLike) {
    super(app);
  }

  get title(): string {
    return t("nav.diagnostics");
  }

  get hints(): string {
    return t("diag.hint");
  }

  protected build() {
    this.page(t("nav.diagnostics"), "", undefined);
    this.list = createFlatList(this.root, 2);
    this.list.on("select", () => void this.run());
    this.main = this.list;
    this.list.focus();
    void this.run();
  }

  onKey(ch: string, key: UiKey) {
    if (ch === "r" || ch === "R") {
      void this.run();
      return;
    }
    if (ch === "c") {
      this.cleanup();
      return;
    }
    if (key.name === "escape") {
      this.app.focusSidebar();
      return;
    }
    BaseView.prototype.onKey.call(this, ch, key);
  }

  /** Recursive size helper (depth-limited, ignores unreadable paths). */
  private async dirBytes(target: string, depth = 0): Promise<number> {
    if (depth > 12) return 0;
    let entries: any[] = [];
    try {
      entries = await fsp.readdir(target, { withFileTypes: true });
    } catch (error) {
      return 0;
    }
    let total = 0;
    for (const entry of entries) {
      const child = path.join(target, entry.name);
      if (entry.isDirectory()) total += await this.dirBytes(child, depth + 1);
      else {
        try {
          total += (await fsp.stat(child)).size;
        } catch (error) {}
      }
    }
    return total;
  }

  /** Disk cleanup: instance logs, crash reports and old backups. */
  private cleanup() {
    const options = [
      { label: t("diag.cleanup.logs"), value: "logs" },
      { label: t("diag.cleanup.instance"), value: "instance" },
      { label: t("diag.cleanup.backups"), value: "backups" },
      { label: t("diag.cleanup.all"), value: "all" }
    ];
    this.app.ui.select(t("diag.cleanup.title"), options, (value) => {
      void (async () => {
        if (value === "all") {
          let freed = 0;
          for (const target of ["logs", "instance", "backups"] as const) {
            freed += await this.runCleanup(target, true);
          }
          this.app.message(t("diag.cleanup.doneAll", { size: formatBytes(freed) }), "success");
          opsLog.add("cleanup", `all ${freed} bytes`, "success");
          return;
        }
        const freed = await this.runCleanup(value as any);
        this.app.message(t("diag.cleanup.done", { size: formatBytes(freed) }), "success");
        opsLog.add("cleanup", `${value} ${freed} bytes`, "success");
      })();
    });
  }

  private async runCleanup(target: "logs" | "instance" | "backups", silent = false): Promise<number> {
    let freed = 0;
    const removePath = async (file: string) => {
      try {
        freed += await this.dirBytes(file);
        await fs.remove(file);
      } catch (error) {}
    };
    try {
      if (target === "logs") {
        const dir = InstanceSubsystem.LOG_DIR;
        let names: string[] = [];
        try {
          names = await fsp.readdir(dir);
        } catch (error) {
          names = [];
        }
        for (const name of names) {
          if (/\.log$/i.test(name)) await removePath(path.join(dir, name));
        }
      }
      if (target === "instance") {
        for (const instance of InstanceSubsystem.getInstances()) {
          const cwd = instance.absoluteCwdPath();
          await removePath(path.join(cwd, "logs"));
          await removePath(path.join(cwd, "crash-reports"));
        }
      }
      if (target === "backups") {
        for (const instance of InstanceSubsystem.getInstances()) {
          const backups = await backupService.list(instance.instanceUuid);
          for (const backup of backups.slice(3)) {
            freed += backup.size;
            try {
              backupService.remove(instance.instanceUuid, backup.name);
            } catch (error) {}
          }
        }
      }
    } catch (error: any) {
      if (!silent) this.app.message(t("diag.cleanup.failed", { err: error?.message ?? error }), "warn");
    }
    return freed;
  }

  onTick() {
    // Port state changes independently of user actions; refresh quietly but not
    // on every tick (each run opens a few sockets).
    if (!this.scanning && Date.now() - this.lastRun > 5000) void this.run();
  }

  private async run() {
    if (this.scanning || this.isDisposed) return;
    this.scanning = true;
    this.lastRun = Date.now();
    try {
      this.rows = await this.collect();
      if (this.isDisposed || !this.list) return;
      const width = this.contentWidth();
      // Names are localised ("Instance: <name>") so the column follows the
      // widest entry of the active language and is clipped to stay aligned.
      const nameWidth = Math.max(
        12,
        Math.min(26, ...this.rows.map((row) => displayWidth(row.name)))
      );
      const valueWidth = Math.max(10, width - nameWidth - 8);
      this.list.setItems(
        this.rows.map((row) => {
          const icon =
            row.level === "ok"
              ? c(PAL.green, "✓")
              : row.level === "warn"
              ? c(PAL.yellow, "!")
              : c(PAL.red, "✗");
          const name = padDisplay(truncateDisplay(row.name, nameWidth), nameWidth);
          return `${icon} ${c(PAL.text, name)} ${c(PAL.muted, truncateDisplay(row.value, valueWidth))}`;
        })
      );
      this.app.ui.render();
    } finally {
      this.scanning = false;
    }
  }

  private async collect(): Promise<CheckRow[]> {
    const rows: CheckRow[] = [];
    const info = systemInfo();

    rows.push({
      level: "ok",
      name: t("diag.row.platform"),
      value: `${os.platform()} ${os.arch()} · Node ${process.version}`
    });

    const columns = Number(this.app.ui.screen.width) || 0;
    const rowsCount = Number(this.app.ui.screen.height) || 0;
    rows.push({
      level: columns >= 80 && rowsCount >= 20 ? "ok" : "warn",
      name: t("diag.row.terminal"),
      value: `${columns} x ${rowsCount}${columns >= 80 && rowsCount >= 20 ? "" : t("diag.row.terminalSmall")}`
    });

    const ptyOk = await fsp
      .stat(PTY_PATH)
      .then((stat) => stat.size > 1024 * 1024)
      .catch(() => false);
    rows.push({
      level: ptyOk ? "ok" : "bad",
      name: t("diag.row.pty"),
      value: ptyOk ? t("diag.ptyReady", { file: path.basename(PTY_PATH) }) : t("diag.ptyMissing")
    });

    const sevenZip = sevenZipBinaryPath();
    rows.push({
      level: sevenZip ? "ok" : "warn",
      name: "7-Zip",
      value: sevenZip ? t("diag.zipReady", { file: path.basename(sevenZip) }) : t("diag.zipMissing")
    });

    const javas = javaService.list();
    rows.push({
      level: javas.length ? "ok" : "warn",
      name: t("diag.row.java"),
      value: javas.length
        ? t("diag.javaFound", {
            n: javas.length,
            name: truncateDisplay(`${javas[0].id} ${javas[0].version ?? ""}`.trim(), 40)
          })
        : t("diag.javaMissing")
    });

    const instances = InstanceSubsystem.getInstances();
    const running = instances.filter((instance) => instance.status() === 3).length;
    rows.push({
      level: "ok",
      name: t("diag.row.instances"),
      value: t("diag.instancesValue", { n: instances.length, running })
    });

    const dataDir = InstanceSubsystem.getInstanceDataDir();
    let writable = false;
    try {
      await fs.ensureDir(dataDir);
      await fsp.access(dataDir, fsConstants.W_OK);
      writable = true;
    } catch (error) {
      writable = false;
    }
    rows.push({
      level: writable ? "ok" : "bad",
      name: t("diag.row.dataDir"),
      value: `${dataDir}${writable ? "" : t("diag.notWritable")}`
    });

    try {
      const stat = await fsp.statfs(dataDir);
      const free = stat.bavail * stat.bsize;
      const total = stat.blocks * stat.bsize;
      const ratio = total > 0 ? free / total : 0;
      rows.push({
        level: ratio < 0.05 ? "bad" : ratio < 0.15 ? "warn" : "ok",
        name: t("diag.row.disk"),
        value: t("diag.diskValue", {
          free: formatBytes(free),
          total: formatBytes(total),
          percent: Math.round(ratio * 100)
        })
      });
    } catch (error) {
      rows.push({ level: "warn", name: t("diag.row.disk"), value: t("diag.diskUnknown") });
    }

    const memUsed = Math.max(0, info.totalmem - info.freemem);
    const memRatio = info.totalmem > 0 ? memUsed / info.totalmem : 0;
    rows.push({
      level: memRatio > 0.95 ? "bad" : memRatio > 0.85 ? "warn" : "ok",
      name: t("diag.row.mem"),
      value: t("diag.memValue", {
        used: formatBytes(memUsed),
        total: formatBytes(info.totalmem),
        cpu: Math.round(info.cpuUsage * 100)
      })
    });

    for (const instance of instances.slice(0, 8)) {
      const name = instance.config.nickname;
      const cwd = instance.absoluteCwdPath();
      const cwdExists = await fsp
        .stat(cwd)
        .then((stat) => stat.isDirectory())
        .catch(() => false);
      if (!cwdExists) {
        rows.push({ level: "bad", name: t("diag.row.instance", { name }), value: t("diag.missingDir", { path: cwd }) });
        continue;
      }
      const port = await instancePort(cwd);
      if (!port) continue;
      const used = await portInUse(port);
      const isRunning = instance.status() === 3;
      rows.push({
        level: used && !isRunning ? "warn" : "ok",
        name: t("diag.row.instance", { name }),
        value: used
          ? t("diag.portUsed", {
              port,
              reason: isRunning ? t("diag.portUsedBySelf") : t("diag.portUsedOther")
            })
          : t("diag.portFree", { port })
      });
    }

    return rows;
  }
}
