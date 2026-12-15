// 规则代理的测试网演示。每次都用新的费用账户，不读、不写仓库里的 .env。
// 本地商户是模拟。链上真实的是 attempt、Decision 事件，以及允许时的演示代币转账。

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import { Client } from "@stellar/stellar-sdk/contract";
import { Api, Server, assembleTransaction } from "@stellar/stellar-sdk/rpc";

import { JOBS, assertAgentRecordPath, expertContract, expertTx } from "../agent/jobs.mjs";
import { startMerchant } from "../agent/merchant.mjs";
import { runJobs } from "../agent/pay.mjs";
import {
  DAILY_LIMIT,
  MINT_AMOUNT,
  SpendGuard,
  paymentFromTx,
} from "../client/spendguard.mjs";
import { assertTestnet } from "./network.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_RPC = "https://soroban-testnet.stellar.org";
const network = Networks.TESTNET;
const envPath = join(root, ".env.agent-demo");
const livePath = join(root, "testnet", "agent-live.json");

const localCli = join(homedir(), ".local", "bin");
if (existsSync(join(localCli, "stellar"))) {
  process.env.PATH = `${localCli}:${process.env.PATH}`;
}

function requireToolchain() {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (major < 22 || (major === 22 && minor < 20)) {
    console.error(`需要 Node.js 22.20 或更新，当前是 ${process.version}`);
    process.exit(1);
  }
  let cli = "";
  try {
    cli = execFileSync("stellar", ["version"], { encoding: "utf8" });
  } catch {
    console.error("找不到 Stellar CLI。需要 30.0.1。");
    process.exit(1);
  }
  if (!cli.includes("30.0.1")) {
    console.error(`需要 Stellar CLI 30.0.1，当前是 ${cli.trim()}`);
    process.exit(1);
  }
  console.log(`Node ${process.version}，Stellar CLI ${cli.trim()}`);
}

function writeEnv(env) {
  const lines = [
    "STELLAR_NETWORK=testnet",
    `STELLAR_RPC_URL=${env.STELLAR_RPC_URL}`,
    `FEE_SECRET=${env.FEE_SECRET}`,
    `OWNER_SECRET=${env.OWNER_SECRET}`,
    `AGENT_SECRET=${env.AGENT_SECRET}`,
    `MERCHANT_A=${env.MERCHANT_A}`,
    `MERCHANT_B=${env.MERCHANT_B}`,
    `TOKEN_CONTRACT_ID=${env.TOKEN_CONTRACT_ID || ""}`,
    `POLICY_CONTRACT_ID=${env.POLICY_CONTRACT_ID || ""}`,
    `ACCOUNT_CONTRACT_ID=${env.ACCOUNT_CONTRACT_ID || ""}`,
    "",
  ];
  writeFileSync(envPath, lines.join("\n"));
}

function freshEnv(rpcUrl) {
  return {
    STELLAR_NETWORK: "testnet",
    STELLAR_RPC_URL: rpcUrl,
    FEE_SECRET: Keypair.random().secret(),
    OWNER_SECRET: Keypair.random().secret(),
    AGENT_SECRET: Keypair.random().secret(),
    MERCHANT_A: Keypair.random().publicKey(),
    MERCHANT_B: Keypair.random().publicKey(),
  };
}

async function fundFeeAccount(server, publicKey) {
  console.log("向 Friendbot 申请测试网 XLM");
  await server.requestAirdrop(publicKey);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForTx(server, hash) {
  const started = Date.now();
  while (Date.now() - started < 90_000) {
    const res = await server.getTransaction(hash);
    if (res.status === Api.GetTransactionStatus.SUCCESS) return res;
    if (res.status === Api.GetTransactionStatus.FAILED) {
      throw new Error(`交易失败 ${hash}`);
    }
    await sleep(1500);
  }
  throw new Error(`等待交易超时 ${hash}`);
}

async function uploadWasm(server, fee, wasmPath) {
  const source = await server.getAccount(fee.publicKey());
  const tx = new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: network,
  })
    .addOperation(Operation.uploadContractWasm({ wasm: readFileSync(wasmPath) }))
    .setTimeout(180)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (Api.isSimulationError(sim)) {
    throw new Error(`模拟上传失败 ${wasmPath}: ${sim.error}`);
  }
  const prepared = assembleTransaction(tx, sim).build();
  prepared.sign(fee);
  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") {
    throw new Error(`提交上传失败 ${JSON.stringify(sent)}`);
  }
  const done = await waitForTx(server, sent.hash);
  const value = done.returnValue;
  if (!value || value.type !== "scvBytes") {
    throw new Error(`上传没有返回 wasm 哈希 ${wasmPath}`);
  }
  return {
    wasmHash: Buffer.from(value.bytes.toBytes()).toString("hex"),
    txHash: done.txHash,
  };
}

function clientOptions(fee, rpcUrl) {
  return {
    rpcUrl,
    networkPassphrase: network,
    publicKey: fee.publicKey(),
    signTransaction: fee,
    allowHttp: false,
    timeoutInSeconds: 180,
  };
}

async function deploy(wasmHash, args, fee, rpcUrl) {
  const tx = await Client.deploy(args, {
    ...clientOptions(fee, rpcUrl),
    wasmHash,
    address: fee.publicKey(),
  });
  const sent = await tx.signAndSend();
  const response = sent.getTransactionResponse;
  if (!response || response.status !== Api.GetTransactionStatus.SUCCESS) {
    throw new Error("部署没有成功入账");
  }
  return {
    contractId: sent.result.options.contractId,
    txHash: response.txHash,
  };
}

function writeLive(record) {
  assertAgentRecordPath(livePath);
  mkdirSync(dirname(livePath), { recursive: true });
  writeFileSync(livePath, `${JSON.stringify(record, null, 2)}\n`);
}

async function lookupAttempt(server, hash, binding) {
  const tx = await server.getTransaction(hash);
  if (tx.status !== Api.GetTransactionStatus.SUCCESS) {
    return {
      included: false,
      hash,
      policyOk: false,
      topicOk: false,
      policyId: "",
      account: "",
      decision: null,
      reason: null,
      merchant: "",
      amount: "",
    };
  }
  // 只把本策略合约、spendguard_v1、本账户的 Decision 交给商户。
  return paymentFromTx(tx, tx.txHash || hash, binding);
}

function expectCase(row, job, balances) {
  if (row.httpStatus !== job.expectHttp) {
    throw new Error(`${job.title} 的接口状态是 ${row.httpStatus}，期望 ${job.expectHttp}`);
  }
  if (row.decision !== job.expectDecision) {
    throw new Error(`${job.title} 的 decision 是 ${row.decision}，期望 ${job.expectDecision}`);
  }
  if ((row.reason ?? null) !== job.expectReason) {
    throw new Error(`${job.title} 的 reason 是 ${row.reason}，期望 ${job.expectReason}`);
  }
  if (job.expectHttp === 200) {
    if (!row.api?.data) throw new Error(`${job.title} 没有返回数据`);
    if (balances.accountAfter !== balances.accountBefore - BigInt(job.amount)) {
      throw new Error(`${job.title} 没有从账户扣款`);
    }
    if (balances.merchantAfter !== balances.merchantBefore + BigInt(job.amount)) {
      throw new Error(`${job.title} 没有把代币付给商户`);
    }
  } else {
    if (row.api?.data != null) throw new Error(`${job.title} 在拒绝时仍返回了数据`);
    if (balances.accountAfter !== balances.accountBefore) {
      throw new Error(`${job.title} 拒绝后账户余额变了`);
    }
    if (balances.merchantAfter !== balances.merchantBefore) {
      throw new Error(`${job.title} 拒绝后商户余额变了`);
    }
  }
}

async function main() {
  requireToolchain();
  const refused = assertTestnet({
    networkName: process.env.STELLAR_NETWORK || "testnet",
    rpcUrl: process.env.STELLAR_RPC_URL || DEFAULT_RPC,
  });
  if (refused) {
    console.error(refused);
    process.exit(1);
  }
  const rpcUrl = process.env.STELLAR_RPC_URL || DEFAULT_RPC;
  console.log(`网络 testnet，RPC ${rpcUrl}`);
  console.log("本地 API 商户是模拟。链上真实的是 attempt 和 Decision。");

  const env = freshEnv(rpcUrl);
  writeEnv(env);
  const fee = Keypair.fromSecret(env.FEE_SECRET);
  const owner = Keypair.fromSecret(env.OWNER_SECRET);
  const agent = Keypair.fromSecret(env.AGENT_SECRET);
  const rpc = new Server(rpcUrl);
  await fundFeeAccount(rpc, fee.publicKey());

  console.log("编译合约");
  execFileSync("stellar", ["contract", "build"], { cwd: root, stdio: "inherit" });
  const wasmDir = join(root, "target", "wasm32v1-none", "release");
  console.log("上传代币、策略、账户");
  const tokenWasm = await uploadWasm(rpc, fee, join(wasmDir, "spendguard_token.wasm"));
  const policyWasm = await uploadWasm(rpc, fee, join(wasmDir, "spendguard_policy.wasm"));
  const accountWasm = await uploadWasm(rpc, fee, join(wasmDir, "spendguard_account.wasm"));
  console.log(`上传代币 ${expertTx(tokenWasm.txHash)}`);
  console.log(`上传策略 ${expertTx(policyWasm.txHash)}`);
  console.log(`上传账户 ${expertTx(accountWasm.txHash)}`);

  console.log("部署三个合约");
  const token = await deploy(
    tokenWasm.wasmHash,
    { admin: fee.publicKey(), decimals: 7, name: "SpendGuard Demo", symbol: "SGD" },
    fee,
    rpcUrl,
  );
  const policy = await deploy(policyWasm.wasmHash, null, fee, rpcUrl);
  const account = await deploy(
    accountWasm.wasmHash,
    {
      owner: owner.rawPublicKey(),
      agent: agent.rawPublicKey(),
      token: token.contractId,
      policy: policy.contractId,
      daily_limit: DAILY_LIMIT,
    },
    fee,
    rpcUrl,
  );
  env.TOKEN_CONTRACT_ID = token.contractId;
  env.POLICY_CONTRACT_ID = policy.contractId;
  env.ACCOUNT_CONTRACT_ID = account.contractId;
  writeEnv(env);
  console.log(`代币 ${expertContract(token.contractId)}`);
  console.log(`策略 ${expertContract(policy.contractId)}`);
  console.log(`账户 ${expertContract(account.contractId)}`);
  console.log(`部署交易 ${expertTx(account.txHash)}`);

  const guard = new SpendGuard({
    rpcUrl,
    fee,
    owner,
    agent,
    tokenId: token.contractId,
    policyId: policy.contractId,
    accountId: account.contractId,
  });
  console.log("铸造演示代币");
  const minted = await guard.mint(account.contractId, MINT_AMOUNT);
  console.log(`铸造 ${expertTx(minted.hash)}`);
  console.log("所有者把商户 A 加入白名单");
  const allowed = await guard.allowMerchant(env.MERCHANT_A);
  console.log(`白名单 ${expertTx(allowed.hash)}`);

  const merchants = { A: env.MERCHANT_A, B: env.MERCHANT_B };
  const merchantServer = await startMerchant({
    port: 8787,
    jobs: JOBS,
    merchants,
    accountId: account.contractId,
    policyId: policy.contractId,
    lookup: (hash) =>
      lookupAttempt(rpc, hash, {
        policyId: policy.contractId,
        accountId: account.contractId,
      }),
  });
  const baseUrl = "http://127.0.0.1:8787";
  console.log(`本地商户 ${baseUrl} 。这是模拟接口，不是链上合约。`);

  const cases = [];
  try {
    for (const job of JOBS) {
      const merchant = merchants[job.merchantKey];
      const accountBefore = BigInt(await guard.balanceOf(account.contractId));
      const merchantBefore = BigInt(await guard.balanceOf(merchant));
      const [row] = await runJobs({
        guard,
        baseUrl,
        jobs: [job],
        merchants,
      });
      const accountAfter = BigInt(await guard.balanceOf(account.contractId));
      const merchantAfter = BigInt(await guard.balanceOf(merchant));
      expectCase(row, job, { accountBefore, merchantBefore, accountAfter, merchantAfter });
      cases.push({
        ...row,
        accountBefore: `${accountBefore}`,
        accountAfter: `${accountAfter}`,
        merchantBefore: `${merchantBefore}`,
        merchantAfter: `${merchantAfter}`,
        link: expertTx(row.hash),
      });
      console.log(`${job.title} ${row.httpStatus} ${expertTx(row.hash)}`);
    }

    // 同一笔 Allow 再换一张相同报价。不提交新交易，商户应在链下返回 402。
    const accountBeforeReplay = BigInt(await guard.balanceOf(account.contractId));
    const merchantBeforeReplay = BigInt(await guard.balanceOf(merchants.A));
    const quoted = await fetch(`${baseUrl}/quote`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ job: "within-budget" }),
    });
    const second = await quoted.json();
    const replayed = await fetch(`${baseUrl}/call`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        quoteId: second.id,
        nonce: second.nonce,
        txHash: cases[0].hash,
      }),
    });
    const replayBody = await replayed.json();
    const accountAfterReplay = BigInt(await guard.balanceOf(account.contractId));
    const merchantAfterReplay = BigInt(await guard.balanceOf(merchants.A));
    if (replayed.status !== 402 || replayBody.data != null) {
      throw new Error(`重放没有被拒绝，状态 ${replayed.status}`);
    }
    if (replayBody.hash !== cases[0].hash) {
      throw new Error("重放没有沿用原来的交易哈希");
    }
    if (accountAfterReplay !== accountBeforeReplay || merchantAfterReplay !== merchantBeforeReplay) {
      throw new Error("重放改变了余额");
    }
    cases.replay = {
      hash: cases[0].hash,
      httpStatus: replayed.status,
      newTx: false,
      data: null,
      message: replayBody.message,
    };
    console.log(`重放同一笔 Allow ${replayed.status}，没有新交易`);
  } finally {
    await new Promise((resolve) => merchantServer.close(resolve));
  }

  const deployTx = await rpc.getTransaction(account.txHash);
  const chain = await guard.recompute(Math.max(1, deployTx.ledger - 20));
  if (chain.stored.seq !== 3) {
    throw new Error(`重算序号是 ${chain.stored.seq}，期望 3`);
  }
  console.log(`重算通过。序号 ${chain.stored.seq} 链头 ${chain.head}`);

  const record = {
    network: "testnet",
    rpc: rpcUrl,
    mock: "本地 HTTP 商户。不收真实资金，也不上主网。链上真实的是 attempt、Decision，以及允许时的演示代币转账。",
    token: token.contractId,
    policy: policy.contractId,
    account: account.contractId,
    merchantA: env.MERCHANT_A,
    merchantB: env.MERCHANT_B,
    auditHead: chain.head,
    auditSeq: chain.stored.seq,
    recompute: "pass",
    transactions: {
      uploadToken: tokenWasm.txHash,
      uploadPolicy: policyWasm.txHash,
      uploadAccount: accountWasm.txHash,
      deployToken: token.txHash,
      deployPolicy: policy.txHash,
      deployAccount: account.txHash,
      mint: minted.hash,
      allowMerchantA: allowed.hash,
      withinBudget: cases[0].hash,
      overBudget: cases[1].hash,
      notAllowlisted: cases[2].hash,
    },
    cases: cases.slice(),
    replay: cases.replay,
    chain: chain.rows.map((row) => ({
      seq: row.seq,
      decision: row.decision,
      reason: row.reason,
      amount: row.amount,
      spentAfter: row.spentAfter,
      hash: row.hash,
      txHash: row.txHash,
    })),
  };
  writeLive(record);
  console.log("记录写在 testnet/agent-live.json");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
