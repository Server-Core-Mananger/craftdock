import path from "path";
import { promises as fsp } from "fs";
import Instance from "../../entity/instance/instance";
import { BaseView, type AppLike } from "../base";
import { c, createFlatList, escapeTags, PAL, padDisplay, truncateDisplay, type UiKey } from "../ui";
import { t } from "../lang";
import { instanceService } from "../service/instance_service";
import { opsLog } from "../service/ops_log";

interface PlayerEntry {
  name: string;
  uuid: string;
  whitelisted: boolean;
  op: boolean;
  online: boolean;
  level?: number;
}

/**
 * Whitelist / OP player management, mirroring the MSL "player management"
 * panel: read whitelist.json & ops.json, add players through server commands,
 * remove them even while the server is stopped.
 */
export class PlayersView extends BaseView {
  private list: any;
  private players: PlayerEntry[] = [];

  constructor(app: AppLike, private readonly instanceUuid: string) {
    super(app);
  }

  private get instance(): Instance | undefined {
    return instanceService.get(this.instanceUuid);
  }

  get title(): string {
    return t("players.title");
  }

  get hints(): string {
    return t("players.hint");
  }

  protected build() {
    const name = this.instance?.config.nickname ?? "";
    this.page(name, t("players.title"), t("inst.title"));
    this.list = createFlatList(this.root, 2);
    this.main = this.list;
    this.list.focus();
    void this.refresh();
  }

  private loading = false;

  async refresh() {
    if (!this.list || this.loading) return;
    this.loading = true;
    try {
      this.players = await this.loadPlayers();
      if (this.isDisposed || !this.list) return;
      this.render();
    } finally {
      this.loading = false;
    }
  }

  private render() {
    const width = this.contentWidth();
    const nameWidth = Math.max(16, Math.min(28, Math.floor(width * 0.3)));
    const items = this.players.map((player) => {
      const tags = [
        player.online ? c(PAL.green, t("players.online")) : "",
        player.op ? c(PAL.magenta, "OP") : "",
        player.whitelisted ? c(PAL.green, t("players.whitelisted")) : ""
      ]
        .filter(Boolean)
        .join(" ");
      // Full UUIDs only fit on wide terminals; keep the row inside the width.
      const uuid = width >= 110 ? player.uuid : `${player.uuid.slice(0, 8)}…`;
      return (
        `${player.online ? c(PAL.green, "●") : c(PAL.dim, "○")} ` +
        `${c(PAL.bright, padDisplay(truncateDisplay(player.name, nameWidth), nameWidth))} ` +
        `${c(PAL.dim, escapeTags(uuid))}  ${tags}`
      );
    });
    if (!items.length) items.push(c(PAL.dim, t("players.empty")));
    const previous = this.list.selected ?? 0;
    this.list.setItems(items);
    this.list.select(Math.min(previous, items.length - 1));
    const online = this.players.filter((player) => player.online).length;
    this.updatePage(
      this.instance?.config.nickname ?? "",
      t("players.summary", { total: this.players.length, online }),
      t("inst.title")
    );
    this.app.ui.render();
  }

  private baseDir(): string {
    return this.instance?.absoluteCwdPath() ?? "";
  }

  private async readJson<T>(file: string): Promise<T[]> {
    try {
      const target = path.join(this.baseDir(), file);
      const text = await fsp.readFile(target, "utf-8");
      const data = JSON.parse(text);
      return Array.isArray(data) ? data : [];
    } catch (error) {
      return [];
    }
  }

  private async loadPlayers(): Promise<PlayerEntry[]> {
    const map = new Map<string, PlayerEntry>();
    for (const item of await this.readJson<any>("whitelist.json")) {
      const key = String(item.uuid ?? item.name ?? "").toLowerCase();
      if (!key) continue;
      map.set(key, {
        name: String(item.name ?? item.uuid ?? "?"),
        uuid: String(item.uuid ?? "-"),
        whitelisted: true,
        op: false,
        online: false
      });
    }
    for (const item of await this.readJson<any>("ops.json")) {
      const key = String(item.uuid ?? item.name ?? "").toLowerCase();
      if (!key) continue;
      const existing = map.get(key);
      if (existing) {
        existing.op = true;
        existing.level = item.level;
      } else {
        map.set(key, {
          name: String(item.name ?? item.uuid ?? "?"),
          uuid: String(item.uuid ?? "-"),
          whitelisted: false,
          op: true,
          online: false,
          level: item.level
        });
      }
    }
    // Merge players that the console reported as joined but are not in any file.
    for (const name of instanceService.getOnlinePlayers(this.instanceUuid)) {
      const existing = Array.from(map.values()).find(
        (player) => player.name.toLowerCase() === name.toLowerCase()
      );
      if (existing) {
        existing.online = true;
        continue;
      }
      map.set(`name:${name.toLowerCase()}`, {
        name,
        uuid: "-",
        whitelisted: false,
        op: false,
        online: true
      });
    }
    return Array.from(map.values()).sort(
      (a, b) => (a.online === b.online ? a.name.localeCompare(b.name) : a.online ? -1 : 1)
    );
  }

  private selectedPlayer(): PlayerEntry | undefined {
    return this.players[this.list?.selected ?? 0];
  }

  private requireRunning(): boolean {
    if (this.instance?.status() !== Instance.STATUS_RUNNING) {
      this.app.message(t("players.needRunning"), "warn");
      return false;
    }
    return true;
  }

  private addWhitelist() {
    if (!this.requireRunning()) return;
    this.app.ui.prompt({
      title: t("players.addWhitelist"),
      label: t("players.nameLabel"),
      value: "",
      onSubmit: (value) => {
        const name = value.trim();
        if (!name) return false;
        void this.send(`whitelist add ${name}`, t("players.addedWhitelist", { name }));
      }
    });
  }

  private addOp() {
    if (!this.requireRunning()) return;
    this.app.ui.prompt({
      title: t("players.addOp"),
      label: t("players.nameLabel"),
      value: "",
      onSubmit: (value) => {
        const name = value.trim();
        if (!name) return false;
        void this.send(`op ${name}`, t("players.opGranted", { name }));
      }
    });
  }

  private kick() {
    if (!this.requireRunning()) return;
    const player = this.selectedPlayer();
    this.app.ui.prompt({
      title: t("players.kickTitle"),
      label: t("players.nameLabel"),
      value: player?.name ?? "",
      onSubmit: (value) => {
        const name = value.trim();
        if (!name) return false;
        void this.send(`kick ${name}`, t("players.kicked", { name }));
        return true;
      }
    });
  }

  private ban() {
    if (!this.requireRunning()) return;
    const player = this.selectedPlayer();
    this.app.ui.prompt({
      title: t("players.banTitle"),
      label: t("players.nameLabel"),
      value: player?.name ?? "",
      onSubmit: (value) => {
        const name = value.trim();
        if (!name) return false;
        void this.send(`ban ${name}`, t("players.banned", { name }));
        return true;
      }
    });
  }

  private pardon() {
    if (!this.requireRunning()) return;
    const player = this.selectedPlayer();
    this.app.ui.prompt({
      title: t("players.pardonTitle"),
      label: t("players.nameLabel"),
      value: player?.name ?? "",
      onSubmit: (value) => {
        const name = value.trim();
        if (!name) return false;
        void this.send(`pardon ${name}`, t("players.pardoned", { name }));
        return true;
      }
    });
  }

  private async send(command: string, okText: string) {
    try {
      await instanceService.sendCommand(this.instanceUuid, command);
      this.app.message(okText, "success");
      opsLog.add("player", command, "success");
      setTimeout(() => {
        if (!this.isDisposed) void this.refresh();
      }, 1500);
    } catch (error: any) {
      this.app.message(error?.message ?? String(error), "error");
    }
  }

  private lastTick = 0;

  onTick() {
    // Join/leave lines update the online set; refresh quietly every 2 seconds.
    if (Date.now() - this.lastTick < 2000) return;
    this.lastTick = Date.now();
    void this.refresh();
  }

  private remove() {
    const player = this.selectedPlayer();
    if (!player) {
      this.app.message(t("players.selectFirst"), "warn");
      return;
    }
    if (player.uuid === "-") {
      this.app.message(t("players.onlineOnly"), "warn");
      return;
    }
    this.app.ui.confirm(
      t("players.remove"),
      t("players.removeConfirm", { name: player.name }),
      () => {
        if (this.instance?.status() === Instance.STATUS_RUNNING) {
          void this.send(`whitelist remove ${player.name}`, t("players.removedRunning", { name: player.name }));
          return;
        }
        void this.removeOffline(player);
      }
    );
  }

  private async removeOffline(player: PlayerEntry) {
    try {
      const filter = async (file: string) => {
        const target = path.join(this.baseDir(), file);
        let text: string;
        try {
          text = await fsp.readFile(target, "utf-8");
        } catch (error) {
          return;
        }
        const list = (JSON.parse(text) as any[]).filter(
          (item) => String(item.uuid ?? item.name ?? "").toLowerCase() !== player.uuid.toLowerCase()
        );
        await fsp.writeFile(target, JSON.stringify(list, null, 2), "utf-8");
      };
      await filter("whitelist.json");
      await filter("ops.json");
      this.app.message(t("players.removed", { name: player.name }), "success");
      opsLog.add("player", `remove ${player.name}`, "success");
      void this.refresh();
    } catch (error: any) {
      this.app.message(error?.message ?? String(error), "error");
    }
  }

  onKey(ch: string, key: UiKey) {
    if (key.name === "escape") {
      this.app.back();
      return;
    }
    switch (ch) {
      case "k":
        this.kick();
        return;
      case "b":
        this.ban();
        return;
      case "p":
        this.pardon();
        return;
      case "a":
        this.addWhitelist();
        return;
      case "o":
        this.addOp();
        return;
      case "x":
        this.remove();
        return;
      case "r":
      case "R":
        void this.refresh();
        return;
    }
  }
}
