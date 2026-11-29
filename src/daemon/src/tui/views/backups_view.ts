import { BaseView, type AppLike } from "../base";
import { c, createFlatList, escapeTags, PAL, padDisplay, truncateDisplay, type UiKey } from "../ui";
import { formatBytes, formatDateTime } from "../format";
import { t } from "../lang";
import { instanceService } from "../service/instance_service";
import { backupService, BackupEntry } from "../service/backup_service";
import { autoBackupService } from "../service/auto_backup";
import { opsLog } from "../service/ops_log";

export class BackupsView extends BaseView {
  private list: any;
  private backups: BackupEntry[] = [];
  private instances: Array<{ uuid: string; nickname: string; count: number; latest: number }> = [];

  constructor(app: AppLike, private readonly instanceUuid?: string) {
    super(app);
  }

  get title(): string {
    return this.instanceUuid
      ? `${t("backup.title")} · ${instanceService.get(this.instanceUuid)?.config.nickname ?? ""}`
      : `${t("backup.title")} · ${t("backup.selectInstance")}`;
  }

  get hints(): string {
    if (!this.instanceUuid) {
      return t("backup.globalHint");
    }
    return `${t("backup.hint")}   ${t("backup.autoHint")}`;
  }

  protected build() {
    this.page(this.title, "", this.instanceUuid ? t("inst.title") : undefined);
    this.list = createFlatList(this.root, 2);
    this.list.on("select", () => this.onSelect());
    this.main = this.list;
    this.list.focus();
    void this.refresh();
  }

  private loading = false;

  async refresh() {
    if (!this.list || this.loading) return;
    this.loading = true;
    try {
      if (this.instanceUuid) {
        this.backups = await backupService.list(this.instanceUuid);
        if (this.isDisposed || !this.list) return;
        const width = this.contentWidth();
        const nameWidth = Math.max(24, width - 44);
        const items = this.backups.map(
          (backup) =>
            `${c(PAL.bright, padDisplay(truncateDisplay(backup.name, nameWidth), nameWidth))} ` +
            `${c(PAL.muted, padDisplay(formatBytes(backup.size), 10))} ${c(PAL.dim, formatDateTime(backup.time))}`
        );
        if (!items.length) items.push(c(PAL.dim, t("backup.empty")));
        const previous = this.list.selected ?? 0;
        this.list.setItems(items);
        this.list.select(Math.min(previous, items.length - 1));
        const auto = autoBackupService.get(this.instanceUuid);
        const autoText = auto
          ? ` · ${t("backup.autoStatus", { hours: auto.intervalHours, keep: auto.keep })}`
          : "";
        this.updatePage(
          this.title,
          `${t("backup.count", { n: this.backups.length })}${autoText}`,
          t("inst.title")
        );
      } else {
        const rows: typeof this.instances = [];
        for (const instance of instanceService.list()) {
          const backups = await backupService.list(instance.instanceUuid);
          rows.push({
            uuid: instance.instanceUuid,
            nickname: instance.config.nickname,
            count: backups.length,
            latest: backups[0]?.time ?? 0
          });
        }
        if (this.isDisposed || !this.list) return;
        this.instances = rows;
        const width = this.contentWidth();
        const nameWidth = Math.max(20, width - 40);
        const items = this.instances.map(
          (item) =>
            `${c(PAL.bright, padDisplay(truncateDisplay(item.nickname, nameWidth), nameWidth))} ` +
            `${c(PAL.accent, padDisplay(`${item.count}`, 4))} ${c(PAL.dim, item.latest ? formatDateTime(item.latest) : "-")}`
        );
        if (!items.length) items.push(c(PAL.dim, t("inst.empty")));
        const previous = this.list.selected ?? 0;
        this.list.setItems(items);
        this.list.select(Math.min(previous, items.length - 1));
        this.updatePage(t("backup.title"), t("inst.meta.total", { n: this.instances.length }));
      }
      this.app.ui.render();
    } finally {
      this.loading = false;
    }
  }

  onKey(ch: string, key: UiKey) {
    if (key.name === "escape") {
      if (this.instanceUuid) this.app.back();
      else this.app.focusSidebar();
      return;
    }
    if (ch === "n") {
      void this.create();
      return;
    }
    if (ch === "r") {
      void this.refresh();
      return;
    }
    if (ch === "a") {
      this.configureAuto();
      return;
    }
    if (!this.instanceUuid) return;
    if (ch === "x") this.remove();
  }

  /** Per-instance automatic backup schedule (interval in hours + keep count). */
  private configureAuto() {
    if (!this.instanceUuid) return;
    const current = autoBackupService.get(this.instanceUuid);
    this.app.ui.form({
      title: t("backup.autoTitle"),
      hint: t("backup.autoFormHint"),
      fields: [
        { key: "interval", label: t("backup.autoInterval"), value: String(current?.intervalHours ?? 0) },
        { key: "keep", label: t("backup.autoKeep"), value: String(current?.keep ?? 5) }
      ],
      onSubmit: (values) => {
        const interval = Number(values.interval.trim());
        const keep = Number(values.keep.trim());
        if (!Number.isFinite(interval) || interval < 0) return t("backup.autoInvalidInterval");
        if (!Number.isFinite(keep) || keep < 1) return t("backup.autoInvalidKeep");
        autoBackupService.set(this.instanceUuid!, interval, keep);
        const name = instanceService.get(this.instanceUuid!)?.config.nickname ?? "";
        opsLog.add(
          "auto backup",
          `${name} interval=${interval}h keep=${keep}`,
          "success"
        );
        this.app.message(
          interval > 0 ? t("backup.autoEnabled", { hours: interval, keep }) : t("backup.autoDisabled"),
          "success"
        );
        void this.refresh();
      }
    });
  }

  private onSelect() {
    if (this.instanceUuid) {
      void this.restore();
      return;
    }
    const item = this.instances[this.list?.selected ?? 0];
    if (!item) return;
    this.app.push(new BackupsView(this.app, item.uuid), () => new BackupsView(this.app));
  }

  private targetUuid(): string | undefined {
    if (this.instanceUuid) return this.instanceUuid;
    return this.instances[this.list?.selected ?? 0]?.uuid;
  }

  private async create() {
    const uuid = this.targetUuid();
    if (!uuid) {
      this.app.message(t("inst.selectFirst"), "warn");
      return;
    }
    const close = this.app.ui.busy(t("backup.create"));
    try {
      const entry = await backupService.create(uuid);
      this.app.message(t("backup.created", { name: entry.name }), "success");
      const name = instanceService.get(uuid)?.config.nickname ?? uuid;
      opsLog.add("backup create", `${name} ${entry.name}`, "success");
      void this.refresh();
    } catch (error: any) {
      this.app.message(t("backup.failed", { err: error?.message ?? error }), "error");
    } finally {
      close();
    }
  }

  private async restore() {
    const backup = this.backups[this.list?.selected ?? 0];
    if (!backup || !this.instanceUuid) return;
    this.app.ui.confirm(
      t("common.confirm"),
      t("backup.restore", { name: escapeTags(backup.name) }),
      () => {
        const close = this.app.ui.busy(t("common.loading"));
        void backupService
          .restore(this.instanceUuid!, backup.name)
          .then(() => {
            this.app.message(t("backup.restored"), "success");
            const name = instanceService.get(this.instanceUuid!)?.config.nickname ?? "";
            opsLog.add("backup restore", `${name} ${backup.name}`, "success");
          })
          .catch((error) => this.app.message(error?.message ?? String(error), "error"))
          .finally(() => close());
      }
    );
  }

  private remove() {
    const backup = this.backups[this.list?.selected ?? 0];
    if (!backup || !this.instanceUuid) return;
    this.app.ui.confirm(t("common.confirm"), t("backup.delete", { name: escapeTags(backup.name) }), () => {
      backupService.remove(this.instanceUuid!, backup.name);
      this.app.message(t("files.deleted"), "success");
      opsLog.add("backup delete", backup.name, "success");
      void this.refresh();
    });
  }
}
