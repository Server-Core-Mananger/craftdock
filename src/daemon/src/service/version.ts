import { $t } from "../i18n";
import * as fs from "fs-extra";
import { GlobalVariable } from "@server-core-mananger/craftdock-common";
import logger from "./log";

const PACKAGE_JSON = "package.json";

/**
 * Version baked in at build time (webpack DefinePlugin). The release is a single
 * executable without a package.json next to it, so the runtime fallback would
 * otherwise always report "Unknown".
 */
function buildVersion() {
  return typeof __CRAFTDOCK_VERSION__ === "string" ? __CRAFTDOCK_VERSION__ : "Unknown";
}

export function initVersionManager() {
  try {
    GlobalVariable.set("version", buildVersion());
    if (fs.existsSync(PACKAGE_JSON)) {
      const data: any = JSON.parse(fs.readFileSync(PACKAGE_JSON, { encoding: "utf-8" }));
      if (data.version) {
        GlobalVariable.set("version", data.version);
      }
    }
  } catch (error: any) {
    logger.error($t("TXT_CODE_version.versionDetectErr"), error);
  }
}

export function getVersion() {
  return GlobalVariable.get("version", "Unknown");
}
