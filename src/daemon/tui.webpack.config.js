const path = require("path");
const base = require("./webpack.config.js");

const BUNDLE = process.env.BUNDLE === "1";

/**
 * The TUI only ever renders zh_cn / en_us (see src/tui/lang.ts), so the other
 * ten web-panel language packs are unreachable. Aliasing them to an empty
 * resource keeps ~2.5 MB of translations out of the release bundle; the daemon
 * build keeps all twelve.
 */
const UNUSED_LANGUAGE_PACKS = [
  "zh_TW",
  "ja_JP",
  "es_ES",
  "fr_FR",
  "ru_RU",
  "ko_KR",
  "de_DE",
  "pt_BR",
  "th_TH",
  "tr_TR"
];

const EMPTY_LANGUAGE = path.resolve(__dirname, "webpack/empty-language.json");

/**
 * The TUI has no Docker UI and cannot create Docker instances, while dockerode
 * pulls in grpc-js / protobufjs / ssh2 (~1.6 MB). The stub throws a readable
 * error if a migrated docker-type instance is ever started in TUI mode.
 */
const DOCKER_STUB = path.resolve(__dirname, "webpack/tui-docker-stub.js");

// Exact matches must be registered before the base `@languages` prefix alias,
// otherwise the prefix rule resolves first and the packs are bundled anyway.
const alias = {};
for (const pack of UNUSED_LANGUAGE_PACKS) {
  alias[`@languages/${pack}.json$`] = EMPTY_LANGUAGE;
}
alias["dockerode$"] = DOCKER_STUB;
Object.assign(alias, base.resolve.alias);

/**
 * TUI build: a second entry that reuses the daemon webpack rules (TypeScript,
 * bundle mode, language packs) but emits `production/tui.js`.
 *
 * blessed ships an optional `terminal` widget that requires `term.js` / `pty.js`
 * (not installed). They are only needed by that widget, which the TUI never
 * uses, so they stay external and are never loaded at runtime.
 */
module.exports = {
  ...base,
  entry: "./src/tui/main.ts",
  output: {
    ...base.output,
    filename: "tui.js"
  },
  resolve: {
    ...base.resolve,
    alias
  },
  externals: BUNDLE
    ? [
        ...(Array.isArray(base.externals) ? base.externals : []),
        { "term.js": "commonjs term.js", "pty.js": "commonjs pty.js" }
      ]
    : base.externals
};
