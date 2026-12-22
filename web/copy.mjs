// 页面文案和重算结论。浏览器和 Node 测试共用。
// 这里不签名、不提交，也不读取密钥。

export const DECIMALS = 10_000_000n;

/** 链上最小单位换成 7 位小数的代币数量。 */
export function formatAmount(raw) {
  let value;
  try {
    value = BigInt(raw);
  } catch {
    return "—";
  }
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const whole = abs / DECIMALS;
  const frac = (abs % DECIMALS).toString().padStart(7, "0");
  return `${negative ? "-" : ""}${whole}.${frac}`;
}

/** 白名单为空时固定说“还没有商户”，不要说成网络故障。 */
export function allowlistCopy(merchants) {
  const list = Array.isArray(merchants) ? merchants : [];
  const allowed = list.filter((merchant) => merchant && merchant.allowed);
  if (allowed.length === 0) {
    return { empty: true, text: "还没有商户" };
  }
  return {
    empty: false,
    text: allowed.map((merchant) => merchant.label || merchant.id).join("、"),
  };
}

/**
 * 只有 included 为真且带着哈希，才算入账。
 * 失败时明确说没有新的链上记录。
 */
export function payNotice(body, allowlistEmpty) {
  const missing = "这次没有新的链上记录。上一次成功的哈希还留在页面上。";
  if (!body || body.included !== true || typeof body.hash !== "string" || body.hash.length === 0) {
    return { included: false, text: missing };
  }
  const reason = Number(body.event?.reason);
  const decision = Number(body.decision ?? body.event?.decision);
  if (reason === 4 && allowlistEmpty) {
    return {
      included: true,
      hash: body.hash,
      text: "还没有商户。这一笔已经入账，但是拒绝，代币没有转出。",
    };
  }
  if (reason === 4) {
    return {
      included: true,
      hash: body.hash,
      text: "商户不在白名单。这一笔已经入账，但是拒绝，代币没有转出。",
    };
  }
  if (reason === 5) {
    return {
      included: true,
      hash: body.hash,
      text: "超过当日预算。这一笔已经入账，但是拒绝，代币没有转出。",
    };
  }
  if (decision === 1) {
    return { included: true, hash: body.hash, text: "允许。代币已经转出。" };
  }
  if (decision === 3) {
    return {
      included: true,
      hash: body.hash,
      text: "所有者收回。这一笔不占用代理预算。",
    };
  }
  return { included: true, hash: body.hash, text: "交易已经入账。" };
}

/** 失败时留住上一笔成功的哈希。 */
export function nextHash(previous, notice) {
  if (notice && notice.included && notice.hash) return notice.hash;
  return previous || "";
}

/**
 * 用浏览器算出的哈希核对链。
 * 对不上，或根本没拿到事件，都是不通过，不显示通过。
 */
export function recomputeVerdict({ storedSeq, storedHead, events }) {
  const seq = Number(storedSeq);
  const rows = Array.isArray(events) ? events : [];
  if (seq === 0 && rows.length === 0) {
    return { ok: true, fresh: true, text: "还没有 Decision 记录" };
  }
  if (!Number.isInteger(seq) || seq < 0 || rows.length !== seq) {
    return { ok: false, fresh: false, text: "重算不通过" };
  }
  let previous = "0".repeat(64);
  for (const row of rows) {
    if (!row || row.prevHash !== previous || typeof row.hash !== "string" || row.hash.length !== 64) {
      return { ok: false, fresh: false, text: "重算不通过" };
    }
    previous = row.hash;
  }
  if (previous !== storedHead) {
    return { ok: false, fresh: false, text: "重算不通过" };
  }
  return { ok: true, fresh: false, text: "重算通过" };
}

/** 三个支付按钮的顺序。后一笔要等前一笔入账。 */
export const PAY_ORDER = ["s1", "s2", "s3"];

/**
 * 已入账的场景名。收回不占 S1、S2、S3 的顺序。
 * 每一笔入账后对应按钮锁住，不能再点。收回要等 S1 入账。S2 等 S1，S3 等 S2。
 */
export function sceneUnlocked(scene, landed) {
  const done = new Set(Array.isArray(landed) ? landed : []);
  if (scene === "recover") return done.has("s1");
  const index = PAY_ORDER.indexOf(scene);
  if (index < 0) return false;
  // 已经入账的场景不再开放，避免重复提交同一笔。
  if (done.has(scene)) return false;
  if (index === 0) return true;
  return done.has(PAY_ORDER[index - 1]);
}

/**
 * 链上事件按出现顺序对应 S1、S2、S3。
 * 所有者收回（decision 3）不占这三个位置。
 */
export function scenesFromEvents(events) {
  let index = 0;
  return (Array.isArray(events) ? events : []).map((row) => {
    if (Number(row?.decision) === 3) return "";
    if (index >= PAY_ORDER.length) return "";
    const scene = PAY_ORDER[index];
    index += 1;
    return scene;
  });
}

/** 链头的前 8 字节，用 16 个十六进制字符表示。 */
export function headPreview(hex) {
  if (typeof hex !== "string" || hex.length < 16) return "—";
  return hex.slice(0, 16);
}
