// ==================== 播放目标元数据(HA 卡片) ====================
//
// 对齐服务端 `/rest/api/v1/peers` 每行的 `meta`
// (契约见主仓 docs/renderer-plugin-migration-plan.md §20.6.1 / §20.9)。
//
// 卡片只认服务端下发的 meta:标签、图标、排序、可遥控、可组队全部来自它,
// 不再按 `kind` 枚举协议。卡片是 HACS 独立分发、可连任意版本服务端,因此本文件
// 保留**唯一一张** fallback 表(旧服务端无 meta 时按 kind 落表)。新增协议必须由
// 服务端下发;其它文件禁止再补协议分支 —— `tools/guard-target-meta.mjs` 会拦。

const FALLBACK = {
  local: { labelKey: "playerTarget.local", icon: "Speaker", order: 0, remote: true, canGroup: false },
  group: { labelKey: "playerTarget.group", icon: "Box", order: 10, remote: true, canGroup: false },
  dlna: { labelKey: "playerTarget.dlna", icon: "Monitor", order: 20, remote: true, canGroup: false },
  airplay: { labelKey: "playerTarget.airplay", icon: "Airplay", order: 30, remote: true, canGroup: true },
  sendspin: { labelKey: "playerTarget.sendspin", icon: "Speaker", order: 40, remote: true, canGroup: true },
};

function genericMeta(kind) {
  return {
    protocol: kind || "unknown",
    labelKey: "playerTarget.generic",
    icon: "Speaker",
    order: 1000,
    // 未知 kind 且无 meta:多半是脏数据/拼写错误,按「不可控」处理(保持既有行为)。
    // 新协议一定由新服务端随 meta 下发,不会被这里挡住。
    remote: false,
    canGroup: false,
  };
}

/** 旧服务端无 meta 时从 kind / peerId 前缀推导(prefix 只在本文件出现)。 */
function kindOf(p) {
  if (p && typeof p.kind === "string" && p.kind) return p.kind;
  const pid = String((p && p.peerId) || "");
  const i = pid.indexOf(":");
  return i > 0 ? pid.slice(0, i) : "";
}

/** 解析播放目标元数据:优先服务端 meta,缺失时走唯一 fallback 表。 */
export function resolvePeerTargetMeta(p) {
  const m = p && p.meta;
  if (m && typeof m === "object" && typeof m.protocol === "string" && typeof m.labelKey === "string") {
    return {
      protocol: m.protocol,
      labelKey: m.labelKey,
      icon: typeof m.icon === "string" && m.icon ? m.icon : "Speaker",
      order: Number.isFinite(m.order) ? m.order : 1000,
      remote: m.remote !== false,
      canGroup: m.canGroup === true,
    };
  }
  const kind = kindOf(p);
  return FALLBACK[kind] || genericMeta(kind);
}

export function peerTargetLabelKey(p) {
  return resolvePeerTargetMeta(p).labelKey;
}

/** 本机实例(含同账号其它端)= 结构性身份,不参与协议判断。 */
export function isLocalTarget(p) {
  return peerTargetLabelKey(p) === "playerTarget.local";
}

/** 群组 = 结构型容器(点它进群组管理模式)。 */
export function isGroupTarget(p) {
  return peerTargetLabelKey(p) === "playerTarget.group";
}

/** 展示序类别权重 = meta.order(本机 0 < 群组 10 < 设备协议 20/30/40)。 */
export function peerTargetRank(p) {
  return resolvePeerTargetMeta(p).order;
}

/** 能否被卡片遥控。Web 端不出声,不是遥控目标(结构性排除)。 */
export function isControllableTarget(p) {
  if (!p) return false;
  if (isLocalTarget(p)) return p.platform !== "web";
  return resolvePeerTargetMeta(p).remote;
}

/** 能否加入群组(由服务端 meta.canGroup 决定)。 */
export function canJoinTargetGroup(p) {
  return !!p && resolvePeerTargetMeta(p).canGroup;
}

/**
 * 卡片图标名。卡片图标集里只有 smartphone / monitor / speaker 三种:
 * 本机按平台区分,其余设备统一 speaker;判定仍先读 meta.icon 再落图标集。
 */
export function peerTargetCardIcon(p) {
  if (isLocalTarget(p)) return p.platform === "windows" ? "monitor" : "smartphone";
  const icon = resolvePeerTargetMeta(p).icon;
  if (icon === "Smartphone") return "smartphone";
  if (icon === "Monitor") return "speaker";
  return "speaker";
}

export const _TARGET_META_FALLBACK = FALLBACK;
