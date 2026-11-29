import Instance from "../../entity/instance/instance";
import fs from "fs-extra";
import path from "path";
import { BaseView, type AppLike } from "../base";
import { blessed, c, displayWidth, menuNumber, PAL, truncateDisplay, type UiKey } from "../ui";
import { formatBytes, formatDuration, statusColor, statusText, typeLabel } from "../format";
import { t } from "../lang";
import { instanceService } from "../service/instance_service";
import { zipEntries } from "../service/zip_service";
import { opsLog } from "../service/ops_log";
import { WorldView } from "./world_view";
import { RconView } from "./rcon_view";
import { openInstanceTab, type InstanceTabKey } from "../instance_tabs";

interface MenuEntry {
  label: string;
  desc: string;
  number?: string;
  run: () => void;
}

/**
 * Instance page in the MCT layout: a status block followed by the list of
 * actions for this instance (terminal, files, config, ...).
 */
export class DetailView extends BaseView {
  private box: any;
  private cursor = 0;
  private offset = 0;

  constructor(app: AppLike, private readonly instanceUuid: string) {
    super(app);
  }

  private get instance(): Instance | undefined {
    return instanceService.get(this.instanceUuid);
  }

  get title(): string {
    return t("detail.title");
  }

  get hints(): string {
    return t("detail.hint");
  }

  protected build() {
    this.box = blessed.box({
      parent: this.root,
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      tags: true,
      style: { bg: PAL.bg, fg: PAL.text },
      padding: { left: 2, right: 2 }
    });
    this.main = this.box;
    this.refresh();
  }

  private entries(): MenuEntry[] {
    const tab = (key: InstanceTabKey, label: string, desc: string): MenuEntry => ({
      label,
      desc,
      run: () => openInstanceTab(this.app, this.instanceUuid, key)
    });
    return [
      tab("terminal", t("tab.terminal"), t("detail.tab.terminal")),
      tab("files", t("tab.files"), t("detail.tab.files")),
      tab("config", t("tab.config"), t("detail.tab.config")),
      tab("players", t("tab.players"), t("detail.tab.players")),
      tab("schedule", t("tab.schedule"), t("detail.tab.schedule")),
      tab("backups", t("tab.backups"), t("detail.tab.backups")),
      tab("mods", t("tab.mods"), t("detail.tab.mods")),
      tab("java", t("tab.java"), t("detail.tab.java")),
      tab("frp", t("tab.frp"), t("detail.tab.frp")),
      tab("overview", t("tab.overview"), t("detail.tab.overview")),
      {
        label: t("detail.world"),
        desc: t("detail.world.desc"),
        run: () => this.app.push(new WorldView(this.app, this.instanceUuid), () => new DetailView(this.app, this.instanceUuid))
      },
      {
        label: t("detail.rconConsole"),
        desc: t("detail.rcon.desc"),
        run: () => this.app.push(new RconView(this.app, this.instanceUuid), () => new DetailView(this.app, this.instanceUuid))
      },
      {
        label: t("detail.clone"),
        desc: t("detail.clone.desc"),
        run: () => this.cloneInstance()
      },
      {
        label: t("detail.export"),
        desc: t("detail.export.desc"),
        run: () => void this.exportInstance()
      },
      {
        label: t("inst.action.start"),
        desc: t("detail.start.desc"),
        run: () => void this.act("start")
      },
      {
        label: t("inst.action.stop"),
        desc: t("detail.stop.desc"),
        run: () => void this.act("stop")
      },
      {
        label: t("inst.action.restart"),
        desc: t("detail.restart.desc"),
        run: () => void this.act("restart")
      },
      {
        label: t("inst.action.kill"),
        desc: t("detail.kill.desc"),
        run: () => this.app.ui.confirm(t("inst.action.kill"), `${this.instance?.config.nickname}?`, () => void this.act("kill"))
      },
      {
        label: t("detail.delete"),
        desc: t("detail.delete.desc"),
        run: () => this.removeInstance()
      }
    ];
  }

  private removeInstance() {
    const instance = this.instance;
    if (!instance) return;
    if (instance.status() !== Instance.STATUS_STOP) {
      this.app.message(t("detail.stopFirst"), "warn");
      return;
    }
    const nickname = instance.config.nickname;
    this.app.ui.select(
      t("detail.deleteSelect", { name: nickname }),
      [
        { label: t("detail.delete.keep"), value: false },
        { label: t("detail.delete.files"), value: true }
      ],
      (deleteFiles) => {
        this.app.ui.confirm(
          t("detail.delete"),
          t("detail.delete.confirm", {
            name: nickname,
            extra: deleteFiles ? t("detail.delete.withFiles") : ""
          }),
          () => {
            try {
              instanceService.remove(instance.instanceUuid, Boolean(deleteFiles));
              this.app.message(t("detail.deleted", { name: nickname }), "success");
              this.app.back();
            } catch (error: any) {
              this.app.message(error?.message ?? String(error), "error");
            }
          }
        );
      }
    );
  }

  refresh() {
    if (!this.box) return;
    const instance = this.instance;
    if (!instance) {
      this.app.message(t("inst.noInstance"), "error");
      this.app.back();
      return;
    }
    const config = instance.config;
    const status = instance.status();
    const color = statusColor(status);
    const stats = instanceService.getStats(this.instanceUuid);
    const install = instanceService.getInstallProgress(this.instanceUuid);
    const uptime =
      status === Instance.STATUS_RUNNING && instance.startTimestamp > 0
        ? formatDuration((Date.now() - instance.startTimestamp) / 1000)
        : "-";
    const cpu = stats ? Math.min(999, Math.round(stats.cpu)) : 0;
    const memory = stats ? formatBytes(stats.memory) : "-";

    this.app.ui.screen.title = `CraftDock · ${config.nickname}`;

    const width = this.contentWidth(120);
    const labelWidth = Math.max(18, Math.min(30, Math.floor(width * 0.3)));
    const descWidth = Math.max(10, width - 4 - (labelWidth + 6));
    const entries = this.entries();
    if (this.cursor >= entries.length) this.cursor = entries.length - 1;

    const badge = install
      ? install.phase === "download"
        ? `↓ ${install.percentage}%`
        : t("inst.phase.extract")
      : `● ${statusText(status)}`;
    const lines: string[] = [];
    lines.push(c(PAL.dim, t("detail.label.instance")) + "  " + c(PAL.bright, config.nickname) + "    " + c(install ? PAL.cyan : color, badge));
    lines.push(
      c(
        PAL.dim,
        `${typeLabel(config.type)}  ·  ${t("common.port")} ${config.basePort || "-"}  ·  ${t("common.uptime")} ${uptime}  ·  CPU ${cpu}%  ·  ${t(
          "common.mem"
        )} ${memory}`
      )
    );
    const alert = instanceService.getAlert(this.instanceUuid);
    lines.push(
      c(PAL.dim, `ID ${instance.instanceUuid}`) +
        (alert
          ? `    ${c(PAL.red, t("detail.outAlert"))} ${c(
              PAL.muted,
              truncateDisplay(alert.line, Math.max(10, width - 60))
            )}`
          : "")
    );
    lines.push("");
    // The menu starts at row 4; keep the cursor visible on small windows.
    const totalRows = Math.max(1, this.contentHeight(20) - 4);
    const showIndicator = entries.length > totalRows;
    const rows = Math.max(1, totalRows - (showIndicator ? 2 : 0));
    if (this.cursor < this.offset) this.offset = this.cursor;
    if (this.cursor >= this.offset + rows) this.offset = this.cursor - rows + 1;
    this.offset = Math.max(0, Math.min(this.offset, Math.max(0, entries.length - rows)));
    const visible = entries.slice(this.offset, this.offset + rows);
    visible.forEach((entry, i) => {
      const index = this.offset + i;
      const active = index === this.cursor;
      const marker = active ? c(PAL.accent, "❯") : " ";
      const number = entry.number ?? (index < 9 ? menuNumber(index) : " ");
      const label = active ? c(PAL.bright, entry.label) : c(PAL.text, entry.label);
      const pad = Math.max(2, labelWidth - displayWidth(entry.label));
      lines.push(
        `${marker} ${c(active ? PAL.accent : PAL.dim, number)} ${label}${" ".repeat(pad)}${c(
          PAL.dim,
          truncateDisplay(entry.desc, descWidth)
        )}`
      );
    });
    if (showIndicator) {
      lines.push("");
      lines.push(
        c(
          PAL.dim,
          t("detail.range", {
            from: this.offset + 1,
            to: Math.min(entries.length, this.offset + rows),
            total: entries.length
          })
        )
      );
    }
    this.box.setContent(lines.join("\n"));
    this.app.ui.render();
  }

  onTick() {
    this.refresh();
  }

  private cloneInstance() {
    const instance = this.instance;
    if (!instance) return;
    if (instance.status() !== Instance.STATUS_STOP) {
      this.app.ui.confirm(t("detail.clone"), t("detail.clone.running"), () => this.promptClone(instance));
      return;
    }
    this.promptClone(instance);
  }

  private promptClone(instance: Instance) {
    this.app.ui.prompt({
      title: t("detail.clone"),
      label: t("detail.clone.name"),
      value: `${instance.config.nickname}-copy`,
      onSubmit: (value) => {
        const nickname = value.trim();
        if (!nickname) return false;
        const close = this.app.ui.busy(t("detail.clone.copying"));
        void instanceService
          .cloneInstance(this.instanceUuid, nickname)
          .then((clone) => {
            this.app.message(
              t("detail.clone.done", { name: clone.config.nickname, port: clone.config.basePort }),
              "success"
            );
            opsLog.add("clone", `${instance.config.nickname} -> ${nickname}`, "success");
          })
          .catch((error) => this.app.message(t("detail.clone.failed", { err: error?.message ?? error }), "error"))
          .finally(() => close());
        return true;
      }
    });
  }

  private async exportInstance() {
    const instance = this.instance;
    if (!instance) return;
    const cwd = instance.absoluteCwdPath();
    if (!fs.existsSync(cwd)) {
      this.app.message(t("detail.export.missing", { path: cwd }), "error");
      return;
    }
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const safe = instance.config.nickname.replace(/[\\/:*?"<>|]/g, "_");
    const name = `${safe}-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(
      now.getHours()
    )}${pad(now.getMinutes())}${pad(now.getSeconds())}.zip`;
    const target = path.join(process.cwd(), "data", "Exports", name);
    const close = this.app.ui.busy(t("detail.export.busy"));
    try {
      const entries = fs.readdirSync(cwd).filter((entry) => entry !== "backups" && entry !== "logs");
      if (!entries.length) throw new Error(t("detail.export.empty"));
      await zipEntries(cwd, entries, target);
      opsLog.add("export", `${instance.config.nickname} -> ${name}`, "success");
      this.app.ui.alert(
        t("detail.export.done"),
        t("detail.export.saved", { path: target, size: formatBytes(fs.statSync(target).size) })
      );
    } catch (error: any) {
      this.app.message(t("detail.export.failed", { err: error?.message ?? error }), "error");
    } finally {
      close();
    }
  }

  private async act(action: "start" | "stop" | "restart" | "kill") {
    try {
      await instanceService.act(this.instanceUuid, action);
      this.app.message(t("inst.action.done", { action: t(`inst.action.${action}`) }), "success");
      this.refresh();
    } catch (error: any) {
      this.app.message(t("inst.action.failed", { err: error?.message ?? error }), "error");
    }
  }

  onKey(ch: string, key: UiKey) {
    const entries = this.entries();
    if (key.name === "escape") {
      this.app.back();
      return;
    }
    if (key.name === "up") {
      this.cursor = (this.cursor - 1 + entries.length) % entries.length;
      this.refresh();
      return;
    }
    if (key.name === "down") {
      this.cursor = (this.cursor + 1) % entries.length;
      this.refresh();
      return;
    }
    if (key.name === "enter" || key.name === "return") {
      entries[this.cursor]?.run();
      return;
    }
    switch (ch) {
      case "s":
        void this.act("start");
        return;
      case "t":
        void this.act("stop");
        return;
      case "r":
        void this.act("restart");
        return;
      case "k":
        this.app.ui.confirm(t("inst.action.kill"), `${this.instance?.config.nickname}?`, () => void this.act("kill"));
        return;
      case "w":
        this.app.push(new WorldView(this.app, this.instanceUuid), () => new DetailView(this.app, this.instanceUuid));
        return;
      case "o":
        this.app.push(new RconView(this.app, this.instanceUuid), () => new DetailView(this.app, this.instanceUuid));
        return;
      case "c":
        this.cloneInstance();
        return;
      case "e":
        void this.exportInstance();
        return;
      case "x":
        this.removeInstance();
        return;
    }
  }

  onMouse(row: number, _col: number, action: "click" | "wheelup" | "wheeldown") {
    const entries = this.entries();
    if (!entries.length) return;
    if (action === "wheelup") {
      this.cursor = (this.cursor - 1 + entries.length) % entries.length;
      this.refresh();
      return;
    }
    if (action === "wheeldown") {
      this.cursor = (this.cursor + 1) % entries.length;
      this.refresh();
      return;
    }
    // Three status lines + one blank line precede the menu rows.
    const index = this.offset + row - 4;
    if (index < 0 || index >= entries.length) return;
    this.cursor = index;
    this.refresh();
    entries[index].run();
  }
}
