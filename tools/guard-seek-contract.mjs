#!/usr/bin/env node
/**
 * 拖动进度条（seek）契约守卫 —— 防止本轮四连修被改回去。
 *
 * 背景：卡片 `_seek` 曾是 `@input` 逐像素直发 POST（一次拖拽数十个 seek，
 * DLNA 在 TRANSITIONING 窗内乱序/丢弃 → 拖后停住/定位乱跳）；拖拽中 tick 与
 * 轮询覆盖手指值（跟手打架）；设备型 peer 无 reportedAt 导致 2s 轮询必回跳一次；
 * duration 未知时 seek(0)（点哪都回开头）；尾部越界被渲染器拒收。
 *
 * 它们的共同点和 client-link 一样是**静默退化**：不报错，只是拖不动/跳变，
 * 手测易当成"网络卡"，所以在 CI 钉死。只查"函数在不在"不够，要查调用点接线。
 *
 * 追加(2026-09-22):「精度」规则 —— 下发目标必须整秒(最小粒度 1 秒)。
 *   非整秒目标会让服务端 sendspin 子进程按 25ms 帧栅格取帧时与窗口的毫秒基准
 *   错位，陷入纯微任务自旋被 65s 看门狗 SIGKILL(拖完进度条播放静默死掉，
 *   而客户端(下发整秒)一直正常)。
 *
 * 追加(2026-09-23):「跟手可见性」规则 —— 进度小圆点必须按 property 回写。
 *   `value="${prog}"` 是**属性**绑定,属性只写 defaultValue;range 一经用户交互即置位
 *   脏值标志,此后属性写入被忽略 ⇒ 拖动之后小圆点永久冻结,而填充条(内联 style 渐变)
 *   照常前进。真实 Chromium 复现见下方用例 8 注释。属纯静默回归,故入 CI。
 *
 * 用法：node tools/guard-seek-contract.mjs
 * （先 npm run build，dist 同步校验，防止 src 修了 dist 没重建。）
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const srcPath = join(root, "src", "musicflow-remote-card.js");
const distPath = join(root, "dist", "hass-musicflow-card.js");

const src = readFileSync(srcPath, "utf8");
const dist = existsSync(distPath) ? readFileSync(distPath, "utf8") : "";

/** @type {{name: string, why: string, src: boolean, dist: boolean}[]} */
const results = [];

function check(name, why, srcRe, distRe) {
  results.push({
    name,
    why,
    src: srcRe.test(src),
    dist: dist ? (distRe || srcRe).test(dist) : true,
  });
}

function checkAbsent(name, why, srcRe, distRe) {
  results.push({
    name,
    why,
    src: !srcRe.test(src),
    dist: dist ? !(distRe || srcRe).test(dist) : true,
  });
}

function checkFn(name, why, fn) {
  let srcOk = false;
  let distOk = false;
  try {
    ({ src: srcOk, dist: distOk } = fn(src, dist));
  } catch (e) {
    console.log(`      断言执行异常：${e.message}`);
  }
  results.push({ name, why, src: !!srcOk, dist: dist ? !!distOk : true });
}

/** dist 里取某个方法的函数体（方法名保留，压缩后无换行）。 */
function distBody(text, name) {
  // 只认方法定义：前一个字符是 } 或 ;，避免命中 this._name(...) 调用点。
  const esc = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const defRe = new RegExp(`(?:^|[};])${esc}\\(`, "g");
  let at = -1;
  for (const m of text.matchAll(defRe)) at = m.index + m[0].indexOf(name);
  if (at < 0) return "";
  const rest = text.slice(at + name.length + 1);
  // 下一个方法定义：} 后紧跟 _methodName(。
  const next = rest.search(/\}[_A-Za-z][A-Za-z0-9]*\(/);
  return next >= 0 ? rest.slice(0, next + 1) : rest.slice(0, 1200);
}

// 0) 进度条必须已换成自定义轨道 + 圆点，不能再是原生 range（原生 range 的轨道点击
//    由浏览器直接改值，无法在 input 回调里区分「点轨道」和「拖圆点」）。
checkAbsent(
  "进度条不再是原生 input[type=range]",
  "原生 range 的轨道点击由浏览器直接改值 = 点哪跳哪，必须换自定义轨道",
  /<input\s+class="seek"/,
  /<input class="seek"/,
);
check(
  "进度条模板含自定义圆点 .seek-thumb",
  "没有独立圆点元素就无法只让圆点可拖",
  /class="seek-thumb"/,
  /seek-thumb/,
);

// 1) 只有命中圆点才进入拖拽：轨道点击直接 return，不 preventDefault、不 seek。
checkFn(
  "只命中圆点才 arm 拖拽（轨道点击直接 return）",
  "不判命中 = 点轨道也会进入拖拽；这条是「禁止点击跳转」的核心",
  (srcText, distText) => {
    const srcFn = srcText.match(/_seekPointerDown\(e\)\s*\{[\s\S]*?\n  \}/);
    const dFn = distBody(distText, "_seekPointerDown");
    const src = !!srcFn
      && /if\s*\(!this\._seekThumbHit\(e,\s*rect,\s*prog\)\)\s*return;/.test(srcFn[0])
      && /this\._ui\.seekDragging\s*=\s*true/.test(srcFn[0])
      && !/\.seek\(/.test(srcFn[0]);
    const dist = !!dFn && /_seekThumbHit\(/.test(dFn) && /seekDragging=!0/.test(dFn) && !/\.seek\(/.test(dFn);
    return { src, dist };
  },
);

// 2) 拖动中只做本地预览，不得下发 POST（一次拖拽只能有一条 seek，松手才发）。
checkFn(
  "拖动中不下发 seek（_seekPointerMove 无 _client.seek）",
  "拖动中逐像素 POST = DLNA TRANSITIONING 窗内乱序/丢弃，拖后停住或定位乱跳",
  (srcText, distText) => {
    const srcFn = srcText.match(/_seekPointerMove\(e\)\s*\{[\s\S]*?\n  \}/);
    const dFn = distBody(distText, "_seekPointerMove");
    return {
      src: !!srcFn && !/\.seek\(/.test(srcFn[0]) && /_seekTargetFromPct\(/.test(srcFn[0]),
      dist: !!dFn && !/\.seek\(/.test(dFn) && /_seekTargetFromPct\(/.test(dFn),
    };
  },
);

// 3) 松手才下发：_seekPointerUp 必须调用 _commitSeek；_commitSeek 才是唯一 POST 点。
checkFn(
  "松手（pointerup）才调用 _commitSeek 下发 seek",
  "拖动中不发、松手才发 = 既跟手又不抖动；不接线 = 拖完不跳转",
  (srcText, distText) => {
    const srcUp = srcText.match(/_seekPointerUp\(\)\s*\{[\s\S]*?\n  \}/);
    const dUp = distBody(distText, "_seekPointerUp");
    const srcCommit = srcText.match(/_commitSeek\(t,\s*pct\)\s*\{[\s\S]*?\n  \}/);
    const dCommit = distBody(distText, "_commitSeek");
    return {
      src: !!srcUp && /this\._commitSeek\(/.test(srcUp[0])
        && !!srcCommit && /this\._client\.seek\(/.test(srcCommit[0]),
      dist: !!dUp && /_commitSeek\(/.test(dUp)
        && !!dCommit && /\.seek\(/.test(dCommit),
    };
  },
);

// 4) 拖拽跟手：拖拽中 tick 与轮询不得覆盖手指值（对标 volDragging）。
check(
  "拖拽标志 seekDragging 在按下圆点时置位",
  "无标志 = tick 每 250ms +0.25 把手上的值顶走，滑块跟手抖",
  /this\._ui\.seekDragging\s*=\s*true/,
  /seekDragging=!0/,
);
check(
  "tick 遇 seekDragging 直接返回",
  "只置位不消费 = 等于没修",
  /if\s*\(\s*this\._ui\.seekDragging\s*\)\s*return;/,
  /seekDragging[)]?return|seekDragging\|\|/,
);
check(
  "_applyStatus 遇 seekDragging 跳过位置覆盖",
  "2s 轮询同样会把手指值顶回去",
  /!this\._ui\.seekDragging/,
  /!this\._ui\.seekDragging/,
);

// 5) seek 保护用 MA 因果判定（无固定窗口，2026-09-22 改制）。
check(
  "fetchStale:响应返回前发起的拉取丢弃(设备型 peer 判据)",
  "无此条 = DLNA 拖后,响应前的在途拉取把旧位置写回来",
  /_lastFetchStartedAtMs\s*<\s*this\._seekAckAtMs/,
  /_lastFetchStartedAtMs\s*<\s*\w+\._seekAckAtMs/,
);
check(
  "sampleStale:reportedAt 早于下发时刻的采样丢弃",
  "无此条 = 客户端实例的滞后上报把手指值顶回去",
  /status\.reportedAt\s*<\s*this\._seekIssuedAt/,
  /reportedAt<this\._seekIssuedAt/,
);

// 6) 分母未知时不发 seek（否则点哪都是 seek 0 = 回开头）。
checkFn(
  "duration 未知时返回 null，不发 seek",
  "队列/状态未到就拖 = 无论拖哪都回开头",
  (srcText, distText) => {
    const srcFn = srcText.match(/_seekTargetFromPct\(pct\)\s*\{[\s\S]*?\n  \}/);
    const dFn = distBody(distText, "_seekTargetFromPct");
    const ok = (body) => !!body && /return null/.test(body) && !/\.seek\(/.test(body);
    return { src: ok(srcFn && srcFn[0]), dist: ok(dFn) };
  },
);

// 7) 尾部钳位：目标不得超过 duration - 0.5s（越界被渲染器拒收/跳开头）。
check(
  "seek 目标钳位到 duration - 0.5s",
  "拖到 100% 四舍五入超 duration = DLNA 拒收或跳开头",
  /dur\s*-\s*0\.5/,
  /-\.5>0\?/,
);

// 8) 精度（最小粒度 1 秒，2026-09-22 事故）：下发目标必须整秒。
checkFn(
  "seek 下发目标经整秒对齐(最小粒度 1 秒)",
  "非整秒目标 = 子进程微任务自旋被看门狗强杀(拖完进度条播放静默死掉,手测易当网络卡)",
  (srcText, distText) => {
    const srcFn = srcText.match(/_seekTargetFromPct\(pct\)\s*\{[\s\S]*?\n  \}/);
    const dFn = distBody(distText, "_seekTargetFromPct");
    const src = !!srcFn
      && /function alignSeekSeconds\s*\(/.test(srcText)
      && /SEEK_GRANULARITY_SEC\s*=\s*1\b/.test(srcText)
      && /return alignSeekSeconds\(clamped\)/.test(srcFn[0]);
    const dist = !!dFn && /Math\.max\(0,Math\.floor\(/.test(distText) && /return\s+\w+\(/.test(dFn);
    return { src, dist };
  },
);

// 9) 换歌清 seek 标记：旧目标/窗口属于上一首，新歌开头的正常 0 采样若被旧窗口屏蔽会冻住进度。
check(
  "换歌时清 seek 标记(issued/ack/dragging)",
  "不清 = 新歌开头被旧 seek 窗屏蔽,进度冻住不动",
  /if\s*\(changed\s*&&\s*song\.songId\)\s*\{[^}]*_seekIssuedAt\s*=\s*0/s,
  /_seekIssuedAt=0,this\._seekAckAtMs=0/,
);

// 10) 填充与圆点必须同源：都取 _progressPct()，渲染/回写/拖拽预览不得各算一遍。
checkFn(
  "进度圆点与填充条同源（_syncSeekThumb 同时写 fill/thumb）",
  "两处各算一遍 = 圆点与填充条跑偏（2026-09-23 事故形态）",
  (srcText, distText) => {
    const srcFn = srcText.match(/_syncSeekThumb\(\)\s*\{[\s\S]*?\n  \}/);
    const dFn = distBody(distText, "_syncSeekThumb");
    const rs = srcText.indexOf("\n  render() {");
    const re = srcText.indexOf("\n  _renderOutputs()");
    const renderRegion = rs >= 0 && re > rs ? srcText.slice(rs, re) : "";
    const src = !!srcFn
      && /_progressPct\(\)\s*\{/.test(srcText)
      && !!renderRegion && /const prog = this\._progressPct\(\)/.test(renderRegion)
      && /if\s*\(this\._ui\.seekDragging\)\s*return;/.test(srcFn[0])
      && /\.seek-fill/.test(srcFn[0]) && /\.seek-thumb/.test(srcFn[0])
      && /\.style\.width/.test(srcFn[0]) && /\.style\.left/.test(srcFn[0])
      && /updated\(\)\s*\{[\s\S]*?this\._syncSeekThumb\(\)/.test(srcText);
    const pctUses = (distText.match(/_progressPct/g) || []).length;
    const dist = !!dFn
      && /_progressPct\(/.test(dFn)
      && /\.style\.width/.test(dFn) && /\.style\.left/.test(dFn)
      && /seekDragging/.test(dFn)
      && pctUses >= 3
      && /this\._syncSeekThumb\(\)/.test(distText);
    return { src, dist };
  },
);

let failed = 0;
for (const r of results) {
  const ok = r.src && r.dist;
  if (!ok) failed += 1;
  console.log(
    `${ok ? "PASS" : "FAIL"} [src:${r.src ? "ok" : "MISS"} dist:${r.dist ? "ok" : "MISS"}] ${r.name}`,
  );
  if (!ok) console.log(`      为何重要：${r.why}`);
}
if (failed > 0) {
  console.error(`\n${failed} 条 seek 契约被破坏，禁止合入。`);
  process.exit(1);
}
console.log("\nseek 契约全部成立。");
