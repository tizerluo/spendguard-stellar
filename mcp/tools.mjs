// 本地 MCP 的三个工具。付款只调用已有客户端的 attempt，由代理密钥签名。
// 报价号只回给调用方，合约接口没有这个字段，不会写上链。

import { StrKey } from "@stellar/stellar-sdk";
import { z } from "zod";

import { expertTx } from "../agent/jobs.mjs";

export const PAY_TOOL = "spendguard_pay";
export const STATUS_TOOL = "spendguard_status";
export const VERIFY_TOOL = "spendguard_verify";

export const TOOL_NAMES = [PAY_TOOL, STATUS_TOOL, VERIFY_TOOL];

/** 金额上限。10^15 最小单位，远小于 i128 的最大值。 */
export const MAX_AMOUNT = 10n ** 15n;

const merchantSchema = z.string().refine(
  (value) => StrKey.isValidEd25519PublicKey(value),
  "商户地址校验失败",
);
const amountSchema = z.string().refine((value) => {
  if (!/^[1-9][0-9]*$/.test(value)) return false;
  try {
    const amount = BigInt(value);
    return amount >= 1n && amount <= MAX_AMOUNT;
  } catch {
    return false;
  }
}, "金额必须是 1 到 10^15 之间的整数");
const memoSchema = z.string().min(1).max(128);
const hashSchema = z.string().regex(/^[0-9a-fA-F]{64}$/);

export const payInputSchema = {
  merchant: merchantSchema.describe("收款商户的 G 地址"),
  amount: amountSchema.describe("支付金额，1 到 10^15 的十进制整数字符串，单位是代币最小单位"),
  memo: memoSchema.describe("报价号。只随工具结果返回，不上链"),
};

export const statusInputSchema = {
  merchants: z.array(merchantSchema).optional().describe("要查询的商户地址。省略时用启动时配置的地址"),
};

export const verifyInputSchema = {
  hintTx: hashSchema.optional().describe("部署或早前付款的交易哈希，用来收窄 getEvents 窗口"),
};

/** 1 是允许，2 是拒绝。其他数字不当成放行。 */
export function outcomeFromDecision(decision) {
  if (Number(decision) === 1) return "Allow";
  if (Number(decision) === 2) return "Deny";
  return "Unknown";
}

/**
 * 从 attempt 的回执里只挑公开字段。
 * 不展开回执上的其他属性，避免把密钥或签名材料带回工具结果。
 */
export function publicPayResult(input, paid) {
  const decision = Number(paid?.event?.decision ?? paid?.decision);
  const reasonRaw = paid?.event?.reason ?? paid?.reason;
  const hash = typeof paid?.hash === "string" ? paid.hash : "";
  return {
    outcome: outcomeFromDecision(decision),
    decision: Number.isFinite(decision) ? decision : null,
    reason: reasonRaw == null ? null : Number(reasonRaw),
    hash,
    link: hash ? expertTx(hash) : "",
    merchant: input.merchant,
    amount: input.amount,
    memo: input.memo,
  };
}

function textResult(value) {
  return { content: [{ type: "text", text: JSON.stringify(value) }] };
}

/** 今日已花。跨日之后剩余额度回到上限，已花按 0 计。 */
export function spentTodayFrom(snapshot) {
  const limit = BigInt(snapshot.dailyLimit);
  const remaining = BigInt(snapshot.remaining);
  const stored = BigInt(snapshot.spent);
  if (remaining === 0n && stored > limit) return stored;
  if (remaining >= limit) return 0n;
  return limit - remaining;
}

export async function payWithAgent(guard, input) {
  const merchant = merchantSchema.parse(input.merchant);
  const amountText = amountSchema.parse(input.amount);
  const memo = memoSchema.parse(input.memo);
  const paid = await guard.attempt(merchant, BigInt(amountText));
  return publicPayResult({ merchant, amount: amountText, memo }, paid);
}

export async function readStatus(guard, merchants) {
  const rows = merchants.filter((row) => row && row.address);
  const snapshot = await guard.snapshot(rows);
  return {
    spentToday: `${spentTodayFrom(snapshot)}`,
    dailyLimit: `${snapshot.dailyLimit}`,
    allowlist: (snapshot.merchants || []).map((row) => ({
      address: row.address,
      allowed: Boolean(row.allowed),
    })),
    chainHead: snapshot.auditHead,
    seq: snapshot.auditSeq,
  };
}

export async function verifyChain(guard, hintTx) {
  let start = 1;
  if (hintTx) {
    const tx = await guard.server.getTransaction(hintTx);
    if (!tx?.ledger) throw new Error("找不到用来定位窗口的交易");
    start = Math.max(1, tx.ledger - 20);
  } else {
    const latest = await guard.server.getLatestLedger();
    start = Math.max(1, latest.sequence - 1_000);
  }
  const chain = await guard.recompute(start);
  return {
    pass: true,
    head: chain.head,
    seq: chain.stored.seq,
  };
}

/** 把三个工具登记到 MCP 服务器。不登记收回、转账或管理函数。 */
export function registerSpendGuardTools(server, { guard, merchants = [], hintTx = "" }) {
  server.registerTool(
    PAY_TOOL,
    {
      description:
        "用代理密钥调用智能账户的 attempt。返回 Allow 或 Deny、reason、交易哈希和 stellar.expert 测试网链接。不能转账、收回或修改预算。报价号不上链。",
      inputSchema: payInputSchema,
    },
    async (input) => textResult(await payWithAgent(guard, input)),
  );
  server.registerTool(
    STATUS_TOOL,
    {
      description: "读取今日已花、每日上限、白名单和哈希链链头。只读，不提交交易。",
      inputSchema: statusInputSchema,
    },
    async (input) => {
      const listed = Array.isArray(input?.merchants) && input.merchants.length > 0
        ? input.merchants.map((address) => ({ address }))
        : merchants;
      return textResult(await readStatus(guard, listed));
    },
  );
  server.registerTool(
    VERIFY_TOOL,
    {
      description: "用 getEvents 重算 Decision 哈希链，并和合约里的链头比较。只读。",
      inputSchema: verifyInputSchema,
    },
    async (input) => textResult(await verifyChain(guard, input?.hintTx || hintTx || "")),
  );
}
