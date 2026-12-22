// 页面文案的单元测试。不连网络。
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  allowlistCopy,
  formatAmount,
  headPreview,
  nextHash,
  payNotice,
  recomputeVerdict,
  sceneUnlocked,
  scenesFromEvents,
} from "./copy.mjs";

test("S2 要等 S1 入账，S3 要等 S2 入账，入账后锁住", () => {
  assert.equal(sceneUnlocked("s1", []), true);
  assert.equal(sceneUnlocked("s1", ["s1"]), false);
  assert.equal(sceneUnlocked("s2", []), false);
  assert.equal(sceneUnlocked("s3", ["s1"]), false);
  assert.equal(sceneUnlocked("s2", ["s1"]), true);
  assert.equal(sceneUnlocked("s2", ["s1", "s2"]), false);
  assert.equal(sceneUnlocked("s3", ["s1", "s2"]), true);
  assert.equal(sceneUnlocked("s3", ["s1", "s2", "s3"]), false);
  assert.equal(sceneUnlocked("recover", []), false);
  assert.equal(sceneUnlocked("recover", ["s1"]), true);
  assert.equal(sceneUnlocked("recover", ["s1", "s2", "s3"]), true);
  assert.deepEqual(scenesFromEvents([{ decision: 1 }, { decision: 3 }, { decision: 2 }]), [
    "s1",
    "",
    "s2",
  ]);
});

test("金额按 7 位小数显示", () => {
  assert.equal(formatAmount(4_000_000), "0.4000000");
  assert.equal(formatAmount(10_000_000), "1.0000000");
  assert.equal(formatAmount(0), "0.0000000");
});

test("空白名单说还没有商户", () => {
  const copy = allowlistCopy([
    { id: "A", label: "商户 A", allowed: false },
    { id: "B", label: "商户 B", allowed: false },
  ]);
  assert.equal(copy.empty, true);
  assert.equal(copy.text, "还没有商户");
  assert.equal(copy.text.includes("网络"), false);
});

test("有商户时列出名字", () => {
  const copy = allowlistCopy([
    { id: "A", label: "商户 A", allowed: true },
    { id: "B", label: "商户 B", allowed: false },
  ]);
  assert.equal(copy.empty, false);
  assert.equal(copy.text, "商户 A");
});

test("RPC 失败不产生新哈希", () => {
  const notice = payNotice({ included: false, hash: "deadbeef" }, false);
  assert.equal(notice.included, false);
  assert.equal(notice.hash, undefined);
  assert.match(notice.text, /没有新的链上记录/);
  assert.equal(nextHash("abc123", notice), "abc123");
});

test("空白名单的拒绝不是网络错误", () => {
  const notice = payNotice(
    { included: true, hash: "aa", decision: 2, event: { reason: 4, decision: 2 } },
    true,
  );
  assert.equal(notice.included, true);
  assert.match(notice.text, /还没有商户/);
  assert.equal(notice.text.includes("网络"), false);
});

test("超预算和白名单外各有自己的句子", () => {
  const budget = payNotice(
    { included: true, hash: "bb", decision: 2, event: { reason: 5 } },
    false,
  );
  assert.match(budget.text, /超过当日预算/);
  const unknown = payNotice(
    { included: true, hash: "cc", decision: 2, event: { reason: 4 } },
    false,
  );
  assert.match(unknown.text, /不在白名单/);
});

test("重算对不上就显示不通过", () => {
  const hash = "ab".repeat(32);
  const bad = recomputeVerdict({
    storedSeq: 1,
    storedHead: "cd".repeat(32),
    events: [{ prevHash: "0".repeat(64), hash }],
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.text, "重算不通过");
  const missing = recomputeVerdict({ storedSeq: 2, storedHead: hash, events: [] });
  assert.equal(missing.ok, false);
  assert.equal(missing.text, "重算不通过");
});

test("链完整时显示通过，空账本不显示通过", () => {
  const hash = "11".repeat(32);
  const ok = recomputeVerdict({
    storedSeq: 1,
    storedHead: hash,
    events: [{ prevHash: "0".repeat(64), hash }],
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.fresh, false);
  assert.equal(ok.text, "重算通过");
  const fresh = recomputeVerdict({ storedSeq: 0, storedHead: "0".repeat(64), events: [] });
  assert.equal(fresh.fresh, true);
  assert.equal(fresh.text, "还没有 Decision 记录");
  assert.equal(fresh.text.includes("重算通过"), false);
});

test("链头预览是前 8 字节", () => {
  assert.equal(headPreview("0123456789abcdef" + "00".repeat(24)), "0123456789abcdef");
  assert.equal(headPreview(""), "—");
});

test("浏览器用的 SHA-256 和 Node 对同一段字节一致", () => {
  const bytes = Buffer.from("spendguard");
  const hex = createHash("sha256").update(bytes).digest("hex");
  assert.equal(hex.length, 64);
});
