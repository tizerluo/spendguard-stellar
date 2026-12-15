// 本地商户的判定。不连测试网。
import assert from "node:assert/strict";
import test from "node:test";

import { Address, StrKey, nativeToScVal, xdr } from "@stellar/stellar-sdk";

import { decisionFrom, paymentFromTx, readSpendGuardDecision } from "../client/spendguard.mjs";
import { fulfill, startMerchant } from "./merchant.mjs";
import { JOBS } from "./jobs.mjs";

const merchants = {
  A: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
  B: "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
};

const POLICY = "CCO2FN7JRMOWI5S65KPF6P3NPNOXVNTKU6YAPBP5IMMO4DKHFXBADU2X";
const ACCOUNT = "CCBOFQSHO6MIM2UAMN5ZQT4JSIJFI7QUJTGKULW7ARX5ZQAYZFRXW72U";
const FOREIGN = "CAIC43SJOA7NPONS4OXPBVTFVGUOI5ZTCYS723ZCTKNLBFYQBNCP6EN5";

const allow = {
  included: true,
  hash: "ab".repeat(32),
  decision: 1,
  reason: 0,
  merchant: merchants.A,
  amount: "4000000",
  policyOk: true,
  topicOk: true,
  policyId: POLICY,
  account: ACCOUNT,
};

function quoteFor(merchant, amount, payload) {
  return {
    merchant,
    amount,
    payload,
    policy: POLICY,
    account: ACCOUNT,
  };
}

test("限额内的允许返回数据", () => {
  const quote = quoteFor(merchants.A, 4_000_000n, { item: "限额内报价" });
  const outcome = fulfill(quote, allow);
  assert.equal(outcome.status, 200);
  assert.equal(outcome.body.paid, true);
  assert.equal(outcome.body.data.item, "限额内报价");
});

test("链上拒绝时返回 402 且没有数据", () => {
  const quote = quoteFor(merchants.A, 7_000_000n, { item: "超预算报价" });
  const outcome = fulfill(quote, {
    ...allow,
    hash: "cd".repeat(32),
    decision: 2,
    reason: 5,
    amount: "7000000",
  });
  assert.equal(outcome.status, 402);
  assert.equal(outcome.body.paid, false);
  assert.equal(outcome.body.data, null);
  assert.equal(outcome.body.reason, 5);
});

test("名单外商户的拒绝也是 402", () => {
  const quote = quoteFor(merchants.B, 1_000_000n, { item: "名单外报价" });
  const outcome = fulfill(quote, {
    included: true,
    hash: "ef".repeat(32),
    decision: 2,
    reason: 4,
    merchant: merchants.B,
    amount: "1000000",
    policyOk: true,
    topicOk: true,
    policyId: POLICY,
    account: ACCOUNT,
  });
  assert.equal(outcome.status, 402);
  assert.equal(outcome.body.data, null);
});

test("允许但商户对不上时不返回数据", () => {
  const quote = quoteFor(merchants.B, 4_000_000n, { item: "不该看到" });
  const outcome = fulfill(quote, allow);
  assert.equal(outcome.status, 402);
  assert.equal(outcome.body.data, null);
});

test("接口只认 lookup，不认请求里自报的决策", async () => {
  const seen = [];
  const server = await startMerchant({
    port: 0,
    jobs: JOBS,
    merchants,
    accountId: ACCOUNT,
    policyId: POLICY,
    lookup: async (hash) => {
      seen.push(hash);
      return {
        included: true,
        hash,
        decision: 2,
        reason: 5,
        merchant: merchants.A,
        amount: "7000000",
        policyOk: true,
        topicOk: true,
        policyId: POLICY,
        account: ACCOUNT,
      };
    },
  });
  const { port } = server.address();
  try {
    const quote = await postJson(port, "/quote", { job: "over-budget" });
    const response = await fetch(`http://127.0.0.1:${port}/call`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        quoteId: quote.id,
        nonce: quote.nonce,
        txHash: "11".repeat(32),
        decision: 1,
      }),
    });
    const body = await response.json();
    assert.equal(response.status, 402);
    assert.equal(body.data, null);
    assert.deepEqual(seen, ["11".repeat(32)]);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

/** 造一条看起来像 Decision 的合约事件。合约号、主题和账户都可以换成别的。 */
function decisionResponse({
  contractId,
  account,
  merchant,
  amount,
  decision,
  topic = "spendguard_v1",
  topicAccount,
}) {
  const data = nativeToScVal(
    {
      amount,
      day_index: 1,
      decision,
      merchant,
      prev_hash: Buffer.alloc(32),
      reason: 0,
      seq: 1n,
      smart_account: account,
      spent_after: amount,
    },
    {
      type: {
        amount: [null, "i128"],
        day_index: [null, "u32"],
        decision: [null, "u32"],
        merchant: [null, "address"],
        prev_hash: [null, "bytes"],
        reason: [null, "u32"],
        seq: [null, "u64"],
        smart_account: [null, "address"],
        spent_after: [null, "i128"],
      },
    },
  );
  const topics = [
    xdr.ScVal.scvSymbol(topic),
    xdr.ScVal.scvSymbol("decision"),
    new Address(topicAccount || account).toScVal(),
  ];
  const event = new xdr.ContractEvent({
    ext: xdr.ExtensionPoint.v0(),
    contractId: new xdr.ContractId(Buffer.from(StrKey.decodeContract(contractId))),
    type: xdr.ContractEventType.contract,
    body: xdr.ContractEventBody.v0(new xdr.ContractEventV0({ topics, data })),
  });
  return { events: { contractEventsXdr: [[event]] } };
}

async function postJson(port, path, body) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = await response.json();
  return { status: response.status, ...payload };
}

test("别的合约发出的相似事件得到 402", async () => {
  const foreign = decisionResponse({
    contractId: FOREIGN,
    account: ACCOUNT,
    merchant: merchants.A,
    amount: 4_000_000n,
    decision: 1,
  });
  // 旧的回执解析会把这条当成允许。付款核对必须丢掉它。
  assert.equal(decisionFrom(foreign).decision, 1);
  assert.equal(readSpendGuardDecision(foreign, { policyId: POLICY, accountId: ACCOUNT }), null);
  const wrongTopic = decisionResponse({
    contractId: POLICY,
    account: ACCOUNT,
    merchant: merchants.A,
    amount: 4_000_000n,
    decision: 1,
    topic: "other_v1",
  });
  assert.equal(readSpendGuardDecision(wrongTopic, { policyId: POLICY, accountId: ACCOUNT }), null);
  const wrongAccount = decisionResponse({
    contractId: POLICY,
    account: FOREIGN,
    merchant: merchants.A,
    amount: 4_000_000n,
    decision: 1,
    topicAccount: FOREIGN,
  });
  assert.equal(readSpendGuardDecision(wrongAccount, { policyId: POLICY, accountId: ACCOUNT }), null);
  const chain = paymentFromTx(foreign, "ab".repeat(32), { policyId: POLICY, accountId: ACCOUNT });
  assert.equal(chain.decision, null);
  assert.equal(chain.policyOk, false);

  const server = await startMerchant({
    port: 0,
    jobs: JOBS,
    merchants,
    accountId: ACCOUNT,
    policyId: POLICY,
    lookup: async (hash) => paymentFromTx(foreign, hash, { policyId: POLICY, accountId: ACCOUNT }),
  });
  const { port } = server.address();
  try {
    const quote = await postJson(port, "/quote", { job: "within-budget" });
    const body = await postJson(port, "/call", {
      quoteId: quote.id,
      nonce: quote.nonce,
      txHash: "ab".repeat(32),
    });
    assert.equal(body.status, 402);
    assert.equal(body.data, null);
    assert.equal(body.paid, false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("重放同一笔交易哈希得到 402", async () => {
  const hash = "cd".repeat(32);
  let lookups = 0;
  const server = await startMerchant({
    port: 0,
    jobs: JOBS,
    merchants,
    accountId: ACCOUNT,
    policyId: POLICY,
    lookup: async () => {
      lookups += 1;
      return { ...allow, hash };
    },
  });
  const { port } = server.address();
  try {
    const first = await postJson(port, "/quote", { job: "within-budget" });
    const paid = await postJson(port, "/call", {
      quoteId: first.id,
      nonce: first.nonce,
      txHash: hash,
    });
    assert.equal(paid.status, 200);
    assert.equal(paid.data.item, "限额内报价");

    const second = await postJson(port, "/quote", { job: "within-budget" });
    const replay = await postJson(port, "/call", {
      quoteId: second.id,
      nonce: second.nonce,
      txHash: hash,
    });
    assert.equal(replay.status, 402);
    assert.equal(replay.data, null);
    assert.equal(replay.paid, false);
    assert.equal(replay.message, "这笔交易已经用过");
    assert.equal(lookups, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("小写付款后再用大写哈希换新报价得到 402", async () => {
  const hash = "ab".repeat(32);
  let lookups = 0;
  const server = await startMerchant({
    port: 0,
    jobs: JOBS,
    merchants,
    accountId: ACCOUNT,
    policyId: POLICY,
    lookup: async (incoming) => {
      lookups += 1;
      return { ...allow, hash: String(incoming).toUpperCase() };
    },
  });
  const { port } = server.address();
  try {
    const first = await postJson(port, "/quote", { job: "within-budget" });
    const paid = await postJson(port, "/call", {
      quoteId: first.id,
      nonce: first.nonce,
      txHash: hash,
    });
    assert.equal(paid.status, 200);
    assert.equal(paid.hash, hash);

    const second = await postJson(port, "/quote", { job: "within-budget" });
    const replay = await postJson(port, "/call", {
      quoteId: second.id,
      nonce: second.nonce,
      txHash: hash.toUpperCase(),
    });
    assert.equal(replay.status, 402);
    assert.equal(replay.data, null);
    assert.equal(replay.paid, false);
    assert.equal(replay.message, "这笔交易已经用过");
    assert.equal(lookups, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("同一哈希同时提交只有一笔 200", { timeout: 5000 }, async () => {
  const hash = "ef".repeat(32);
  let lookups = 0;
  let releaseLookup;
  const hold = new Promise((resolve) => {
    releaseLookup = resolve;
  });
  const server = await startMerchant({
    port: 0,
    jobs: JOBS,
    merchants,
    accountId: ACCOUNT,
    policyId: POLICY,
    lookup: async () => {
      lookups += 1;
      await hold;
      return { ...allow, hash };
    },
  });
  const { port } = server.address();
  try {
    const first = await postJson(port, "/quote", { job: "within-budget" });
    const second = await postJson(port, "/quote", { job: "within-budget" });
    let refused = null;
    const calls = [first, second].map((quote) =>
      postJson(port, "/call", {
        quoteId: quote.id,
        nonce: quote.nonce,
        txHash: hash,
      }).then((row) => {
        if (row.status === 402) refused = row;
        return row;
      }),
    );
    const started = Date.now();
    while (!refused) {
      if (Date.now() - started > 2000) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    releaseLookup();
    const rows = await Promise.all(calls);
    const paid = rows.filter((row) => row.status === 200);
    const denied = rows.filter((row) => row.status === 402);
    assert.equal(paid.length, 1);
    assert.equal(denied.length, 1);
    assert.equal(denied[0].data, null);
    assert.equal(denied[0].message, "这笔交易已经用过");
    assert.equal(lookups, 1);
  } finally {
    releaseLookup();
    await new Promise((resolve) => server.close(resolve));
  }
});
