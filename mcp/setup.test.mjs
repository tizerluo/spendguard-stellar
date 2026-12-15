// mcp:setup 只抄代理密钥和合约号。不连测试网。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { Keypair } from "@stellar/stellar-sdk";

import { fundAgentAddress, prepareMcpEnv, renderMcpEnv } from "./setup.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

test(".env.mcp 被 git 忽略", () => {
  const out = execFileSync("git", ["check-ignore", "-v", ".env.mcp"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.match(out, /\.env\.mcp|\.env\.\*/);
});

test("只写入代理密钥和三个合约号", async () => {
  const dir = mkdtempSync(join(tmpdir(), "spendguard-mcp-"));
  const agent = Keypair.random();
  const source = {
    STELLAR_NETWORK: "testnet",
    STELLAR_RPC_URL: "https://soroban-testnet.stellar.org",
    OWNER_SECRET: "OWNER-SECRET-MARKER",
    FEE_SECRET: "FEE-SECRET-MARKER",
    AGENT_SECRET: agent.secret(),
    TOKEN_CONTRACT_ID: "CCO2FN7JRMOWI5S65KPF6P3NPNOXVNTKU6YAPBP5IMMO4DKHFXBADU2X",
    POLICY_CONTRACT_ID: "CD7BNHJNT466BI5MIEQB3L7P64IVE4ZE5H26P64DHU7DEN7EKGLHMB4P",
    ACCOUNT_CONTRACT_ID: "CDX2WOYKPFUBLQ5VLWP6OOGTWUHZ5QT3PPF4SDR6X6XW452KLMHQO5KR",
    MERCHANT_A: agent.publicKey(),
  };
  const dest = join(dir, ".env.mcp");
  const seen = [];
  const result = await prepareMcpEnv({
    source,
    destPath: dest,
    fund: async (publicKey) => {
      seen.push(publicKey);
      return "funded";
    },
  });
  const text = readFileSync(dest, "utf8");
  assert.equal(result.fee, "funded");
  assert.deepEqual(seen, [agent.publicKey()]);
  assert.equal(text.includes(agent.secret()), true);
  assert.equal(text.includes(source.TOKEN_CONTRACT_ID), true);
  assert.equal(text.includes(source.POLICY_CONTRACT_ID), true);
  assert.equal(text.includes(source.ACCOUNT_CONTRACT_ID), true);
  assert.equal(text.includes("OWNER-SECRET-MARKER"), false);
  assert.equal(text.includes("FEE-SECRET-MARKER"), false);
  assert.equal(text.includes("OWNER_SECRET"), false);
  assert.equal(text.includes("FEE_SECRET"), false);
  assert.throws(() => renderMcpEnv({ ...source, AGENT_SECRET: "" }), /AGENT_SECRET/);
  await assert.rejects(
    () => prepareMcpEnv({ source, destPath: join(dir, ".env"), fund: async () => "funded" }),
    /不能写入 \.env/,
  );
});

test("没有账户时才向 Friendbot 申请", async () => {
  const airdrops = [];
  const missing = {
    getAccount: async () => {
      throw new Error("Account not found: GEXAMPLE");
    },
    requestAirdrop: async (publicKey) => {
      airdrops.push(publicKey);
    },
  };
  assert.equal(await fundAgentAddress(missing, "GEXAMPLE"), "airdrop");
  assert.deepEqual(airdrops, ["GEXAMPLE"]);
  const present = {
    getAccount: async () => ({ id: "ok" }),
    requestAirdrop: async () => {
      throw new Error("不该申请");
    },
  };
  assert.equal(await fundAgentAddress(present, "GEXAMPLE"), "funded");
});

test("临时源文件能被读出后仍不带所有者密钥", () => {
  const dir = mkdtempSync(join(tmpdir(), "spendguard-src-"));
  const agent = Keypair.random();
  const sourcePath = join(dir, ".env.agent-demo");
  writeFileSync(
    sourcePath,
    [
      "OWNER_SECRET=OWNER-SECRET-MARKER",
      `AGENT_SECRET=${agent.secret()}`,
      "TOKEN_CONTRACT_ID=CCO2FN7JRMOWI5S65KPF6P3NPNOXVNTKU6YAPBP5IMMO4DKHFXBADU2X",
      "POLICY_CONTRACT_ID=CD7BNHJNT466BI5MIEQB3L7P64IVE4ZE5H26P64DHU7DEN7EKGLHMB4P",
      "ACCOUNT_CONTRACT_ID=CDX2WOYKPFUBLQ5VLWP6OOGTWUHZ5QT3PPF4SDR6X6XW452KLMHQO5KR",
    ].join("\n"),
  );
  const text = renderMcpEnv(
    Object.fromEntries(
      readFileSync(sourcePath, "utf8")
        .split("\n")
        .filter((line) => line.includes("="))
        .map((line) => {
          const idx = line.indexOf("=");
          return [line.slice(0, idx), line.slice(idx + 1)];
        }),
    ),
  );
  assert.equal(text.includes("OWNER-SECRET-MARKER"), false);
  assert.equal(text.includes("AGENT_SECRET="), true);
});
