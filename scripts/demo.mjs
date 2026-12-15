// 测试网演示。只连 Stellar 测试网，不打印密钥，不部署主网。
// 网页是后面的步骤。这条命令负责编译、部署，并提交 Allow 与拒绝交易。

import { execFileSync } from "node:child_process";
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
  authorizeEntry,
  nativeToScVal,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { Client } from "@stellar/stellar-sdk/contract";
import { Api, Server, assembleTransaction } from "@stellar/stellar-sdk/rpc";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const rpcUrl =
  process.env.STELLAR_RPC_URL || "https://soroban-testnet.stellar.org";
const network = Networks.TESTNET;
const dailyLimit = 10_000_000n;
const mintAmount = 50_000_000n;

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
  const asked = process.env.STELLAR_NETWORK;
  if (asked && asked !== "testnet") {
    console.error(`STELLAR_NETWORK 必须是 testnet，当前是 ${asked}`);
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
  console.log(`网络 testnet，RPC ${rpcUrl}`);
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

function signerSigVec(keypair, payload) {
  // 合约的 SignerSig 是一张图：public_key 在前，signature 在后。
  return xdr.ScVal.scvVec([
    nativeToScVal(
      {
        public_key: keypair.rawPublicKey(),
        signature: keypair.sign(payload),
      },
      {
        type: {
          public_key: ["symbol", null],
          signature: ["symbol", null],
        },
      },
    ),
  ]);
}

async function signAs(tx, contractId, keypair) {
  // 签的是模拟给出的载荷。不自己拼协议预映像。
  await tx.signAuthEntries({
    address: contractId,
    authorizeEntry: (entry, _ignored, validUntil, passphrase) =>
      authorizeEntry(
        entry,
        (_preimage, payload) => ({
          signatureScVal: signerSigVec(keypair, payload),
        }),
        validUntil,
        passphrase,
      ),
  });
  // 第一次模拟还没执行验签，指令预算不够。签完用 enforce 再模拟一次。
  const signed = assembleTransaction(tx.built, tx.simulation).build();
  const again = await tx.options.server.simulateTransaction(
    signed,
    undefined,
    "enforce",
    true,
  );
  if (Api.isSimulationError(again)) {
    throw new Error(`签完再模拟失败: ${again.error}`);
  }
  delete tx.simulationResult;
  delete tx.simulationTransactionData;
  tx.simulation = again;
  tx.built = assembleTransaction(signed, again).build();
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

function explainFailure(response) {
  if (!response) return "没有拿到交易结果";
  const lines = [`状态 ${response.status}`];
  for (const diagnostic of response.diagnosticEventsXdr || []) {
    const event = diagnostic.event;
    const body = event?.body;
    if (!body || body.type !== "v0") continue;
    const topics = (body.v0.topics || []).map((topic) => {
      try {
        return JSON.stringify(scValToNative(topic));
      } catch {
        return topic.type;
      }
    });
    let data = "";
    try {
      data = JSON.stringify(scValToNative(body.v0.data));
    } catch {
      data = body.v0.data?.type || "";
    }
    lines.push(`诊断 ${topics.join(" ")} ${data}`);
  }
  return lines.join("\n");
}

async function submit(tx, label) {
  const sent = await tx.signAndSend();
  const response = sent.getTransactionResponse;
  if (!response || response.status !== Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`${label} 没有成功入账\n${explainFailure(response)}`);
  }
  console.log(`${label} ${response.txHash}`);
  return { sent, response, hash: response.txHash };
}

function decisionFrom(response) {
  const groups = response.events?.contractEventsXdr || [];
  for (const group of groups) {
    for (const event of group) {
      const body = event.body;
      if (!body || body.type !== "v0") continue;
      const data = scValToNative(body.v0.data);
      if (data && typeof data === "object" && "decision" in data) {
        return {
          decision: Number(data.decision),
          reason: Number(data.reason),
          seq: Number(data.seq),
          spentAfter: `${data.spent_after}`,
        };
      }
    }
  }
  return null;
}

async function main() {
  requireToolchain();
  const envPath = join(root, ".env");
  const env = ensureKeys(envPath, loadEnv(envPath));
  const fee = Keypair.fromSecret(env.FEE_SECRET);
  const owner = Keypair.fromSecret(env.OWNER_SECRET);
  const agent = Keypair.fromSecret(env.AGENT_SECRET);
  const server = new Server(rpcUrl);

  await fundFeeAccount(server, fee.publicKey());
  const resume =
    process.argv.includes("--resume") &&
    env.TOKEN_CONTRACT_ID &&
    env.POLICY_CONTRACT_ID &&
    env.ACCOUNT_CONTRACT_ID;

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
        daily_limit: dailyLimit,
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

  const tokenClient = await Client.from({
    ...clientOptions(fee),
    contractId: token.contractId,
  });
  const policyClient = await Client.from({
    ...clientOptions(fee),
    contractId: policy.contractId,
  });
  const accountClient = await Client.from({
    ...clientOptions(fee),
    contractId: account.contractId,
  });

  const existingBalance = (
    await tokenClient.balance({ id: account.contractId })
  ).result;
  let minted = { hash: "" };
  if (existingBalance === 0n || existingBalance === 0) {
    console.log("铸造演示代币");
    minted = await submit(
      await tokenClient.mint({ to: account.contractId, amount: mintAmount }),
      "铸造",
    );
  } else {
    console.log(`账户已有余额 ${existingBalance}，跳过铸造`);
  }

  console.log("所有者把商户 A 加入白名单");
  const allowTx = await accountClient.allow_merchant({
    merchant: env.MERCHANT_A,
  });
  await signAs(allowTx, account.contractId, owner);
  const allowed = await submit(allowTx, "白名单");

  async function attempt(merchant, amount, keypair, label) {
    const tx = await accountClient.attempt({ merchant, amount });
    await signAs(tx, account.contractId, keypair);
    const done = await submit(tx, label);
    return {
      hash: done.hash,
      decision: Number(done.sent.result),
      event: decisionFrom(done.response),
    };
  }

  // 12 月 16 日：限额内允许，以及非白名单拒绝。
  // 超预算拒绝的合约路径已经在单测里，这里一并提交，方便核对。
  const s1 = await attempt(env.MERCHANT_A, 4_000_000n, agent, "S1 允许");
  const s2 = await attempt(env.MERCHANT_A, 7_000_000n, agent, "S2 超预算");
  const s3 = await attempt(env.MERCHANT_B, 1_000_000n, agent, "S3 非白名单");

  const balanceTx = await tokenClient.balance({ id: account.contractId });
  const merchantBalanceTx = await tokenClient.balance({ id: env.MERCHANT_A });
  const headTx = await policyClient.audit_head({ smart_account: account.contractId });
  const accountBalance = balanceTx.result.toString();
  const merchantBalance = merchantBalanceTx.result.toString();
  const head = headTx.result;

  const results = {
    network: "testnet",
    rpc: rpcUrl,
    token: token.contractId,
    policy: policy.contractId,
    account: account.contractId,
    merchantA: env.MERCHANT_A,
    merchantB: env.MERCHANT_B,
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
    },
    decisions: { s1, s2, s3 },
    accountBalance,
    merchantABalance: merchantBalance,
    auditSeq: Number(head.seq),
    auditHead: Buffer.from(head.head).toString("hex"),
  };

  const outDir = join(root, "testnet");
  mkdirSync(outDir, { recursive: true });
  const outPath = join(outDir, "day16-results.json");
  writeFileSync(outPath, `${JSON.stringify(results, null, 2)}\n`);
  console.log(`结果写在 ${outPath}`);
  console.log(
    `余额 账户 ${accountBalance} 商户A ${merchantBalance} 链序号 ${results.auditSeq}`,
  );
  console.log("网页还没接上。这条命令只完成链上部署和三笔支付。");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
