#!/usr/bin/env node
/**
 * AirSend-DIY upstream-fork self-check & DIY.md generator.
 * Verifies:
 * 1. Every registered hookPoint exists in its upstream file near its anchor with a `DIY hook` marker.
 * 2. `git diff main --name-only` touches NO unregistered upstream files.
 * 3. Every `DIY hook` marker in upstream files is registered in `diy/registry.json`.
 * 4. Upstream contract pins (`upstreamPins`) still hold.
 * 5. All source files under `diy/` obey the <= 500 lines limit.
 */
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";

const ROOT = path.resolve(import.meta.dirname, "..");
const REGISTRY_PATH = path.join(ROOT, "diy", "registry.json");
const DIY_MD_PATH = path.join(ROOT, "DIY.md");
const MAX_DIY_FILE_LINES = 500;

const DIY_OWNED_PREFIXES = [
  "diy/",
  ".ankotti/",
  "docs/architecture.md",
  "docs/TCL-Q95K-PROTOCOL.md",
  "docs/codemap/",
  "docs/memory/",
  "CLAUDE.md",
  "AGENTS.md",
  "DIY.md",
  "README.md",
  "llms.txt",
  "src-tauri/icons/",
];

const registry = JSON.parse(fs.readFileSync(REGISTRY_PATH, "utf8"));
const errors = [];

function fail(msg) {
  errors.push(msg);
}

// 1. Check registered hook points
const registeredUpstreamFiles = new Set();
for (const hp of registry.hookPoints) {
  registeredUpstreamFiles.add(hp.file);
  const full = path.join(ROOT, hp.file);
  if (!fs.existsSync(full)) {
    fail(`[hookPoint] Missing upstream file: ${hp.file} (${hp.purpose})`);
    continue;
  }
  const content = fs.readFileSync(full, "utf8");
  if (!content.includes(hp.anchor)) {
    fail(`[hookPoint] Anchor "${hp.anchor}" vanished in ${hp.file} (${hp.purpose})`);
    continue;
  }
  const hookLines = content
    .split(/\r?\n/)
    .filter((line) => line.includes("DIY hook") && line.includes(hp.hook));
  if (hookLines.length === 0) {
    fail(`[hookPoint] Missing single-line DIY hook "${hp.hook}" in ${hp.file} near "${hp.anchor}" (${hp.purpose})`);
  }
}

for (const oc of registry.otherChanges) {
  registeredUpstreamFiles.add(oc.file);
  const full = path.join(ROOT, oc.file);
  if (!fs.existsSync(full)) {
    fail(`[otherChanges] Missing file: ${oc.file} (${oc.what})`);
  }
}

// 2. Check upstream contract pins
for (const pin of registry.upstreamPins) {
  const full = path.join(ROOT, pin.file);
  if (!fs.existsSync(full)) {
    fail(`[upstreamPin] Missing file: ${pin.file} (needed by ${pin.consumer})`);
    continue;
  }
  const content = fs.readFileSync(full, "utf8");
  if (!content.includes(pin.fragment)) {
    fail(`[upstreamPin] Contract "${pin.fragment}" broken in ${pin.file} (needed by ${pin.consumer})`);
  }
}

// 3. Check git diff against upstreamBranch (main) for unregistered file touches & unregistered DIY hook lines
try {
  const branchExists = execSync(`git branch --list ${registry.upstreamBranch}`, {
    cwd: ROOT,
    encoding: "utf8",
  }).trim();
  if (branchExists) {
    const changed = execSync(`git diff ${registry.upstreamBranch} --name-only`, {
      cwd: ROOT,
      encoding: "utf8",
    })
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);

    for (const file of changed) {
      const isOwned = DIY_OWNED_PREFIXES.some((p) => file === p || file.startsWith(p));
      if (!isOwned && !registeredUpstreamFiles.has(file)) {
        fail(`[unregisteredChange] Upstream file "${file}" was modified without an entry in diy/registry.json`);
      }
      if (!isOwned && fs.existsSync(path.join(ROOT, file))) {
        const lines = fs.readFileSync(path.join(ROOT, file), "utf8").split(/\r?\n/);
        lines.forEach((line, idx) => {
          if (line.includes("DIY hook")) {
            const matched = registry.hookPoints.some(
              (hp) => hp.file === file && line.includes(hp.hook)
            );
            if (!matched) {
              fail(`[unregisteredHook] ${file}:${idx + 1} has unregistered DIY hook: ${line.trim()}`);
            }
          }
        });
      }
    }
  }
} catch (err) {
  fail(`[gitDiff] Could not diff against ${registry.upstreamBranch}: ${err.message}`);
}

// 4. Enforce <= 500 lines on all source files under diy/
function walkDiy(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "target" || entry.name === "node_modules" || entry.name === "dist") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkDiy(full);
    } else if (/\.(rs|ts|tsx|mjs|js|css)$/.test(entry.name)) {
      const lineCount = fs.readFileSync(full, "utf8").split(/\r?\n/).length;
      if (lineCount > MAX_DIY_FILE_LINES) {
        const rel = path.relative(ROOT, full).replaceAll("\\", "/");
        fail(`[fileSize] ${rel} has ${lineCount} lines (limit ${MAX_DIY_FILE_LINES})`);
      }
    }
  }
}
walkDiy(path.join(ROOT, "diy"));

// 5. Generate DIY.md if --doc or DIY.md markers exist
function generateTables() {
  const lines = [];
  lines.push("### 特性清单 (`FEATURES`)");
  lines.push("");
  lines.push("| 特性 ID | 功能说明 | 实现模块 | 退役条件 (`RetireWhen`) |");
  lines.push("|---|---|---|---|");
  for (const f of registry.features) {
    lines.push(`| \`${f.id}\` | ${f.title} | ${f.modules.map((m) => `\`${m}\``).join(", ")} | ${f.retireWhen} |`);
  }
  lines.push("");
  lines.push("### 上游单行接入点 (`HOOK_POINTS`)");
  lines.push("");
  lines.push("| 上游文件 | 定位锚点 | 单行 Hook | 所属特性 | 用途 |");
  lines.push("|---|---|---|---|---|");
  for (const hp of registry.hookPoints) {
    lines.push(`| \`${hp.file}\` | \`${hp.anchor}\` | \`${hp.hook}\` | \`${hp.feature}\` | ${hp.purpose} |`);
  }
  lines.push("");
  lines.push("### 其他构建与配置改动 (`OTHER_CHANGES`)");
  lines.push("");
  lines.push("| 上游文件 | 改动内容 | 原因 | 冲突恢复方式 |");
  lines.push("|---|---|---|---|");
  for (const oc of registry.otherChanges) {
    lines.push(`| \`${oc.file}\` | ${oc.what} | ${oc.why} | ${oc.restore} |`);
  }
  return lines.join("\n");
}

if (process.argv.includes("--doc") || !fs.existsSync(DIY_MD_PATH)) {
  const START = "<!-- DIY-CHANGES:START -->";
  const END = "<!-- DIY-CHANGES:END -->";
  const generated = `${START}\n${generateTables()}\n${END}`;
  if (fs.existsSync(DIY_MD_PATH)) {
    const raw = fs.readFileSync(DIY_MD_PATH, "utf8");
    const sIdx = raw.indexOf(START);
    const eIdx = raw.indexOf(END);
    if (sIdx !== -1 && eIdx !== -1 && eIdx > sIdx) {
      const updated = raw.slice(0, sIdx) + generated + raw.slice(eIdx + END.length);
      fs.writeFileSync(DIY_MD_PATH, updated, "utf8");
    }
  }
}

if (errors.length > 0) {
  console.error(`❌ AirSend-DIY self-check failed (${errors.length} issue(s)):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
} else {
  console.log(
    `✅ AirSend-DIY self-check passed (${registry.hookPoints.length} hooks, ${registry.otherChanges.length} config touches, ${registry.features.length} features).`
  );
}
