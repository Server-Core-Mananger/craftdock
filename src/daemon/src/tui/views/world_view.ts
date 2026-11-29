import fs from "fs-extra";
import { promises as fsp } from "fs";
import path from "path";
import Instance from "../../entity/instance/instance";
import { BaseView, type AppLike } from "../base";
import { blessed, c, createFlatList, escapeTags, PAL, padDisplay, truncateDisplay, type UiKey } from "../ui";
import { formatBytes, formatDateTime } from "../format";
import { t } from "../lang";
import { instanceService } from "../service/instance_service";
import { backupService } from "../service/backup_service";
import { zipEntries } from "../service/zip_service";
import { opsLog } from "../service/ops_log";

interface WorldEntry {
  name: string;
  size: number;
  time: number;
  active: boolean;
}

/**
 * Directory size with a depth guard so a symlink loop cannot hang the TUI.
 * Fully asynchronous: a large world holds thousands of region files and
 * walking them synchronously froze the interface for seconds.
 */
async function dirSize(target: string, depth = 0): Promise<number> {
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
    if (entry.isDirectory()) total += await dirSize(child, depth + 1);
    else if (entry.isFile()) {
      try {
        total += (await fsp.stat(child)).size;
      } catch (error) {}
    }
  }
  return total;
}

/** World folders: every directory holding a level.dat, plus classic world* names. */
export class WorldView extends BaseView {
  private list: any;
  private worlds: WorldEntry[] = [];

  constructor(app: AppLike, private readonly instanceUuid: string) {
    super(app);
  }

  get title(): string {
    return t("world.title");
  }

  get hints(): string {
    return t("world.hint");
  }

  private cwd(): string {
    return instanceService.get(this.instanceUuid)?.absoluteCwdPath() ?? "";
  }

  protected build() {
    this.page(instanceService.get(this.instanceUuid)?.config.nickname ?? "", t("world.title"), t("inst.title"));
    this.list = createFlatList(this.root, 2);
    this.main = this.list;
    this.list.focus();
    void this.refresh();
  }

  private async activeLevelName(): Promise<string> {
    try {
      const text = await fsp.readFile(path.join(this.cwd(), "server.properties"), "utf-8");
      const match = /^\s*level-name\s*=\s*(.+)$/m.exec(text);
      return match ? match[1].trim() : "world";
    } catch (error) {
      return "world";
    }
  }

  private loading = false;

  async refresh() {
    if (!this.list || this.loading) return;
    this.loading = true;
    try {
      const root = this.cwd();
      const active = await this.activeLevelName();
      const found: WorldEntry[] = [];
      try {
        const entries = await fsp.readdir(root, { withFileTypes: true });
        for (const entry of entries) {
          if (!entry.isDirectory()) continue;
          const dir = path.join(root, entry.name);
          const hasLevelDat = await fsp
            .stat(path.join(dir, "level.dat"))
            .then(() => true)
            .catch(() => false);
          if (!hasLevelDat && !/^world/i.test(entry.name)) continue;
          const time = await fsp
            .stat(dir)
            .then((stat) => stat.mtimeMs)
            .catch(() => 0);
          found.push({ name: entry.name, size: await dirSize(dir), time, active: entry.name === active });
        }
      } catch (error: any) {
        this.app.message(t("world.readFailed", { err: error?.message ?? error }), "error");
      }
      if (this.isDisposed || !this.list) return;
      this.worlds = found.sort((a, b) => (a.active ? -1 : b.active ? 1 : a.name.localeCompare(b.name)));

      const width = this.contentWidth();
      const nameWidth = Math.max(16, width - 40);
      const items = this.worlds.map(
        (world) =>
          `${world.active ? c(PAL.green, "●") : " "} ${c(
            world.active ? PAL.bright : PAL.text,
            padDisplay(truncateDisplay(world.name, nameWidth), nameWidth)
          )} ${c(PAL.muted, padDisplay(formatBytes(world.size), 10))} ${c(PAL.dim, formatDateTime(world.time))}`
      );
      if (!items.length) items.push(c(PAL.dim, t("world.empty")));
      const previous = this.list.selected ?? 0;
      this.list.setItems(items);
      this.list.select(Math.min(previous, items.length - 1));
      const total = this.worlds.reduce((sum, world) => sum + world.size, 0);
      this.updatePage(
        instanceService.get(this.instanceUuid)?.config.nickname ?? "",
        t("world.summary", { n: this.worlds.length, size: formatBytes(total), level: active }),
        t("inst.title")
      );
      this.app.ui.render();
    } finally {
      this.loading = false;
    }
  }

  private selected(): WorldEntry | undefined {
    return this.worlds[this.list?.selected ?? 0];
  }

  private async backup() {
    const world = this.selected();
    if (!world) return;
    const instance = instanceService.get(this.instanceUuid);
    if (!instance) return;
    const running = instance.status() === Instance.STATUS_RUNNING;
    const start = () => void this.runBackup(world);
    if (running) {
      this.app.ui.confirm(t("world.backupTitle"), t("world.backupRunning"), start);
      return;
    }
    start();
  }

  private async runBackup(world: WorldEntry) {
    const instance = instanceService.get(this.instanceUuid);
    if (!instance) return;
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const name = `world-${world.name}-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(
      now.getHours()
    )}${pad(now.getMinutes())}${pad(now.getSeconds())}.zip`;
    const target = path.join(backupService.dir(this.instanceUuid), name);
    const close = this.app.ui.busy(t("world.backingUp", { name: world.name }));
    try {
      await zipEntries(this.cwd(), [world.name], target);
      this.app.message(t("world.backupDone", { name }), "success");
      opsLog.add("world backup", `${instance.config.nickname} ${world.name}`, "success");
    } catch (error: any) {
      this.app.message(t("backup.failed", { err: error?.message ?? error }), "error");
    } finally {
      close();
    }
  }

  private setLevelName() {
    const world = this.selected();
    if (!world) return;
    if (instanceService.get(this.instanceUuid)?.status() !== Instance.STATUS_STOP) {
      this.app.message(t("world.stopFirstSwitch"), "warn");
      return;
    }
    try {
      const file = path.join(this.cwd(), "server.properties");
      if (!fs.existsSync(file)) {
        this.app.message(t("world.noProperties"), "error");
        return;
      }
      const text = fs.readFileSync(file, "utf-8");
      const next = /^\s*level-name\s*=.*$/m.test(text)
        ? text.replace(/^\s*level-name\s*=.*$/m, `level-name=${world.name}`)
        : `${text.replace(/\s*$/, "")}\nlevel-name=${world.name}\n`;
      fs.writeFileSync(file, next, "utf-8");
      opsLog.add("world switch", world.name, "success");
      this.app.message(t("world.levelSet", { name: world.name }), "success");
      void this.refresh();
    } catch (error: any) {
      this.app.message(error?.message ?? String(error), "error");
    }
  }

  private removeWorld() {
    const world = this.selected();
    if (!world) return;
    if (instanceService.get(this.instanceUuid)?.status() !== Instance.STATUS_STOP) {
      this.app.message(t("world.stopFirstDelete"), "warn");
      return;
    }
    if (world.active) {
      this.app.message(t("world.activeDelete"), "warn");
      return;
    }
    this.app.ui.confirm(
      t("world.deleteTitle"),
      t("world.deleteConfirm", { name: escapeTags(world.name), size: formatBytes(world.size) }),
      () => {
        const close = this.app.ui.busy(t("world.deleting"));
        void fs
          .remove(path.join(this.cwd(), world.name))
          .then(() => {
            opsLog.add("world delete", world.name, "success");
            this.app.message(t("world.deleted", { name: world.name }), "success");
            void this.refresh();
          })
          .catch((error) => this.app.message(error?.message ?? String(error), "error"))
          .finally(() => close());
      }
    );
  }

  onKey(ch: string, key: UiKey) {
    if (key.name === "escape") {
      this.app.back();
      return;
    }
    switch (ch) {
      case "b":
        void this.backup();
        return;
      case "l":
        this.setLevelName();
        return;
      case "x":
        this.removeWorld();
        return;
      case "r":
      case "R":
        void this.refresh();
        return;
    }
  }
}
