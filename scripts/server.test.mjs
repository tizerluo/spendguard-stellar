// 服务在失败时不能把结果说成已入账。
import assert from "node:assert/strict";
import test from "node:test";

import { assertLiveRecordPath, paymentsForAccount, performPay, startServer } from "./server.mjs";

const merchants = {
  A: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
  B: "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
};

test("提交抛错时没有哈希", async () => {
  const outcome = await performPay(
    {
      attempt: async () => {
        throw new Error("RPC 超时");
      },
    },
    "s1",
    merchants,
  );
  assert.equal(outcome.status, 502);
  assert.equal(outcome.body.included, false);
  assert.equal(outcome.body.hash, null);
  assert.match(outcome.body.message, /没有新的链上记录/);
});

test("未知按钮也没有哈希", async () => {
  const outcome = await performPay({ attempt: async () => ({ hash: "nope" }) }, "nope", merchants);
  assert.equal(outcome.body.included, false);
  assert.equal(outcome.body.hash, null);
});

test("成功才返回哈希", async () => {
  const outcome = await performPay(
    {
      attempt: async () => ({
        hash: "ab".repeat(32),
        decision: 1,
        event: { reason: 0, decision: 1 },
        ledger: 1,
      }),
    },
    "s1",
    merchants,
  );
  assert.equal(outcome.status, 200);
  assert.equal(outcome.body.included, true);
  assert.equal(outcome.body.hash, "ab".repeat(32));
});

test("事件接口失败时返回 502，而不是通过", async () => {
  const server = await startServer({
    port: 0,
    merchants,
    guard: {
      server: {
        getLatestLedger: async () => {
          throw new Error("RPC 断开");
        },
      },
      decisionFeed: async () => {
        throw new Error("不该走到这里");
      },
      snapshot: async () => {
        throw new Error("RPC 断开");
      },
    },
  });
  const { port } = server.address();
  try {
    const events = await fetch(`http://127.0.0.1:${port}/api/events`);
    const body = await events.json();
    assert.equal(events.status, 502);
    assert.equal(body.included, false);
    assert.equal(body.ok, false);
    const state = await fetch(`http://127.0.0.1:${port}/api/state`);
    assert.equal(state.status, 502);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("账户不同就不沿用旧支付", () => {
  const record = { account: "COLD", payments: [{ scene: "s1", hash: "aa" }] };
  assert.deepEqual(paymentsForAccount(record, "COLD"), record.payments);
  assert.deepEqual(paymentsForAccount(record, "CNEW"), []);
  assert.deepEqual(paymentsForAccount(record, ""), []);
});

test("不能写入已提交的页面记录", () => {
  assert.throws(() => assertLiveRecordPath("testnet/day19-page.json"), /不能写入/);
  assert.doesNotThrow(() => assertLiveRecordPath("testnet/live-run.json"));
});
