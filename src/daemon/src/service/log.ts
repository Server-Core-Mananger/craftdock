import fs from "fs-extra";
import * as log4js from "log4js";
import path from "path";
import { systemInfo } from "@server-core-mananger/craftdock-common";
import { $t } from "../i18n";

const LOG_DIR = "logs";
const LOG_FILE_PATH = "logs/current.log";
const LOG_SYS_INFO_FILE_PATH = "logs/sysinfo.log";
/** Rotated logs older than this are pruned; keeps long-running hosts clean. */
const LOG_KEEP_DAYS = 14;
const LOG_PRUNE_INTERVAL = 1000 * 60 * 60 * 6;

const pad = (value: number) => String(value).padStart(2, "0");

const time = new Date();
const timeString =
  `${time.getFullYear()}-${pad(time.getMonth() + 1)}-${pad(time.getDate())}` +
  `_${pad(time.getHours())}-${pad(time.getMinutes())}-${pad(time.getSeconds())}`;

fs.mkdirsSync(LOG_DIR);

if (fs.existsSync(LOG_FILE_PATH)) {
  fs.renameSync(LOG_FILE_PATH, path.join(LOG_DIR, `${timeString}.log`));
}

if (fs.existsSync(LOG_SYS_INFO_FILE_PATH)) {
  fs.renameSync(LOG_SYS_INFO_FILE_PATH, path.join(LOG_DIR, `sysinfo_${timeString}.log`));
}

/** Remove rotated log files that are past the retention window. */
function pruneLogs() {
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(LOG_DIR);
  } catch (error) {
    return;
  }
  const active = new Set([path.normalize(LOG_FILE_PATH), path.normalize(LOG_SYS_INFO_FILE_PATH)]);
  const cutoff = Date.now() - LOG_KEEP_DAYS * 24 * 60 * 60 * 1000;
  for (const name of entries) {
    if (!/\.log(\.\d{4}-\d{2}-\d{2})?$/i.test(name)) continue;
    const file = path.join(LOG_DIR, name);
    if (active.has(path.normalize(file))) continue;
    try {
      if (fs.statSync(file).mtimeMs < cutoff) fs.removeSync(file);
    } catch (error) {
      // the file may vanish between readdir and stat
    }
  }
}

pruneLogs();
// A daemon can run for months, so prune again periodically instead of only at
// startup: the appenders rotate daily but never delete anything themselves.
setInterval(pruneLogs, LOG_PRUNE_INTERVAL).unref?.();

log4js.configure({
  appenders: {
    out: {
      type: "stdout",
      layout: {
        type: "pattern",
        pattern: "[%d{MM/dd hh:mm:ss}] [%[%p%]] %m"
      }
    },
    app: {
      // dateFile keeps one file per day (current.log -> current.log.YYYY-MM-DD),
      // so a process that never restarts still cannot grow a single log forever.
      type: "dateFile",
      filename: LOG_FILE_PATH,
      pattern: ".yyyy-MM-dd",
      alwaysIncludePattern: false,
      layout: {
        type: "pattern",
        pattern: "[%d{MM/dd hh:mm:ss}] [%p] %m"
      }
    },
    sys: {
      type: "dateFile",
      filename: LOG_SYS_INFO_FILE_PATH,
      pattern: ".yyyy-MM-dd",
      alwaysIncludePattern: false,
      layout: {
        type: "pattern",
        pattern: "[%d{MM/dd hh:mm:ss}] [%p] %m"
      }
    }
  },
  categories: {
    default: {
      // The TUI owns the terminal: any console output would overwrite the
      // blessed screen, so logs go to file only.
      appenders: process.env.MCSM_TUI === "1" ? ["app"] : ["out", "app"],
      level: "info"
    },
    sysinfo: {
      appenders: ["sys"],
      level: "info"
    }
  }
});

const logger = log4js.getLogger("default");
const loggerSysInfo = log4js.getLogger("sysinfo");
function toInt(v: number) {
  return parseInt(String(v));
}

function systemInfoReport() {
  const MB_SIZE = 1024 * 1024;
  const info = systemInfo();

  const self = process.memoryUsage();
  const sysInfo =
    `MEM: ${toInt((info.totalmem - info.freemem) / MB_SIZE)}MB/${toInt(
      info.totalmem / MB_SIZE
    )}MB` + ` CPU: ${toInt(info.cpuUsage * 100)}%`;
  const selfInfo = `Heap: ${toInt(self.heapUsed / MB_SIZE)}MB/${toInt(self.heapTotal / MB_SIZE)}MB`;
  const selfInfo2 = `RSS: ${toInt(self.rss / MB_SIZE)}MB`;
  const logTip = $t("TXT_CODE_app.sysinfo");
  loggerSysInfo.info([`[${logTip}]`, sysInfo, selfInfo, selfInfo2].join(" "));
}

setInterval(systemInfoReport, 1000 * 5);

export default logger;
