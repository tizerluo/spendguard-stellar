// MCP 工具的形状和放行映射。不连测试网，也不启动 stdio。
import assert from "node:assert/strict";
import test from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Keypair, StrKey } from "@stellar/stellar-sdk";

import { createSpendGuardServer, guardFromAgentEnv } from "./server.mjs";
import { MAX_AMOUNT, PAY_TOOL, STATUS_TOOL, TOOL_NAMES, VERIFY_TOOL, payWithAgent } from "./tools.mjs";

const MERCHANT_A = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
const MERCHANT_B = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
const HASH_ALLOW = "ab".repeat(32);
const HASH_DENY = "cd".repeat(32);
const HEAD = "ef".repeat(32);

const FORBIDDEN = [
  "recover",
  "transfer",
  "mint",
  "allow_merchant",
  "revoke_merchant",
  "set_agent",
  "set_daily_budget",
  "uninstall",
];

function fakeGuard(secret) {
  const calls = [];
  return {
    calls,
    secret,
    attempt: async (merchant, amount) => {
      calls.push({ method: "attempt", merchant, amount });
      if (amount === 7_000_000n) {
        return {
          hash: HASH_DENY,
          decision: 2,
          event: { decision: 2, reason: 5 },
          secret,
        };
      }
      return {
        hash: HASH_ALLOW,
        decision: 1,
        event: { decision: 1, reason: 0 },
        secret,
      };
    },
    recover: async () => {
      throw new Error("不应该调用收回");
    },
    snapshot: async (merchants) => ({
      dailyLimit: "10000000",
      remaining: "6000000",
      spent: "4000000",
      auditHead: HEAD,
      auditSeq: 3,
      merchants: merchants.map((row) => ({
        address: row.address,
        allowed: row.address === MERCHANT_A,
      })),
    }),
    server: {
      getTransaction: async () => ({ ledger: 120 }),
      getLatestLedger: async () => ({ sequence: 2_000 }),
    },
    recompute: async (start) => {
      calls.push({ method: "recompute", start });
      return { head: HEAD, stored: { seq: 3 }, rows: [{ seq: 3 }] };
    },
  };
}

async function connect(guard, secret) {
  const server = createSpendGuardServer({
    guard,
    merchants: [{ address: MERCHANT_A }, { address: MERCHANT_B }],
    hintTx: "",
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "spendguard-test", version: "0.0.0" });
  await Promise.all([client.connect(clientTransport), server.connect(serverTransport)]);
  return { client, secret };
}

function payload(result) {
  const text = (result.content || []).map((item) => item.text || "").join("");
  return { text, body: JSON.parse(text) };
}

test("工具列表只有付款、状态和重算", async () => {
  const secret = Keypair.random().secret();
  const { client } = await connect(fakeGuard(secret), secret);
  try {
    const listed = await client.listTools();
    const names = listed.tools.map((tool) => tool.name).sort();
    assert.deepEqual(names, [...TOOL_NAMES].sort());
    for (const name of FORBIDDEN) {
      assert.equal(names.includes(name), false);
    }
    const pay = listed.tools.find((tool) => tool.name === PAY_TOOL);
    assert.equal(pay.inputSchema.required.includes("merchant"), true);
    assert.equal(pay.inputSchema.required.includes("amount"), true);
    assert.equal(pay.inputSchema.required.includes("memo"), true);
    assert.equal(listed.tools.some((tool) => tool.name === STATUS_TOOL), true);
    assert.equal(listed.tools.some((tool) => tool.name === VERIFY_TOOL), true);
    const missing = await client.callTool({ name: "recover", arguments: {} });
    assert.equal(missing.isError, true);
    const missingText = JSON.stringify(missing);
    assert.equal(missingText.includes(secret), false);
  } finally {
    await client.close();
  }
});

test("付款把允许和拒绝映射出来，结果里没有密钥", async () => {
  const secret = Keypair.random().secret();
  const guard = fakeGuard(secret);
  const { client } = await connect(guard, secret);
  try {
    const allowed = payload(await client.callTool({
      name: PAY_TOOL,
      arguments: { merchant: MERCHANT_A, amount: "4000000", memo: "q-allow" },
    }));
    assert.equal(allowed.body.outcome, "Allow");
    assert.equal(allowed.body.decision, 1);
    assert.equal(allowed.body.reason, 0);
    assert.equal(allowed.body.hash, HASH_ALLOW);
    assert.equal(allowed.body.memo, "q-allow");
    assert.match(allowed.body.link, /stellar\.expert\/explorer\/testnet\/tx\//);
    assert.equal(allowed.text.includes(secret), false);

    const denied = payload(await client.callTool({
      name: PAY_TOOL,
      arguments: { merchant: MERCHANT_A, amount: "7000000", memo: "q-deny" },
    }));
    assert.equal(denied.body.outcome, "Deny");
    assert.equal(denied.body.decision, 2);
    assert.equal(denied.body.reason, 5);
    assert.equal(denied.body.hash, HASH_DENY);
    assert.equal(denied.text.includes(secret), false);
    assert.deepEqual(
      guard.calls.filter((row) => row.method === "attempt").map((row) => row.amount),
      [4_000_000n, 7_000_000n],
    );
  } finally {
    await client.close();
  }
});

test("状态和重算的输出也不含密钥", async () => {
  const secret = Keypair.random().secret();
  const guard = fakeGuard(secret);
  const { client } = await connect(guard, secret);
  try {
    const status = payload(await client.callTool({ name: STATUS_TOOL, arguments: {} }));
    assert.equal(status.body.spentToday, "4000000");
    assert.equal(status.body.dailyLimit, "10000000");
    assert.equal(status.body.chainHead, HEAD);
    assert.equal(status.body.allowlist[0].allowed, true);
    assert.equal(status.body.allowlist[1].allowed, false);
    assert.equal(status.text.includes(secret), false);

    const verified = payload(await client.callTool({
      name: VERIFY_TOOL,
      arguments: { hintTx: "12".repeat(32) },
    }));
    assert.equal(verified.body.pass, true);
    assert.equal(verified.body.head, HEAD);
    assert.equal(verified.body.seq, 3);
    assert.equal(verified.text.includes(secret), false);
    assert.equal(guard.calls.some((row) => row.method === "recover"), false);
  } finally {
    await client.close();
  }
});

test("金额超过 10^15 或商户校验失败时不调用 attempt", async () => {
  const calls = [];
  const guard = {
    attempt: async (merchant, amount) => {
      calls.push({ merchant, amount });
      return { hash: HASH_ALLOW, decision: 1, event: { decision: 1, reason: 0 } };
    },
  };
  const merchant = Keypair.random().publicKey();
  assert.equal(StrKey.isValidEd25519PublicKey(merchant), true);
  const broken = `${merchant.slice(0, -1)}${merchant.endsWith("A") ? "B" : "A"}`;
  assert.equal(StrKey.isValidEd25519PublicKey(broken), false);
  await assert.rejects(
    () => payWithAgent(guard, { merchant: broken, amount: "1", memo: "bad-merchant" }),
    /商户地址校验失败/,
  );
  await payWithAgent(guard, {
    merchant,
    amount: `${MAX_AMOUNT}`,
    memo: "max",
  });
  await assert.rejects(
    () => payWithAgent(guard, {
      merchant,
      amount: `${MAX_AMOUNT + 1n}`,
      memo: "too-big",
    }),
    /10\^15/,
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].amount, MAX_AMOUNT);
});

test("环境里的所有者密钥不会被加载", () => {
  const agent = Keypair.random();
  const loaded = guardFromAgentEnv({
    STELLAR_NETWORK: "testnet",
    STELLAR_RPC_URL: "https://soroban-testnet.stellar.org",
    AGENT_SECRET: agent.secret(),
    OWNER_SECRET: "not-a-valid-owner-secret",
    FEE_SECRET: "not-a-valid-fee-secret",
    TOKEN_CONTRACT_ID: "CCO2FN7JRMOWI5S65KPF6P3NPNOXVNTKU6YAPBP5IMMO4DKHFXBADU2X",
    POLICY_CONTRACT_ID: "CD7BNHJNT466BI5MIEQB3L7P64IVE4ZE5H26P64DHU7DEN7EKGLHMB4P",
    ACCOUNT_CONTRACT_ID: "CDX2WOYKPFUBLQ5VLWP6OOGTWUHZ5QT3PPF4SDR6X6XW452KLMHQO5KR",
    MERCHANT_A,
    MERCHANT_B,
  });
  assert.equal(loaded.guard.owner, null);
  assert.equal(loaded.guard.agent.publicKey(), agent.publicKey());
  assert.equal(loaded.guard.fee.publicKey(), agent.publicKey());
  assert.equal(loaded.merchants.length, 2);
});
