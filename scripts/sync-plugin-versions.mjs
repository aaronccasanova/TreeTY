#!/usr/bin/env node

import * as fs from "node:fs";
import * as url from "node:url";

for (const plugin of ["codex", "claude"]) {
  const packageFilePath = url.fileURLToPath(new URL(`../packages/${plugin}/package.json`, import.meta.url));
  const pluginFilePath = url.fileURLToPath(new URL(`../packages/${plugin}/.${plugin}-plugin/plugin.json`, import.meta.url));
  const packageConfig = readJsonFile(packageFilePath);
  const pluginConfig = readJsonFile(pluginFilePath);

  if (typeof packageConfig.version !== "string") throw new Error(`Missing version in ${packageFilePath}.`);
  if (pluginConfig.version === packageConfig.version) continue;

  pluginConfig.version = packageConfig.version;
  fs.writeFileSync(pluginFilePath, `${JSON.stringify(pluginConfig, null, 2)}\n`);
}

function readJsonFile(jsonFilePath) {
  return JSON.parse(fs.readFileSync(jsonFilePath, "utf8"));
}
