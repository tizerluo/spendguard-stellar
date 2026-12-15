// 代理必须对每一笔报价调用 attempt。不连测试网。
import assert from "node:assert/strict";
import test from "node:test";

import { assertAgentRecordPath, expertContract, expertTx, JOBS } from "./jobs.mjs";
import { startMerchant } from "./merchant.mjs";
import { runJobs } from "./pay.mjs";

const merchants = {
  A: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
  B: "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
};

const POLICY = "CCO2FN7JRMOWI5S65KPF6P3NPNOXVNTKU6YAPBP5IMMO4DKHFXBADU2X";
const ACCOUNT = "CCBOFQSHO6MIM2UAMN5ZQT4JSIJFI7QUJTGKULW7ARX5ZQAYZFRXW72U";

test("链接指向测试网浏览器", () => {
  assert.equal(
    expertTx("ab".repeat(32)),
    `https://stellar.expert/explorer/testnet/tx/${"ab".repeat(32)}`,
  );
  assert.equal(
    expertContract("CAIC43SJOA7NPONS4OXPBVTFVGUOI5ZTCYS723ZCTKNLBFYQBNCP6EN5"),
    "https://stellar.expert/explorer/testnet/contract/CAIC43SJOA7NPONS4OXPBVTFVGUOI5ZTCYS723ZCTKNLBFYQBNCP6EN5",
  );
});

test("不能写入已提交的代理记录", () => {
  assert.throws(() => assertAgentRecordPath("testnet/agent-demo.json"), /不能写入/);
  assert.doesNotThrow(() => assertAgentRecordPath("testnet/agent-live.json"));
});

test("三笔都走 attempt，拒绝也提交，并且不直接转账", async () => {
  const attempts = [];
  const guard = {
    attempt: async (merchant, amount) => {
      attempts.push({ merchant, amount });
      const index = attempts.length;
      const job = JOBS[index - 1];
      return {
        hash: index.toString(16).padStart(2, "0").repeat(32).slice(0, 64),
        ledger: 10 + index,
        decision: job.expectDecision,
        event: { reason: job.expectReason },
      };
    },
    transfer: async () => {
      throw new Error("代理不能直接转账");
    },
    mint: async () => {
      throw new Error("代理不能铸造");
    },
    recover: async () => {
      throw new Error("代理不能收回");
    },
  };
  const server = await startMerchant({
    port: 0,
    jobs: JOBS,
    merchants,
    accountId: ACCOUNT,
    policyId: POLICY,
    lookup: async (hash) => {
      const index = attempts.findIndex((row, i) => {
        const made = (i + 1).toString(16).padStart(2, "0").repeat(32).slice(0, 64);
        return made === hash;
      });
      const job = JOBS[index];
      return {
        included: true,
        hash,
        decision: job.expectDecision,
        reason: job.expectReason,
        merchant: merchants[job.merchantKey],
        amount: `${job.amount}`,
        policyOk: true,
        topicOk: true,
        policyId: POLICY,
        account: ACCOUNT,
      };
    },
  });
  const { port } = server.address();
  try {
    const cases = await runJobs({
      guard,
      baseUrl: `http://127.0.0.1:${port}`,
      jobs: JOBS,
      merchants,
    });
    assert.equal(attempts.length, 3);
    assert.equal(attempts[0].merchant, merchants.A);
    assert.equal(attempts[0].amount, 4_000_000n);
    assert.equal(attempts[1].amount, 7_000_000n);
    assert.equal(attempts[2].merchant, merchants.B);
    assert.equal(cases[0].httpStatus, 200);
    assert.equal(cases[0].api.data.item, "限额内报价");
    assert.equal(cases[1].httpStatus, 402);
    assert.equal(cases[1].api.data, null);
    assert.equal(cases[1].decision, 2);
    assert.equal(cases[2].httpStatus, 402);
    assert.equal(cases[2].reason, 4);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
