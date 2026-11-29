#!/usr/bin/env node
// ==================== C2 守卫:HA 卡片协议字面量 ====================
//
// 目标(§20.9.5 CMT-4):卡片 UI 不允许再出现 'dlna' / 'airplay' / 'sendspin'
// 这类协议字面量 —— 标签、图标、排序、可组队、可遥控全部读服务端 `meta`
// (src/peer-target-meta.js 是唯一解析/兜底入口)。
//
// 扫描范围:`src/**/*.js`(排除 `src/peer-target-meta.js` 这个唯一 fallback 文件)。
// 结构性 `kind === "group"` / `kind === "local"` 允许保留(容器/身份,不是协议)。
//
// 负例:`node tools/guard-target-meta.mjs --negtest` 会临时造一个含 'airplay'
// 的 fixture 目录并断言扫描器判红;真实仓库仍须判绿,否则整体失败。
import { readFileSync, readdirSync, statSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join, dirname, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const ALLOWED = "src/peer-target-meta.js";
const PROTOCOL_LITERAL = /(['"])(airplay|dlna|sendspin)\1/;
const COMMENT = /(^\s*\/\/.*$)|(^\s*\*.*$)|(^\s*\/\*[\s\S]*?\*\/)/gm;

function listJs(dir) {
  const out = [];
  let entries = [];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const name of entries) {
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...listJs(full));
    else if (name.endsWith(".js")) out.push(full);
  }
  return out;
}

export function scan(root) {
  const violations = [];
  for (const file of listJs(join(root, "src"))) {
    const rel = relative(root, file).split("\\").join("/");
    if (rel === ALLOWED) continue;
    const text = readFileSync(file, "utf8").replace(COMMENT, "");
    text.split(/\r?\n/).forEach((line, i) => {
      if (PROTOCOL_LITERAL.test(line)) violations.push(`${rel}:${i + 1}: ${line.trim()}`);
    });
  }
  return violations;
}

function report(violations, label) {
  if (violations.length === 0) {
    console.log(`[guard-target-meta] ${label}: PASS`);
    return true;
  }
  console.error(`[guard-target-meta] ${label}: FAIL —— 发现协议字面量,请改读 meta:`);
  for (const v of violations) console.error(`  - ${v}`);
  return false;
}

if (process.argv.includes("--negtest")) {
  const dir = mkdtempSync(join(tmpdir(), "mf-card-neg-"));
  let negOk = false;
  try {
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "bad.js"), "const bad = 'airplay';\n");
    writeFileSync(join(dir, "src", "peer-target-meta.js"), "const ok = 'airplay'; // 白名单\n");
    const neg = scan(dir);
    // 只应命中 bad.js;白名单文件里的字面量不能算违规。
    negOk = neg.length === 1 && neg[0].includes("bad.js");
    console.log(
      negOk
        ? "[guard-target-meta] 负例(应判红 + 白名单放行): PASS"
        : "[guard-target-meta] 负例: FAIL —— 扫描器漏报或白名单失效",
    );
    for (const v of neg) console.log(`  - ${v}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const real = report(scan(REPO), "真实仓库(应判绿)");
  process.exit(negOk && real ? 0 : 1);
}

process.exit(report(scan(REPO), "HA 卡片") ? 0 : 1);
