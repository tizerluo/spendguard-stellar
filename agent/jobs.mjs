// 规则表。没有模型，也没有自然语言判断。
// 三笔金额和演示脚本的 S1、S2、S3 相同：先 0.4，再 0.7，再向名单外付 0.1。

export const WITHIN_AMOUNT = 4_000_000n;
export const OVER_AMOUNT = 7_000_000n;
export const OTHER_AMOUNT = 1_000_000n;

export const JOBS = [
  {
    id: "within-budget",
    title: "限额内",
    merchantKey: "A",
    amount: WITHIN_AMOUNT,
    expectDecision: 1,
    expectReason: 0,
    expectHttp: 200,
    payload: { source: "local-mock", item: "限额内报价" },
  },
  {
    id: "over-budget",
    title: "超出当日预算",
    merchantKey: "A",
    amount: OVER_AMOUNT,
    expectDecision: 2,
    expectReason: 5,
    expectHttp: 402,
    payload: { source: "local-mock", item: "超预算报价" },
  },
  {
    id: "not-allowlisted",
    title: "商户不在白名单",
    merchantKey: "B",
    amount: OTHER_AMOUNT,
    expectDecision: 2,
    expectReason: 4,
    expectHttp: 402,
    payload: { source: "local-mock", item: "名单外报价" },
  },
];

/** 测试网交易在 stellar.expert 上的地址。 */
export function expertTx(hash) {
  return `https://stellar.expert/explorer/testnet/tx/${hash}`;
}

/** 测试网合约在 stellar.expert 上的地址。 */
export function expertContract(id) {
  return `https://stellar.expert/explorer/testnet/contract/${id}`;
}

/** 已提交的记录不能被当场命令改写。 */
export function assertAgentRecordPath(recordPath) {
  const normalized = String(recordPath || "").replaceAll("\\", "/");
  if (normalized.endsWith("/agent-demo.json") || normalized === "agent-demo.json") {
    throw new Error("不能写入已提交的 testnet/agent-demo.json");
  }
}
