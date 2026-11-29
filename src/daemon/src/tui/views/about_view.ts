import { BaseView, type AppLike } from "../base";
import { blessed, c, displayWidth, padDisplay, PAL, truncateDisplay, type UiKey } from "../ui";
import { openExternal } from "../service/browser";
import { t } from "../lang";

const SITE = "https://server-core-mananger.github.io/projects/craftdock/";

interface ProjectLink {
  nameKey: string;
  usageKey: string;
  url: string;
}

/** Projects CraftDock is built on or takes inspiration from. */
const LINKS: ProjectLink[] = [
  {
    nameKey: "about.link.mcsm",
    usageKey: "about.link.mcsm.usage",
    url: "https://github.com/Server-Core-Mananger/craftdock"
  },
  {
    nameKey: "about.link.pty",
    usageKey: "about.link.pty.usage",
    url: "https://github.com/MCSManager/PTY"
  },
  {
    nameKey: "about.link.mct",
    usageKey: "about.link.mct.usage",
    url: "https://github.com/luoyuqwq/mct"
  },
  {
    nameKey: "about.link.msl",
    usageKey: "about.link.msl.usage",
    url: "https://github.com/MSLTeam/MSL"
  },
  {
    nameKey: "about.link.mslx",
    usageKey: "about.link.mslx.usage",
    url: "https://github.com/MSLTeam/MSLX"
  },
  {
    nameKey: "about.link.mslsite",
    usageKey: "about.link.mslsite.usage",
    url: "https://www.mslmc.cn"
  },
  {
    nameKey: "about.link.mcimirror",
    usageKey: "about.link.mcimirror.usage",
    url: "https://mod.mcimirror.top"
  },
  {
    nameKey: "about.link.bmclapi",
    usageKey: "about.link.bmclapi.usage",
    url: "https://bmclapi.bangbang93.com"
  },
  {
    nameKey: "about.link.modrinth",
    usageKey: "about.link.modrinth.usage",
    url: "https://modrinth.com"
  },
  {
    nameKey: "about.link.curseforge",
    usageKey: "about.link.modrinth.usage",
    url: "https://www.curseforge.com"
  },
  {
    nameKey: "about.link.spigot",
    usageKey: "about.link.spigot.usage",
    url: "https://www.spigotmc.org"
  },
  {
    nameKey: "about.link.adoptium",
    usageKey: "about.link.adoptium.usage",
    url: "https://adoptium.net"
  },
  {
    nameKey: "about.link.tuna",
    usageKey: "about.link.tuna.usage",
    url: "https://mirrors.tuna.tsinghua.edu.cn"
  },
  {
    nameKey: "about.link.sakura",
    usageKey: "about.link.sakura.usage",
    url: "https://www.natfrp.com"
  },
  {
    nameKey: "about.link.openfrp",
    usageKey: "about.link.openfrp.usage",
    url: "https://www.openfrp.net"
  },
  {
    nameKey: "about.link.chmlfrp",
    usageKey: "about.link.openfrp.usage",
    url: "https://www.chmlfrp.com"
  },
  {
    nameKey: "about.link.blessed",
    usageKey: "about.link.blessed.usage",
    url: "https://github.com/chjj/blessed"
  },
  {
    nameKey: "about.link.sea",
    usageKey: "about.link.sea.usage",
    url: "https://nodejs.org/api/single-executable-applications.html"
  }
];

interface LinkSpan {
  start: number;
  end: number;
  url: string;
}

/** Wrap plain text to `width` columns (CJK aware) keeping the given indent. */
function wrapPlain(text: string, width: number, indent = ""): string[] {
  const limit = Math.max(8, width - displayWidth(indent));
  const out: string[] = [];
  let line = "";
  let used = 0;
  for (const ch of text) {
    const size = displayWidth(ch);
    if (used + size > limit && line) {
      out.push(indent + line);
      line = ch;
      used = size;
    } else {
      line += ch;
      used += size;
    }
  }
  if (line) out.push(indent + line);
  return out.length ? out : [indent];
}

/**
 * About page: author, community and the projects used as building blocks or
 * references. Every link can be opened in the default browser with Enter or a
 * mouse click; the body scrolls with the wheel / PgUp / PgDn.
 */
export class AboutView extends BaseView {
  private box: any;
  private cursor = 0;
  private offset = 0;
  private lines: string[] = [];
  private spans: LinkSpan[] = [];

  constructor(app: AppLike) {
    super(app);
  }

  get title(): string {
    return t("nav.about");
  }

  get hints(): string {
    return t("about.hint");
  }

  protected build() {
    this.page(this.title, t("about.subtitle"));
    this.box = blessed.box({
      parent: this.root,
      top: 2,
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

  private visibleRows(): number {
    return Math.max(3, this.contentHeight(20) - 2);
  }

  private columnWidth(): number {
    return Math.max(30, this.contentWidth(120) - 4);
  }

  private buildLines(): void {
    const width = this.columnWidth();
    const lines: string[] = [];
    const spans: LinkSpan[] = [];
    const push = (line: string, url?: string) => {
      if (url) spans.push({ start: lines.length, end: lines.length, url });
      lines.push(line);
    };

    push(c(PAL.accent, "CraftDock"));
    for (const part of wrapPlain(t("about.tagline"), width)) {
      push(c(PAL.muted, part));
    }
    push("");
    push(`${c(PAL.dim, t("about.author"))}      ${c(PAL.bright, "mmm")}`);
    const website = t("about.website");
    for (const part of wrapPlain(`${website}      ${SITE}`, width)) {
      const text = part.startsWith(website) ? part : `  ${part.trim()}`;
      push(c(PAL.cyan, text), SITE);
    }
    push("");
    push(c(PAL.dim, t("about.projects")));

    this.offsets = [];
    for (let i = 0; i < LINKS.length; i++) {
      const link = LINKS[i];
      const selected = i === this.cursor;
      const name = padDisplay(truncateDisplay(t(link.nameKey), 22), 22);
      const usage = truncateDisplay(t(link.usageKey), Math.max(8, width - 24));
      let row = `${c(PAL.bright, name)} ${c(PAL.muted, usage)}`;
      if (selected) row = `{${PAL.selectBg}-bg}${padDisplay(row, width)}{/}`;
      const start = lines.length;
      push(row, link.url);
      for (const part of wrapPlain(link.url, width, "  ")) {
        push(c(PAL.cyan, part), link.url);
      }
      this.offsets.push({ start, end: lines.length - 1 });
    }

    push("");
    for (const part of wrapPlain(t("about.thanks1"), width)) {
      push(c(PAL.dim, part));
    }
    for (const part of wrapPlain(t("about.thanks2"), width)) {
      push(c(PAL.dim, part));
    }

    this.lines = lines;
    this.spans = spans;
  }

  private offsets: { start: number; end: number }[] = [];

  private ensureVisible() {
    const span = this.offsets[this.cursor];
    if (!span) return;
    const rows = this.visibleRows();
    if (span.start < this.offset) this.offset = span.start;
    if (span.end >= this.offset + rows) this.offset = span.end - rows + 1;
  }

  private refresh() {
    if (!this.box) return;
    this.buildLines();
    this.ensureVisible();
    const rows = this.visibleRows();
    const maxOffset = Math.max(0, this.lines.length - rows);
    this.offset = Math.min(Math.max(0, this.offset), maxOffset);
    this.box.setContent(this.lines.slice(this.offset, this.offset + rows).join("\n"));
    this.updatePage(
      this.title,
      `${this.offset + 1}-${Math.min(this.lines.length, this.offset + rows)} / ${this.lines.length}`
    );
    this.app.ui.render();
  }

  private moveCursor(delta: number) {
    this.cursor = Math.min(LINKS.length - 1, Math.max(0, this.cursor + delta));
    this.refresh();
  }

  private openUrl(url: string) {
    try {
      openExternal(url);
      this.app.message(t("about.opened", { url }), "info");
    } catch (error: any) {
      this.app.message(error?.message ?? String(error), "error");
    }
  }

  private urlAt(line: number): string | undefined {
    const span = this.spans.find((item) => line >= item.start && line <= item.end);
    return span?.url;
  }

  onKey(_ch: string, key: UiKey) {
    switch (key.name) {
      case "escape":
        // This is a top-level section page: go back to the main menu.
        this.app.focusSidebar();
        return;
      case "up":
        this.moveCursor(-1);
        return;
      case "down":
        this.moveCursor(1);
        return;
      case "pageup":
        this.offset -= this.visibleRows();
        this.refresh();
        return;
      case "pagedown":
        this.offset += this.visibleRows();
        this.refresh();
        return;
      case "home":
        this.cursor = 0;
        this.refresh();
        return;
      case "end":
        this.cursor = LINKS.length - 1;
        this.refresh();
        return;
      case "enter":
      case "return":
        this.openUrl(LINKS[this.cursor].url);
        return;
      default:
        return;
    }
  }

  onMouse(row: number, _col: number, action: "click" | "wheelup" | "wheeldown") {
    if (action === "wheelup") {
      this.offset -= 3;
      this.refresh();
      return;
    }
    if (action === "wheeldown") {
      this.offset += 3;
      this.refresh();
      return;
    }
    // The box starts two rows below the view root (below the page header).
    const line = this.offset + (row - 2);
    const url = this.urlAt(line);
    if (!url) return;
    const index = this.offsets.findIndex((span) => line >= span.start && line <= span.end);
    if (index >= 0) this.cursor = index;
    this.refresh();
    this.openUrl(url);
  }
}
