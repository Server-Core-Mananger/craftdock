import { BaseView, type AppLike } from "../base";
import fs from "fs-extra";
import path from "path";
import { blessed, c, displayWidth, escapeTags, PAL, padDisplay, type UiKey } from "../ui";
import { t } from "../lang";
import { instanceService } from "../service/instance_service";
import { frpService, SakuraTunnel } from "../service/frp_service";
import { frpStore, type FrpBinding } from "../service/frp_store";
import { frpcManager } from "../service/frpc_manager";
import { openFrpService, type OpenFrpNode, type OpenFrpProxy } from "../service/openfrp_service";
import { chmlFrpService, type ChmlNode, type ChmlTunnel } from "../service/chmlfrp_service";
import { opsLog } from "../service/ops_log";

type Provider = "sakura" | "openfrp" | "chmlfrp";

function providerLabel(provider: Provider): string {
  return t(`frp.provider.${provider}`);
}

export class FrpView extends BaseView {
  private panel: any;

  constructor(app: AppLike, private readonly instanceUuid: string) {
    super(app);
  }

  private get instance() {
    return instanceService.get(this.instanceUuid);
  }

  private get config() {
    return this.instance?.config;
  }

  get title(): string {
    const name = this.instance?.config.nickname ?? "";
    return t("frp.title", { name });
  }

  get hints(): string {
    return t("frp.hint");
  }

  protected build() {
    const name = this.instance?.config.nickname ?? "";
    this.page(name, t("frp.subtitle"), t("inst.title"));
    this.panel = blessed.box({
      parent: this.root,
      top: 2,
      left: 0,
      right: 0,
      bottom: 0,
      tags: true,
      style: { bg: PAL.bg, fg: PAL.text },
      padding: { left: 2, right: 2, top: 1 },
      content: ""
    });
    this.refresh();
  }

  // ---------------------------------------------------------------- provider

  private provider(): Provider {
    return frpStore.getProvider(this.instanceUuid);
  }

  private token(provider: Provider): string {
    if (provider === "sakura") return this.config?.extraServiceConfig.sakuraFrpToken ?? "";
    return frpStore.getToken(provider);
  }

  private binding(): FrpBinding | undefined {
    const binding = frpStore.getBinding(this.instanceUuid);
    if (binding && binding.provider === this.provider()) return binding;
    return undefined;
  }

  refresh() {
    if (!this.panel) return;
    const config = this.config;
    if (!config) return;
    const provider = this.provider();
    const token = this.token(provider);
    const binding = this.binding();
    const running = frpcManager.status(this.instanceUuid);
    const sakuraRunning = Boolean(this.instance?.info?.sakuraFrpStatus);
    const sakuraTunnels = config.extraServiceConfig.sakuraFrpTunnelIds;

    const tunnelText =
      provider === "sakura"
        ? sakuraTunnels
          ? c(PAL.bright, sakuraTunnels)
          : c(PAL.dim, t("common.notSet"))
        : binding?.tunnelName
          ? `${c(PAL.bright, binding.tunnelName)} ${c(PAL.dim, `#${binding.tunnelId}`)}`
          : c(PAL.dim, t("common.notSet"));

    const statusText = running
      ? c(PAL.green, t("frp.runningWith", { name: providerLabel(running.provider) }))
      : provider === "sakura" && sakuraRunning
        ? c(PAL.green, t("frp.runningLifecycle"))
        : c(PAL.dim, t("frp.stopped"));

    // Align the value column per language instead of using literal spaces:
    // Chinese labels are two cells wide, English ones are much longer.
    const fieldLabels = ["provider", "token", "tunnel", "status"].map((key) =>
      t(`frp.field.${key}`)
    );
    const labelWidth = Math.max(...fieldLabels.map((label) => displayWidth(label))) + 2;
    const field = (index: number, value: string) =>
      `${c(PAL.muted, padDisplay(fieldLabels[index], labelWidth))}${value}`;

    const lines = [
      field(0, c(PAL.accent, providerLabel(provider))),
      field(
        1,
        token ? c(PAL.green, token.slice(0, 6) + "********") : c(PAL.dim, t("common.notSet"))
      ),
      field(2, tunnelText),
      field(3, statusText),
      ""
    ];
    if (provider === "sakura") {
      lines.push(
        c(PAL.dim, t("frp.note.sakuraManaged")),
        c(PAL.dim, t("frp.note.sakuraBinary"))
      );
    } else {
      lines.push(
        c(PAL.dim, t("frp.note.manualToggle")),
        c(PAL.dim, t("frp.note.localToken"))
      );
    }
    const logs = frpcManager.logs(this.instanceUuid).slice(-5);
    if (logs.length) {
      lines.push("", c(PAL.muted, t("frp.recentOutput")));
      for (const line of logs) {
        lines.push(c(PAL.dim, escapeTags(line.slice(0, 160))));
      }
    }
    this.panel.setContent(lines.join("\n"));
    this.app.ui.render();
  }

  onTick() {
    this.refresh();
  }

  onKey(ch: string, key: UiKey) {
    if (key.name === "escape") {
      this.app.back();
      return;
    }
    switch (ch) {
      case "p":
        this.pickProvider();
        return;
      case "t":
        this.editToken();
        return;
      case "f":
        void this.pickTunnel();
        return;
      case "c":
        void this.createTunnel();
        return;
      case "s":
        void this.startMapping();
        return;
      case "o":
        this.stopMapping();
        return;
      case "x":
        this.clear();
        return;
      case "r":
        this.refresh();
        return;
    }
  }

  private pickProvider() {
    this.app.ui.select(
      t("frp.pickProvider"),
      [
        { label: t("frp.provider.sakuraOption"), value: "sakura" as Provider },
        { label: t("frp.provider.openfrpOption"), value: "openfrp" as Provider },
        { label: t("frp.provider.chmlfrpOption"), value: "chmlfrp" as Provider }
      ],
      (provider) => {
        if (frpcManager.isRunning(this.instanceUuid)) {
          this.app.message(t("frp.stopBeforeSwitch"), "warn");
          return;
        }
        // Sakura runs through the daemon lifecycle, so drop its credentials when
        // another provider is chosen - otherwise both clients would start.
        if (provider !== "sakura" && this.config?.extraServiceConfig.sakuraFrpToken) {
          instanceService.updateConfig(this.instanceUuid, {
            extraServiceConfig: { sakuraFrpToken: "", sakuraFrpTunnelIds: "" }
          } as any);
        }
        frpStore.setProvider(this.instanceUuid, provider as Provider);
        this.app.message(t("frp.providerSwitched", { name: providerLabel(provider as Provider) }), "success");
        this.refresh();
      },
      undefined,
      false
    );
  }

  private editToken() {
    const provider = this.provider();
    const current = this.token(provider);
    this.app.ui.prompt({
      title: t("frp.tokenTitle", { name: providerLabel(provider) }),
      label: provider === "sakura" ? t("frp.secretLabel") : t("frp.tokenLabel"),
      value: "",
      secret: true,
      onSubmit: (value) => {
        const token = value.trim();
        try {
          if (provider === "sakura") {
            instanceService.updateConfig(this.instanceUuid, {
              extraServiceConfig: {
                sakuraFrpToken: token,
                sakuraFrpTunnelIds: this.config?.extraServiceConfig.sakuraFrpTunnelIds ?? ""
              }
            } as any);
          } else {
            frpStore.setToken(provider, token);
          }
          this.app.message(t("frp.saved"), "success");
          opsLog.add("frp token", `${provider} ${current ? "updated" : "set"}`, "success");
          this.refresh();
        } catch (error: any) {
          return error?.message ?? String(error);
        }
      }
    });
  }

  // ------------------------------------------------------------------ tunnels

  private async pickTunnel() {
    const provider = this.provider();
    if (!this.token(provider)) {
      this.app.message(t("frp.noToken"), "warn");
      return;
    }
    if (provider === "sakura") {
      await this.pickSakuraTunnel();
      return;
    }
    const close = this.app.ui.busy(t("frp.fetching"));
    try {
      if (provider === "openfrp") {
        const proxies = await openFrpService.listProxies(this.token(provider));
        close();
        if (!proxies.length) {
          this.app.message(t("frp.noTunnels"), "info");
          return;
        }
        this.app.ui.select(
          t("frp.pickOpenFrpTunnel"),
          proxies.map((proxy: OpenFrpProxy) => ({
            label: `${escapeTags(proxy.name)} ${c(PAL.dim, `#${proxy.id} ${proxy.type} ${proxy.localPort}→${proxy.remotePort}`)}`,
            value: proxy
          })),
          (proxy) => this.bindTunnel(proxy)
        );
        return;
      }
      const tunnels = await chmlFrpService.listTunnels(this.token(provider));
      close();
      if (!tunnels.length) {
        this.app.message(t("frp.noTunnels"), "info");
        return;
      }
      this.app.ui.select(
        t("frp.pickChmlTunnel"),
        tunnels.map((tunnel: ChmlTunnel) => ({
          label: `${escapeTags(tunnel.name)} ${c(PAL.dim, `#${tunnel.id} ${tunnel.node} ${tunnel.type} ${tunnel.localPort}→${tunnel.remotePort}`)}`,
          value: tunnel
        })),
        (tunnel) => this.bindTunnel(tunnel)
      );
    } catch (error: any) {
      close();
      this.app.message(error?.message ?? String(error), "error");
    }
  }

  private bindTunnel(tunnel: OpenFrpProxy | ChmlTunnel) {
    const provider = this.provider();
    const binding: FrpBinding =
      provider === "openfrp"
        ? {
            provider: "openfrp",
            tunnelId: String((tunnel as OpenFrpProxy).id),
            tunnelName: (tunnel as OpenFrpProxy).name,
            localPort: (tunnel as OpenFrpProxy).localPort,
            remotePort: (tunnel as OpenFrpProxy).remotePort
          }
        : {
            provider: "chmlfrp",
            tunnelId: String((tunnel as ChmlTunnel).id),
            tunnelName: (tunnel as ChmlTunnel).name,
            node: (tunnel as ChmlTunnel).node,
            localPort: (tunnel as ChmlTunnel).localPort
          };
    frpStore.setBinding(this.instanceUuid, binding);
    this.app.message(t("frp.tunnelPicked", { name: binding.tunnelName }), "success");
    this.refresh();
  }

  private async pickSakuraTunnel() {
    const token = this.token("sakura");
    const close = this.app.ui.busy(t("frp.fetching"));
    let tunnels: SakuraTunnel[] = [];
    try {
      tunnels = await frpService.getTunnels(token);
    } catch (error: any) {
      close();
      this.app.message(error?.message ?? String(error), "error");
      return;
    }
    close();
    if (!tunnels.length) {
      this.app.message(t("common.empty"), "info");
      return;
    }
    this.app.ui.select(
      t("frp.pickTunnel"),
      tunnels.map((tunnel) => ({
        label: escapeTags(
          t("frp.tunnelLine", {
            id: tunnel.id,
            name: tunnel.name,
            online: tunnel.online ? t("frp.online") : t("frp.offline")
          })
        ),
        value: tunnel
      })),
      (tunnel) => {
        const existing = this.config?.extraServiceConfig.sakuraFrpTunnelIds ?? "";
        const ids = existing
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean);
        if (!ids.includes(String(tunnel.id))) ids.push(String(tunnel.id));
        instanceService.updateConfig(this.instanceUuid, {
          extraServiceConfig: {
            sakuraFrpToken: this.config?.extraServiceConfig.sakuraFrpToken ?? "",
            sakuraFrpTunnelIds: ids.join(",")
          }
        } as any);
        this.app.message(t("frp.tunnelApplied", { ids: ids.join(",") }), "success");
        this.refresh();
      }
    );
  }

  // ------------------------------------------------------------------- create

  private async createTunnel() {
    const provider = this.provider();
    if (provider === "sakura") {
      this.app.message(t("frp.createSakuraNote"), "info");
      return;
    }
    if (!this.token(provider)) {
      this.app.message(t("frp.noToken"), "warn");
      return;
    }
    const close = this.app.ui.busy(t("frp.fetchingNodes"));
    try {
      if (provider === "openfrp") {
        const nodes = (await openFrpService.listNodes(this.token(provider))).filter((n) => n.online);
        close();
        if (!nodes.length) {
          this.app.message(t("frp.noNodes"), "warn");
          return;
        }
        this.app.ui.select(
          t("frp.pickOpenFrpNode"),
          nodes.map((node: OpenFrpNode) => ({
            label: `${escapeTags(node.name)} ${c(PAL.dim, `${node.minPort}-${node.maxPort} ${node.bandwidth ?? ""}`)}`,
            value: node
          })),
          (node) => this.askOpenFrpCreate(node)
        );
        return;
      }
      const nodes = await chmlFrpService.listNodes();
      close();
      if (!nodes.length) {
        this.app.message(t("frp.noNodes"), "warn");
        return;
      }
      this.app.ui.select(
        t("frp.pickChmlNode"),
        nodes.map((node: ChmlNode) => ({
          label: `${escapeTags(node.name)} ${c(PAL.dim, `${node.area} ${node.group === "vip" ? "VIP" : t("frp.nodeNormal")}`)}`,
            value: node
        })),
        (node) => this.askChmlCreate(node)
      );
    } catch (error: any) {
      close();
      this.app.message(error?.message ?? String(error), "error");
    }
  }

  private defaultLocalPort(): string {
    // Prefer the real server port from server.properties: the instance's
    // basePort may still be the random value assigned at creation time.
    try {
      const file = path.join(this.instance?.absoluteCwdPath() ?? "", "server.properties");
      if (this.instance && fs.existsSync(file)) {
        const text = fs.readFileSync(file, "utf-8");
        const match = /^\s*server-port\s*=\s*(\d+)/m.exec(text);
        if (match) return match[1];
      }
    } catch (error) {
      // fall through to the configured base port
    }
    const port = Number(this.config?.basePort) || 25565;
    return String(port);
  }

  private askOpenFrpCreate(node: OpenFrpNode) {
    const randomPort = String(
      Math.floor(node.minPort + Math.random() * Math.max(1, node.maxPort - node.minPort))
    );
    this.app.ui.form({
      title: t("frp.createOpenFrpTitle", { node: node.name }),
      fields: [
        { key: "name", label: t("frp.form.name"), value: `${this.config?.nickname ?? "tunnel"}-mc` },
        { key: "local", label: t("frp.form.local"), value: this.defaultLocalPort() },
        { key: "remote", label: t("frp.form.remote"), value: randomPort }
      ],
      onSubmit: (values) => {
        const name = values.name.trim();
        const localPort = Number(values.local.trim());
        const remotePort = Number(values.remote.trim());
        if (!name) return t("frp.err.nameRequired");
        if (!localPort || localPort > 65535) return t("frp.err.localPort");
        if (!remotePort || remotePort > 65535) return t("frp.err.remotePort");
        void this.submitOpenFrpCreate(node, name, localPort, remotePort);
      }
    });
  }

  private async submitOpenFrpCreate(node: OpenFrpNode, name: string, localPort: number, remotePort: number) {
    const close = this.app.ui.busy(t("frp.creating"));
    try {
      await openFrpService.createProxy(this.token("openfrp"), {
        nodeId: node.id,
        name,
        type: "tcp",
        localPort,
        remotePort
      });
      const proxies = await openFrpService.listProxies(this.token("openfrp"));
      close();
      const created = proxies.find((proxy) => proxy.name === name);
      if (created) this.bindTunnel(created);
      else this.app.message(t("frp.created"), "success");
      opsLog.add("frp create", `openfrp ${name}`, "success");
    } catch (error: any) {
      close();
      this.app.message(error?.message ?? String(error), "error");
    }
  }

  private askChmlCreate(node: ChmlNode) {
    this.app.ui.form({
      title: t("frp.createChmlTitle", { node: node.name }),
      fields: [
        { key: "name", label: t("frp.form.name"), value: `${this.config?.nickname ?? "tunnel"}-mc` },
        { key: "local", label: t("frp.form.local"), value: this.defaultLocalPort() },
        { key: "remote", label: t("frp.form.remote"), value: String(10000 + Math.floor(Math.random() * 40000)) }
      ],
      onSubmit: (values) => {
        const name = values.name.trim();
        const localPort = Number(values.local.trim());
        const remotePort = Number(values.remote.trim());
        if (!name) return t("frp.err.nameRequired");
        if (!localPort || localPort > 65535) return t("frp.err.localPort");
        if (!remotePort || remotePort > 65535) return t("frp.err.remotePort");
        void this.submitChmlCreate(node, name, localPort, remotePort);
      }
    });
  }

  private async submitChmlCreate(node: ChmlNode, name: string, localPort: number, remotePort: number) {
    const close = this.app.ui.busy(t("frp.creating"));
    try {
      await chmlFrpService.createTunnel(this.token("chmlfrp"), {
        name,
        node: node.name,
        type: "tcp",
        localIp: "127.0.0.1",
        localPort,
        remotePort,
        encryption: false,
        compression: false
      });
      const tunnels = await chmlFrpService.listTunnels(this.token("chmlfrp"));
      close();
      const created = tunnels.find((tunnel) => tunnel.name === name);
      if (created) this.bindTunnel(created);
      else this.app.message(t("frp.created"), "success");
      opsLog.add("frp create", `chmlfrp ${name}`, "success");
    } catch (error: any) {
      close();
      this.app.message(error?.message ?? String(error), "error");
    }
  }

  // ------------------------------------------------------------------- switch

  private async startMapping() {
    const provider = this.provider();
    const binding = this.binding();
    if (provider === "sakura") {
      this.app.message(t("frp.sakuraManualStart"), "info");
      return;
    }
    if (!binding?.tunnelId) {
      this.app.message(t("frp.needTunnel"), "warn");
      return;
    }
    const close = this.app.ui.busy(t("frp.starting"));
    try {
      await frpcManager.start(this.instanceUuid, binding, this.token(provider));
      close();
      this.app.message(t("frp.started", { name: binding.tunnelName }), "success");
      opsLog.add("frp start", `${provider} ${binding.tunnelName}`, "success");
    } catch (error: any) {
      close();
      this.app.message(error?.message ?? String(error), "error");
    }
    this.refresh();
  }

  private stopMapping() {
    if (this.provider() === "sakura") {
      this.app.message(t("frp.sakuraManualStop"), "info");
      return;
    }
    if (!frpcManager.stop(this.instanceUuid)) {
      this.app.message(t("frp.noRunning"), "info");
      return;
    }
    opsLog.add("frp stop", this.instanceUuid, "success");
    this.app.message(t("frp.stoppedMsg"), "success");
    this.refresh();
  }

  private clear() {
    this.app.ui.confirm(t("frp.clearTitle"), t("frp.clearConfirm"), () => {
      frpcManager.stop(this.instanceUuid);
      const provider = this.provider();
      if (provider === "sakura") {
        instanceService.updateConfig(this.instanceUuid, {
          extraServiceConfig: { sakuraFrpToken: "", sakuraFrpTunnelIds: "" }
        } as any);
      } else {
        frpStore.clearBinding(this.instanceUuid);
      }
      this.app.message(t("frp.saved"), "success");
      this.refresh();
    });
  }
}
