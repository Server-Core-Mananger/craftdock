import fs from "fs-extra";
import path from "path";
import { BaseView, type AppLike } from "../base";
import { c, createFlatList, displayWidth, escapeTags, PAL, padDisplay, truncateDisplay, type UiKey } from "../ui";
import { t } from "../lang";
import { instanceService } from "../service/instance_service";
import { opsLog } from "../service/ops_log";

interface PropertyField {
  key: string;
  /** Lang key, resolved with t() at render time so a language change is picked up. */
  label: string;
  kind?: "text" | "number" | "bool" | "choice";
  options?: string[];
  hint?: string;
}

const FIELDS: PropertyField[] = [
  { key: "motd", label: "props.field.motd", hint: "props.note.motd" },
  { key: "difficulty", label: "props.field.difficulty", kind: "choice", options: ["peaceful", "easy", "normal", "hard"] },
  { key: "gamemode", label: "props.field.gamemode", kind: "choice", options: ["survival", "creative", "adventure", "spectator"] },
  { key: "hardcore", label: "props.field.hardcore", kind: "bool" },
  { key: "online-mode", label: "props.field.onlineMode", kind: "bool" },
  { key: "white-list", label: "props.field.whiteList", kind: "bool" },
  { key: "enforce-whitelist", label: "props.field.enforceWhitelist", kind: "bool" },
  { key: "max-players", label: "props.field.maxPlayers", kind: "number" },
  { key: "view-distance", label: "props.field.viewDistance", kind: "number" },
  { key: "simulation-distance", label: "props.field.simulationDistance", kind: "number" },
  { key: "pvp", label: "props.field.pvp", kind: "bool" },
  { key: "level-name", label: "props.field.levelName", hint: "props.note.levelName" },
  { key: "spawn-protection", label: "props.field.spawnProtection", kind: "number" },
  { key: "server-port", label: "props.field.serverPort", kind: "number", hint: "props.note.serverPort" }
];

/**
 * Friendly editor for the most-used server.properties entries. Unknown keys,
 * comments and ordering are preserved: only the edited lines are rewritten.
 */
export class PropertiesView extends BaseView {
  private list: any;
  private values: Record<string, string> = {};
  private exists = false;

  constructor(app: AppLike, private readonly instanceUuid: string) {
    super(app);
  }

  get title(): string {
    return t("props.serverProperties");
  }

  get hints(): string {
    return t("props.editorHint");
  }

  private file(): string {
    return path.join(instanceService.get(this.instanceUuid)?.absoluteCwdPath() ?? "", "server.properties");
  }

  protected build() {
    this.page(instanceService.get(this.instanceUuid)?.config.nickname ?? "", "server.properties", t("inst.title"));
    this.list = createFlatList(this.root, 2);
    this.list.on("select", () => this.editSelected());
    this.main = this.list;
    this.list.focus();
    this.load();
  }

  private load() {
    this.values = {};
    this.exists = fs.existsSync(this.file());
    if (this.exists) {
      try {
        const text = fs.readFileSync(this.file(), "utf-8");
        for (const line of text.split(/\r?\n/)) {
          if (!line || line.trim().startsWith("#")) continue;
          const index = line.indexOf("=");
          if (index <= 0) continue;
          this.values[line.slice(0, index).trim()] = line.slice(index + 1).trim();
        }
      } catch (error: any) {
        this.app.message(t("props.readFailed", { err: error?.message ?? error }), "error");
      }
    }
    this.refresh();
  }

  refresh() {
    if (!this.list) return;
    const width = this.contentWidth();
    // English labels/hints are longer than the Chinese text these columns were
    // tuned for, so both are sized from the active language and clipped to fit.
    const labelWidth = Math.min(
      28,
      Math.max(20, ...FIELDS.map((field) => displayWidth(t(field.label))))
    );
    const hintReserve = 26;
    const valueWidth = Math.max(16, width - labelWidth - 2 - hintReserve);
    const hintSpace = Math.max(0, width - labelWidth - 2 - valueWidth - 2);
    const items = FIELDS.map((field) => {
      const value = this.values[field.key];
      const display = value === undefined || value === "" ? t("props.defaultValue") : value;
      const hint = field.hint ? truncateDisplay(t(field.hint), hintSpace) : "";
      return `${c(PAL.dim, padDisplay(truncateDisplay(t(field.label), labelWidth), labelWidth))} ${c(
        value === undefined ? PAL.muted : PAL.text,
        escapeTags(truncateDisplay(display, valueWidth))
      )} ${c(PAL.dim, hint)}`;
    });
    if (!this.exists) items.push(c(PAL.yellow, t("props.missingFile")));
    const previous = this.list.selected ?? 0;
    this.list.setItems(items);
    this.list.select(Math.min(previous, items.length - 1));
    this.updatePage(
      instanceService.get(this.instanceUuid)?.config.nickname ?? "",
      this.exists ? "server.properties" : t("props.fileMissing"),
      t("inst.title")
    );
    this.app.ui.render();
  }

  onTick() {
    // No polling: the file is only re-read on demand (r) to avoid fighting
    // with an external editor open on the same file.
  }

  private editSelected() {
    const field = FIELDS[this.list?.selected ?? 0];
    if (!field) return;
    if (!this.exists) {
      this.app.message(t("props.needStart"), "warn");
      return;
    }
    if (field.kind === "choice" && field.options?.length) {
      this.app.ui.select(
        t(field.label),
        field.options.map((option) => ({ label: option, value: option })),
        (value) => {
          this.values[field.key] = value;
          this.refresh();
        }
      );
      return;
    }
    this.app.ui.prompt({
      title: t(field.label),
      label: `${field.key}${field.kind === "bool" ? t("props.boolHint") : ""}`,
      value: this.values[field.key] ?? "",
      onSubmit: (value) => {
        const text = value.trim();
        if ((field.kind === "bool" || field.kind === "number") && !text) {
          this.app.message(t("common.required"), "error");
          return false;
        }
        if (field.kind === "number" && text && !Number.isFinite(Number(text))) {
          this.app.message(t("props.numberRequired"), "error");
          return false;
        }
        if (field.kind === "bool" && text && !["true", "false"].includes(text.toLowerCase())) {
          this.app.message(t("props.boolRequired"), "error");
          return false;
        }
        this.values[field.key] = field.kind === "bool" ? text.toLowerCase() : text;
        this.refresh();
        return true;
      }
    });
  }

  private save() {
    if (!this.exists) return;
    try {
      const lines = fs.readFileSync(this.file(), "utf-8").split(/\r?\n/);
      const pending = new Map(Object.entries(this.values));
      const next: string[] = [];
      for (const line of lines) {
        const index = line.indexOf("=");
        if (!line.trim().startsWith("#") && index > 0) {
          const key = line.slice(0, index).trim();
          if (pending.has(key)) {
            next.push(`${key}=${pending.get(key)}`);
            pending.delete(key);
            continue;
          }
        }
        next.push(line);
      }
      // Keep trailing newline conventions: append the keys the file lacked.
      for (const [key, value] of pending) next.push(`${key}=${value}`);
      fs.writeFileSync(this.file(), next.join("\n"), "utf-8");
      // Keep the instance port in sync when server-port was edited here.
      const port = Number(this.values["server-port"]);
      const instance = instanceService.get(this.instanceUuid);
      if (instance && Number.isFinite(port) && port > 0 && port !== instance.config.basePort) {
        instanceService.updateConfig(this.instanceUuid, {
          basePort: port,
          pingConfig: {
            ip: instance.config.pingConfig?.ip ?? "",
            port,
            type: instance.config.pingConfig?.type ?? 1
          }
        } as any);
      }
      opsLog.add("properties save", instanceService.get(this.instanceUuid)?.config.nickname ?? "", "success");
      this.app.message(t("props.saveDone"), "success");
      this.load();
    } catch (error: any) {
      this.app.message(t("props.saveFailed", { err: error?.message ?? error }), "error");
    }
  }

  onKey(ch: string, key: UiKey) {
    if (key.name === "escape") {
      this.app.back();
      return;
    }
    if (ch === "s") {
      this.save();
      return;
    }
    if (ch === "r") {
      this.load();
      return;
    }
  }
}
