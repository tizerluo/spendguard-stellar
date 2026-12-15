// 测试网演示。只连 Stellar 测试网，不打印密钥，不部署主网。
// 默认从空的 .env 生成密钥、部署、打开页面。三笔支付留给页面上的按钮。

import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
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
import {
  DAILY_LIMIT,
  MINT_AMOUNT,
  S1_AMOUNT,
  S2_AMOUNT,
  S3_AMOUNT,
  SpendGuard,
} from "../client/spendguard.mjs";
import { assertTestnet } from "./network.mjs";
import { startServer } from "./server.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_RPC = "https://soroban-testnet.stellar.org";
let rpcUrl = DEFAULT_RPC;
const network = Networks.TESTNET;

const localCli = join(homedir(), ".local", "bin");
if (existsSync(join(localCli, "stellar"))) {
  process.env.PATH = `${localCli}:${process.env.PATH}`;
}

// 版本不对就退出，避免连到别的工具链或别的网络。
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

function openPage(url) {
  const command = process.platform === "darwin" ? "open" : "xdg-open";
  try {
    const child = spawn(command, [url], { detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
  } catch {
    // 没有图形界面时，地址仍然打印在下面。
  }
}

function loadEnv(path) {
  if (!existsSync(path)) return {};
  const out = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#") || !trimmed.includes("=")) continue;
    const idx = trimmed.indexOf("=");
    out[trimmed.slice(0, idx)] = trimmed.slice(idx + 1);
  }
  return out;
}

// 只在缺少密钥时生成。.env 被 gitignore，脚本不把密钥打到终端。
function ensureKeys(path, env) {
  const next = { ...env };
  next.STELLAR_NETWORK = "testnet";
  next.STELLAR_RPC_URL = rpcUrl;
  let created = false;
  for (const name of ["FEE_SECRET", "OWNER_SECRET", "AGENT_SECRET"]) {
    if (!next[name]) {
      next[name] = Keypair.random().secret();
      created = true;
    }
  }
  if (!next.MERCHANT_A) {
    next.MERCHANT_A = Keypair.random().publicKey();
    created = true;
  }
  if (!next.MERCHANT_B) {
    next.MERCHANT_B = Keypair.random().publicKey();
    created = true;
  }
  if (created || !existsSync(path)) writeEnv(path, next);
  return next;
}

function writeEnv(path, env) {
  const lines = [
    "STELLAR_NETWORK=testnet",
    `STELLAR_RPC_URL=${env.STELLAR_RPC_URL || rpcUrl}`,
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
  writeFileSync(path, lines.join("\n"));
}

async function fundFeeAccount(server, publicKey) {
  try {
    await server.getAccount(publicKey);
    console.log("费用账户已经在测试网上，不再申请 Friendbot");
    return;
  } catch {
    // 账户还不存在，向 Friendbot 申请。
  }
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
      const diag = (res.diagnosticEventsXdr || [])
        .map((event) => {
          try {
            return event.toXdr("base64");
          } catch {
            return String(event);
          }
        })
        .join("\n");
      throw new Error(`交易失败 ${hash}\n${diag}`);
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
    .addOperation(
      Operation.uploadContractWasm({
        wasm: readFileSync(wasmPath),
      }),
    )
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

function clientOptions(fee) {
  return {
    rpcUrl,
    networkPassphrase: network,
    publicKey: fee.publicKey(),
    signTransaction: fee,
    allowHttp: false,
    timeoutInSeconds: 180,
  };
}

async function deploy(wasmHash, args, fee) {
  const tx = await Client.deploy(args, {
    ...clientOptions(fee),
    wasmHash,
    address: fee.publicKey(),
  });
  const sent = await tx.signAndSend();
  const deployed = sent.result;
  const response = sent.getTransactionResponse;
  if (!response || response.status !== Api.GetTransactionStatus.SUCCESS) {
    throw new Error("部署没有成功入账");
  }
  return {
    contractId: deployed.options.contractId,
    txHash: response.txHash,
    client: deployed,
  };
}

async function main() {
  requireToolchain();
  const envPath = process.env.SPENDGUARD_ENV || join(root, ".env");
  const fileEnv = loadEnv(envPath);
  const networkName = process.env.STELLAR_NETWORK || fileEnv.STELLAR_NETWORK || "testnet";
  const rpcCandidate = process.env.STELLAR_RPC_URL || fileEnv.STELLAR_RPC_URL || DEFAULT_RPC;
  const refused = assertTestnet({ networkName, rpcUrl: rpcCandidate });
  if (refused) {
    console.error(refused);
    process.exit(1);
  }
  rpcUrl = rpcCandidate;
  console.log(`网络 testnet，RPC ${rpcUrl}`);
  const env = ensureKeys(envPath, fileEnv);
  const fee = Keypair.fromSecret(env.FEE_SECRET);
  const owner = Keypair.fromSecret(env.OWNER_SECRET);
  const agent = Keypair.fromSecret(env.AGENT_SECRET);
  const server = new Server(rpcUrl);

  await fundFeeAccount(server, fee.publicKey());
  const resume = process.argv.includes("--resume") || process.argv.includes("--page");
  const submit = process.argv.includes("--submit");
  if (
    resume &&
    !(env.TOKEN_CONTRACT_ID && env.POLICY_CONTRACT_ID && env.ACCOUNT_CONTRACT_ID)
  ) {
    console.error("沿用已部署合约需要 .env 里已有三个合约号。");
    process.exit(1);
  }

  let token;
  let policy;
  let account;
  const uploads = {};
  if (resume) {
    console.log("沿用已经部署的合约");
    token = { contractId: env.TOKEN_CONTRACT_ID, txHash: "" };
    policy = { contractId: env.POLICY_CONTRACT_ID, txHash: "" };
    account = { contractId: env.ACCOUNT_CONTRACT_ID, txHash: "" };
  } else {
    console.log("编译合约");
    execFileSync("stellar", ["contract", "build"], {
      cwd: root,
      stdio: "inherit",
    });

    const wasmDir = join(root, "target", "wasm32v1-none", "release");
    console.log("上传代币、策略、账户");
    const tokenWasm = await uploadWasm(
      server,
      fee,
      join(wasmDir, "spendguard_token.wasm"),
    );
    const policyWasm = await uploadWasm(
      server,
      fee,
      join(wasmDir, "spendguard_policy.wasm"),
    );
    const accountWasm = await uploadWasm(
      server,
      fee,
      join(wasmDir, "spendguard_account.wasm"),
    );
    uploads.uploadToken = tokenWasm.txHash;
    uploads.uploadPolicy = policyWasm.txHash;
    uploads.uploadAccount = accountWasm.txHash;
    console.log(`上传代币 ${tokenWasm.txHash}`);
    console.log(`上传策略 ${policyWasm.txHash}`);
    console.log(`上传账户 ${accountWasm.txHash}`);

    console.log("部署三个合约");
    token = await deploy(
      tokenWasm.wasmHash,
      {
        admin: fee.publicKey(),
        decimals: 7,
        name: "SpendGuard Demo",
        symbol: "SGD",
      },
      fee,
    );
    // 策略没有构造函数。
    policy = await deploy(policyWasm.wasmHash, null, fee);
    account = await deploy(
      accountWasm.wasmHash,
      {
        owner: owner.rawPublicKey(),
        agent: agent.rawPublicKey(),
        token: token.contractId,
        policy: policy.contractId,
        daily_limit: DAILY_LIMIT,
      },
      fee,
    );
    console.log(`部署代币 ${token.txHash}`);
    console.log(`部署策略 ${policy.txHash}`);
    console.log(`部署账户 ${account.txHash}`);

    env.TOKEN_CONTRACT_ID = token.contractId;
    env.POLICY_CONTRACT_ID = policy.contractId;
    env.ACCOUNT_CONTRACT_ID = account.contractId;
    writeEnv(envPath, env);
  }

  console.log(`代币 ${token.contractId}`);
  console.log(`策略 ${policy.contractId}`);
  console.log(`账户 ${account.contractId}`);

  const guard = new SpendGuard({
    rpcUrl,
    fee,
    owner,
    agent,
    tokenId: token.contractId,
    policyId: policy.contractId,
    accountId: account.contractId,
  });

  const existing = BigInt(await guard.balanceOf(account.contractId));
  let minted = { hash: "" };
  if (existing === 0n) {
    console.log("铸造演示代币");
    minted = await guard.mint(account.contractId, MINT_AMOUNT);
    console.log(`铸造 ${minted.hash}`);
  } else {
    console.log(`账户已有余额 ${existing}，跳过铸造`);
  }

  const policyClient = await guard.contract(policy.contractId);
  const already = (
    await policyClient.is_merchant_allowed({
      smart_account: account.contractId,
      merchant: env.MERCHANT_A,
    })
  ).result;
  let allowed = { hash: "" };
  if (already) {
    console.log("商户 A 已在白名单");
  } else {
    console.log("所有者把商户 A 加入白名单");
    allowed = await guard.allowMerchant(env.MERCHANT_A);
    console.log(`白名单 ${allowed.hash}`);
  }

  if (!submit) {
    const snap = await guard.snapshot([
      { id: "A", label: "商户 A", address: env.MERCHANT_A },
      { id: "B", label: "商户 B", address: env.MERCHANT_B },
    ]);
    console.log(
      `打开页面前：已花 ${snap.spent}，剩余 ${snap.remaining}，链序号 ${snap.auditSeq}`,
    );
    const url = "http://localhost:5173";
    await startServer({
      guard,
      merchants: { A: env.MERCHANT_A, B: env.MERCHANT_B },
      port: 5173,
      recordPath: join(root, "testnet", "day19-page.json"),
      meta: {
        network: "testnet",
        rpc: rpcUrl,
        token: token.contractId,
        policy: policy.contractId,
        account: account.contractId,
        merchantA: env.MERCHANT_A,
        merchantB: env.MERCHANT_B,
        deployAccount: account.txHash,
        mint: minted.hash,
        allowMerchantA: allowed.hash,
        note: "S1、S2、S3 由页面按钮提交。x402 / MPP 跳过。",
      },
    });
    openPage(url);
    console.log(`演示页面 ${url}`);
    console.log("三个按钮还没点。这个进程留着，页面才会继续可用。");
    return;
  }

  // 同一组数字：S1 允许，S2 超预算，S3 不在白名单。代理密钥签名。
  const s1 = await guard.attempt(env.MERCHANT_A, S1_AMOUNT);
  console.log(`S1 允许 ${s1.hash} 资源费 ${s1.resourceFee}`);
  const s2 = await guard.attempt(env.MERCHANT_A, S2_AMOUNT);
  console.log(`S2 超预算 ${s2.hash}`);
  const s3 = await guard.attempt(env.MERCHANT_B, S3_AMOUNT);
  console.log(`S3 非白名单 ${s3.hash}`);

  const chain = await guard.recompute(s1.ledger);
  if (chain.rows.length < 3) {
    throw new Error(`Decision 事件只有 ${chain.rows.length} 条`);
  }
  const lastThree = chain.rows.slice(-3);
  const expect = [
    { decision: 1, reason: 0, spentAfter: "4000000" },
    { decision: 2, reason: 5, spentAfter: "4000000" },
    { decision: 2, reason: 4, spentAfter: "4000000" },
  ];
  lastThree.forEach((row, index) => {
    const wanted = expect[index];
    if (
      row.decision !== wanted.decision ||
      row.reason !== wanted.reason ||
      row.spentAfter !== wanted.spentAfter
    ) {
      throw new Error(`第 ${index + 1} 条事件对不上 ${JSON.stringify(row)}`);
    }
  });
  console.log(`S1-S3 重算通过。链头 ${chain.head}`);

  // 收回不占预算。同一天再付剩余的 0.6，应当允许。
  const recovered = await guard.recover(env.MERCHANT_B, S3_AMOUNT);
  console.log(`收回 ${recovered.hash}`);
  const extra = await guard.attempt(env.MERCHANT_A, 6_000_000n);
  console.log(`剩余额度允许 ${extra.hash}`);
  const full = await guard.recompute(s1.ledger);
  console.log(`含收回的链重算通过。序号 ${full.stored.seq} 链头 ${full.head}`);

  const accountBalance = await guard.balanceOf(account.contractId);
  const merchantBalance = await guard.balanceOf(env.MERCHANT_A);
  const results = {
    network: "testnet",
    rpc: rpcUrl,
    token: token.contractId,
    policy: policy.contractId,
    account: account.contractId,
    merchantA: env.MERCHANT_A,
    merchantB: env.MERCHANT_B,
    recompute: "pass",
    transactions: {
      uploadToken: uploads.uploadToken || "",
      uploadPolicy: uploads.uploadPolicy || "",
      uploadAccount: uploads.uploadAccount || "",
      deployToken: token.txHash,
      deployPolicy: policy.txHash,
      deployAccount: account.txHash,
      mint: minted.hash,
      allowMerchantA: allowed.hash,
      s1Allow: s1.hash,
      s2DenyReason5: s2.hash,
      s3DenyReason4: s3.hash,
      recover: recovered.hash,
      remainingAllow: extra.hash,
    },
    decisions: {
      s1: { hash: s1.hash, decision: s1.decision, event: s1.event, resourceFee: s1.resourceFee },
      s2: { hash: s2.hash, decision: s2.decision, event: s2.event },
      s3: { hash: s3.hash, decision: s3.decision, event: s3.event },
    },
    chain: full.rows,
    accountBalance,
    merchantABalance: merchantBalance,
    auditSeq: full.stored.seq,
    auditHead: full.head,
  };

  const outDir = join(root, "testnet");
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, "scripted-results.json");
  writeFileSync(outPath, `${JSON.stringify(results, null, 2)}\n`);
  console.log(`结果写在 ${outPath}`);
  console.log(`余额 账户 ${accountBalance} 商户A ${merchantBalance} 链序号 ${results.auditSeq}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
