import fs from "fs-extra";
import path from "path";
import { formatDateTime } from "../format";

export type OpsLevel = "info" | "success" | "error";

const LOG_FILE = () => path.join(process.cwd(), "logs", "operations.log");
const MAX_LINES = 2000;
/** Hard file size cap; the file is rewritten from memory once it is exceeded. */
const MAX_BYTES = 512 * 1024;

class OpsLog {
  private lines: string[] = [];
  private loaded = false;
  /** Approximate on-disk size, tracked here so no statSync is needed per line. */
  private bytes = 0;
  /** Serialises appends and rewrites so a rotation cannot swallow a line. */
  private queue: Promise<void> = Promise.resolve();

  init() {
    if (this.loaded) return;
    this.loaded = true;
    try {
      const file = LOG_FILE();
      if (fs.existsSync(file)) {
        const text = fs.readFileSync(file, "utf-8");
        this.lines = text.split("\n").filter(Boolean).slice(-MAX_LINES);
        this.bytes = Buffer.byteLength(text, "utf-8");
      }
    } catch (error) {
      this.lines = [];
    }
  }

  add(action: string, target = "", level: OpsLevel = "info") {
    this.init();
    const line = `[${formatDateTime(Date.now())}] [${level.toUpperCase()}] ${action}${
      target ? ` | ${target}` : ""
    }`;
    this.lines.push(line);
    if (this.lines.length > MAX_LINES) this.lines.splice(0, this.lines.length - MAX_LINES);
    this.bytes += Buffer.byteLength(line, "utf-8") + 1;

    // The TUI renders on the same event loop, so the file is never touched
    // synchronously here: a slow disk would freeze the whole interface.
    this.enqueue(async () => {
      const file = LOG_FILE();
      await fs.ensureDir(path.dirname(file));
      await fs.appendFile(file, line + "\n", { encoding: "utf-8" });
    });

    if (this.bytes > MAX_BYTES) {
      // Rewrite the capped ring once the file grows too large.
      this.enqueue(async () => {
        const file = LOG_FILE();
        const text = this.lines.join("\n") + "\n";
        await fs.writeFile(file, text, "utf-8");
        this.bytes = Buffer.byteLength(text, "utf-8");
      });
    }
  }

  getLines(): string[] {
    this.init();
    return this.lines;
  }

  private enqueue(task: () => Promise<void>) {
    this.queue = this.queue.then(task).catch(() => undefined);
  }
}

export const opsLog = new OpsLog();
