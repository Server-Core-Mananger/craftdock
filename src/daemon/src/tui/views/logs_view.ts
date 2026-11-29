import path from "path";
import { promises as fsp } from "fs";
import { BaseView, type AppLike } from "../base";
import { blessed, c, escapeTags, PAL, stripAnsi, type UiKey } from "../ui";
import { detectLevel, paintLogLine } from "../log_style";
import { formatClock, formatDateTime } from "../format";
import { t } from "../lang";
import { opsLog } from "../service/ops_log";
import { instanceService } from "../service/instance_service";

const LOG_PATH = "logs/current.log";
const MAX_LINES = 3000;

type LogMode = "runtime" | "ops" | "alerts";

/**
 * Log viewer with three sources (daemon runtime log, TUI operation log and the
 * keyword alert history), plus keyword filtering and a "errors only" switch.
 */
export class LogsView extends BaseView {
  private log: any;
  private header: any;
  private mode: LogMode = "runtime";
  private filter = "";
  private errorsOnly = false;
  private playersOnly = false;
  private raw: string[] = [];
  private lastRefresh = 0;

  constructor(app: AppLike) {
    super(app);
  }

  get title(): string {
    return this.mode === "runtime"
      ? t("logs.runtime")
      : this.mode === "ops"
      ? t("logs.operations")
      : t("logs.alerts");
  }

  get hints(): string {
    return t("logs.hints");
  }

  protected build() {
    this.page(t("logs.runtime"), "", undefined);
    this.header = blessed.box({
      parent: this.root,
      top: 2,
      left: 0,
      right: 0,
      height: 1,
      tags: true,
      style: { bg: PAL.panelAlt, fg: PAL.muted },
      padding: { left: 2, right: 2 }
    });
    this.log = blessed.log({
      parent: this.root,
      top: 3,
      left: 0,
      right: 0,
      bottom: 0,
      tags: true,
      scrollable: true,
      alwaysScroll: true,
      keys: true,
      vi: true,
      mouse: true,
      scrollback: 5000,
      style: { bg: PAL.bg, fg: PAL.text },
      padding: { left: 2, right: 2 }
    });
    this.main = this.log;
    this.log.focus();
    void this.load();
  }

  private renderHeader() {
    const chip = (key: LogMode, label: string) =>
      this.mode === key
        ? `{bold}${c(PAL.accent, ` ${label} `)}{/bold}`
        : c(PAL.dim, ` ${label} `);
    const parts = [
      chip("runtime", t("logs.runtime")),
      chip("ops", t("logs.operations")),
      chip("alerts", t("logs.alerts.chip"))
    ];
    if (this.filter) parts.push(c(PAL.cyan, t("logs.filterChip", { kw: escapeTags(this.filter) })));
    if (this.errorsOnly) parts.push(c(PAL.red, t("logs.errorsOnly")));
    if (this.playersOnly) parts.push(c(PAL.green, t("logs.playersOnly")));
    this.header.setContent(parts.join("   "));
    this.updatePage(this.title, this.sourceLabel());
  }

  private sourceLabel(): string {
    if (this.mode === "runtime") return LOG_PATH;
    if (this.mode === "ops") return "logs/operations.log";
    return t("logs.alerts.count", { n: this.raw.length });
  }

  /** Lines for the current mode before filtering. */
  private async collect(): Promise<string[]> {
    if (this.mode === "runtime") {
      try {
        // The daemon log easily grows to tens of MB; never read it synchronously.
        const text = await fsp.readFile(LOG_PATH, "utf-8");
        return text.split("\n").slice(-MAX_LINES).map((line) => stripAnsi(line));
      } catch (error) {
        return [];
      }
    }
    if (this.mode === "ops") {
      return opsLog.getLines().slice(-MAX_LINES).map((line) => stripAnsi(line));
    }
    return instanceService.getAlertHistory().map((alert) => {
      const name = instanceService.get(alert.instanceUuid)?.config.nickname ?? alert.instanceUuid.slice(0, 8);
      return `${formatDateTime(alert.time)} [${name}] ${alert.line}`;
    });
  }

  private applyFilters(lines: string[]): string[] {
    let result = lines;
    if (this.filter) {
      const keyword = this.filter.toLowerCase();
      result = result.filter((line) => line.toLowerCase().includes(keyword));
    }
    if (this.errorsOnly) {
      result = result.filter((line) => detectLevel(line) === "error");
    }
    if (this.playersOnly) {
      result = result.filter((line) =>
        /joined the game|left the game|丢失连接|lost connection|Player .* (joined|left)/i.test(line)
      );
    }
    return result;
  }

  private loading = false;

  private async load() {
    if (this.loading) return;
    this.loading = true;
    try {
      this.raw = await this.collect();
      if (this.isDisposed || !this.log) return;
      this.renderHeader();
      const lines = this.applyFilters(this.raw);
      if (!lines.length) {
        this.log.setContent(
          c(PAL.dim, this.raw.length ? t("logs.noMatch") : t("ops.empty"))
        );
      } else {
        this.log.setContent(lines.map((line) => paintLogLine(line)).join("\n"));
      }
      this.log.setScrollPerc(100);
      this.app.ui.render();
    } catch (error: any) {
      this.app.message(error?.message ?? String(error), "error");
    } finally {
      this.loading = false;
    }
  }

  private async export() {
    try {
      const lines = this.applyFilters(this.raw);
      const dir = path.join(process.cwd(), "data", "Exports");
      const stamp = new Date();
      const pad = (n: number) => String(n).padStart(2, "0");
      const name = `log-${this.mode}-${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(
        stamp.getDate()
      )}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}.txt`;
      const target = path.join(dir, name);
      await fsp.mkdir(dir, { recursive: true });
      await fsp.writeFile(target, lines.join("\n"), "utf-8");
      this.app.message(t("logs.exported", { n: lines.length, path: target }), "success");
      opsLog.add("log export", target, "success");
    } catch (error: any) {
      this.app.message(t("logs.exportFailed", { err: error?.message ?? error }), "error");
    }
  }

  onTick() {
    // Only the alert feed changes on its own; keep it reasonably fresh.
    if (this.mode !== "alerts") return;
    if (Date.now() - this.lastRefresh < 5000) return;
    this.lastRefresh = Date.now();
    void this.load();
  }

  onKey(ch: string, key: UiKey) {
    if (key.name === "escape") {
      this.app.focusSidebar();
      return;
    }
    if (ch === "t") {
      this.mode = this.mode === "runtime" ? "ops" : this.mode === "ops" ? "alerts" : "runtime";
      void this.load();
      return;
    }
    if (ch === "f") {
      this.app.ui.prompt({
        title: t("logs.filterTitle"),
        label: t("logs.filterLabel"),
        value: this.filter,
        onSubmit: (value) => {
          this.filter = value.trim();
          void this.load();
        }
      });
      return;
    }
    if (ch === "E") {
      this.errorsOnly = !this.errorsOnly;
      this.app.message(this.errorsOnly ? t("logs.toggleErrorsOn") : t("logs.showAll"), "info");
      void this.load();
      return;
    }
    if (ch === "P") {
      this.playersOnly = !this.playersOnly;
      this.app.message(this.playersOnly ? t("logs.togglePlayersOn") : t("logs.showAll"), "info");
      void this.load();
      return;
    }
    if (ch === "e") {
      void this.export();
      return;
    }
    if (ch === "r") {
      void this.load();
      return;
    }
    if (ch === "c" && this.mode === "alerts") {
      instanceService.clearAlertHistory();
      this.app.message(t("logs.alertsCleared", { time: formatClock() }), "success");
      void this.load();
      return;
    }
    if (key.name === "pageup") {
      this.log.scroll(-10);
      this.app.ui.render();
      return;
    }
    if (key.name === "pagedown") {
      this.log.scroll(10);
      this.app.ui.render();
    }
  }
}
