// 代理客户端。网页和演示脚本都从这里签名、提交、重算哈希链。
// 只接受测试网。签名用模拟给出的 ADDRESS_V2 载荷，不自己拼协议预映像。

import {
  Address,
  Keypair,
  Networks,
  StrKey,
  authorizeEntry,
  hash,
  nativeToScVal,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { Client } from "@stellar/stellar-sdk/contract";
import { Api, Server, assembleTransaction } from "@stellar/stellar-sdk/rpc";

export const RPC_URL = "https://soroban-testnet.stellar.org";
export const NETWORK = Networks.TESTNET;
export const DAILY_LIMIT = 10_000_000n;
export const MINT_AMOUNT = 50_000_000n;
export const S1_AMOUNT = 4_000_000n;
export const S2_AMOUNT = 7_000_000n;
export const S3_AMOUNT = 1_000_000n;

function signerSigVec(keypair, payload) {
  // SignerSig：public_key 在前，signature 在后。图的键按 XDR 排序。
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

function credentialType(entry) {
  const credentials = entry?.credentials;
  return credentials?.type || "";
}

/**
 * 用 Ed25519 密钥签智能账户的授权条目。
 * 模拟必须给出 ADDRESS_V2。旧的 ADDRESS 载荷直接拒绝。
 * 签完用 enforce 再模拟一次，把验签的指令预算写进交易。
 */
export async function signAddressV2(tx, contractId, keypair) {
  const entries = tx.built?.operations?.[0]?.auth ?? [];
  if (entries.length === 0) {
    throw new Error("模拟没有给出授权条目");
  }
  for (const entry of entries) {
    const kind = credentialType(entry);
    if (kind !== "sorobanCredentialsAddressV2") {
      throw new Error(`需要 ADDRESS_V2，实际是 ${kind || "空"}`);
    }
  }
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
  return again.minResourceFee || "";
}

export function bytesToHex(value) {
  if (value instanceof Uint8Array) return Buffer.from(value).toString("hex");
  if (Buffer.isBuffer(value)) return value.toString("hex");
  throw new TypeError("链上字节不是 Uint8Array");
}

/** 一条 Decision 事件的预映像就是事件数据的 ScVal XDR。 */
export function entryHash(value) {
  return Buffer.from(hash(value.toXdr())).toString("hex");
}

/** 一条 Decision 事件。xdr 是浏览器自己做 SHA-256 的预映像。 */
export function eventRecord(event) {
  const data = scValToNative(event.value);
  return {
    xdr: Buffer.from(event.value.toXdr()).toString("base64"),
    prevHash: bytesToHex(data.prev_hash),
    seq: Number(data.seq),
    decision: Number(data.decision),
    reason: Number(data.reason),
    spentAfter: `${data.spent_after}`,
    amount: `${data.amount}`,
    txHash: event.txHash || "",
    hash: entryHash(event.value),
  };
}

/**
 * 按 seq 重算哈希链。
 * 第一条的 prev_hash 必须是 32 字节 0，之后每一条的 prev_hash 等于上一条的哈希。
 */
export function recomputeChain(events) {
  const rows = events
    .map((event) => ({
      data: scValToNative(event.value),
      value: event.value,
      txHash: event.txHash,
      ledger: event.ledger,
    }))
    .filter((row) => row.data && typeof row.data === "object" && "seq" in row.data)
    .sort((left, right) => Number(left.data.seq) - Number(right.data.seq));

  let previous = "0".repeat(64);
  const chain = [];
  for (const row of rows) {
    const prevHash = bytesToHex(row.data.prev_hash);
    if (prevHash !== previous) {
      throw new Error(
        `seq ${row.data.seq} 的 prev_hash 是 ${prevHash}，上一条哈希是 ${previous}`,
      );
    }
    const digest = entryHash(row.value);
    previous = digest;
    chain.push({
      seq: Number(row.data.seq),
      decision: Number(row.data.decision),
      reason: Number(row.data.reason),
      amount: `${row.data.amount}`,
      spentAfter: `${row.data.spent_after}`,
      hash: digest,
      txHash: row.txHash,
      ledger: row.ledger,
    });
  }
  return { head: rows.length === 0 ? previous : previous, rows: chain };
}

function decisionTopic(accountId) {
  return [
    xdr.ScVal.scvSymbol("spendguard_v1").toXdr("base64"),
    xdr.ScVal.scvSymbol("decision").toXdr("base64"),
    new Address(accountId).toScVal().toXdr("base64"),
  ];
}

/**
 * 用 getEvents 取出这个账户在策略合约上的 Decision 事件。
 * 测试网 RPC 把过宽的账本窗口直接返回成空列表，所以调用方要先用较窄的窗口。
 */
export async function fetchDecisionEvents(server, policyId, accountId, startLedger) {
  const filters = [
    {
      type: "contract",
      contractIds: [policyId],
      topics: [decisionTopic(accountId)],
    },
  ];
  const events = [];
  let cursor;
  let guard = 0;
  while (guard < 10) {
    guard += 1;
    const page = cursor
      ? await server.getEvents({ filters, cursor, limit: 100 })
      : await server.getEvents({ filters, startLedger, limit: 100 });
    events.push(...page.events);
    if (page.events.length < 100) break;
    cursor = page.cursor;
  }
  return events;
}

/** 从近到远试几个窗口。太宽的窗口在当前测试网 RPC 上会得到空列表。 */
export async function loadDecisionEvents(server, policyId, accountId, latestSequence) {
  const windows = [100, 500, 2_000, 5_000];
  let best = [];
  for (const span of windows) {
    const start = Math.max(1, latestSequence - span);
    try {
      const page = await fetchDecisionEvents(server, policyId, accountId, start);
      if (page.length > best.length) best = page;
    } catch {
      // 这个窗口失败就试下一个，不要把空列表当成链已经对上。
    }
  }
  return best;
}

function clientOptions(fee, rpcUrl) {
  return {
    rpcUrl,
    networkPassphrase: NETWORK,
    publicKey: fee.publicKey(),
    signTransaction: fee,
    allowHttp: false,
    timeoutInSeconds: 180,
  };
}

/**
 * 只给调用方展示自己这笔回执。
 * 放行付款不能用它：它不核对发事件的合约、主题和账户。
 */
export function decisionFrom(response) {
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
          amount: `${data.amount}`,
          merchant: typeof data.merchant === "string" ? data.merchant : "",
        };
      }
    }
  }
  return null;
}

/** 事件上的合约号是 32 字节哈希。策略合约的 C 地址要先解开再比。 */
function contractHex(value) {
  if (value == null) return "";
  const text = typeof value === "string" ? value : String(value);
  return text.toLowerCase();
}

/**
 * 只接受这个策略合约发出的 Decision。
 * 主题必须是 spendguard_v1、decision 和这个账户。数据里的账户也要一致。
 * 别的合约即使塞进同样的字段，也返回 null。
 */
export function readSpendGuardDecision(response, { policyId, accountId } = {}) {
  if (!policyId || !accountId) return null;
  let expected = "";
  try {
    expected = Buffer.from(StrKey.decodeContract(policyId)).toString("hex");
  } catch {
    return null;
  }
  const groups = response?.events?.contractEventsXdr || [];
  for (const group of groups) {
    for (const event of group || []) {
      if (contractHex(event?.contractId) !== expected) continue;
      const body = event?.body;
      if (!body || body.type !== "v0") continue;
      const topics = body.v0.topics || [];
      if (topics.length < 3) continue;
      let topicName = "";
      let topicKind = "";
      let topicAccount = "";
      try {
        topicName = scValToNative(topics[0]);
        topicKind = scValToNative(topics[1]);
        topicAccount = scValToNative(topics[2]);
      } catch {
        continue;
      }
      if (topicName !== "spendguard_v1" || topicKind !== "decision" || topicAccount !== accountId) {
        continue;
      }
      let data;
      try {
        data = scValToNative(body.v0.data);
      } catch {
        continue;
      }
      if (!data || typeof data !== "object" || !("decision" in data)) continue;
      if (data.smart_account !== accountId) continue;
      return {
        decision: Number(data.decision),
        reason: Number(data.reason),
        seq: Number(data.seq),
        spentAfter: `${data.spent_after}`,
        amount: `${data.amount}`,
        merchant: typeof data.merchant === "string" ? data.merchant : "",
        policyId,
        account: accountId,
        topicOk: true,
        policyOk: true,
      };
    }
  }
  return null;
}

/**
 * 把一笔已入账的交易收成商户能核对的付款。
 * 对不上策略合约、主题或账户时，不把事件里的 decision 当成允许。
 */
export function paymentFromTx(response, hash, binding) {
  const event = readSpendGuardDecision(response, binding);
  if (!event) {
    return {
      included: Boolean(response?.events),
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
  return { included: true, hash, ...event };
}

function explainFailure(response) {
  if (!response) return "没有拿到交易结果";
  const lines = [`状态 ${response.status}`];
  for (const diagnostic of response.diagnosticEventsXdr || []) {
    const event = diagnostic.event;
    const body = event?.body;
    if (!body || body.type !== "v0") continue;
    let data = "";
    try {
      data = JSON.stringify(scValToNative(body.v0.data));
    } catch {
      data = body.v0.data?.type || "";
    }
    lines.push(`诊断 ${data}`);
  }
  return lines.join("\n");
}

/**
 * 已部署的 SpendGuard。费用账户只付手续费。
 * 代理密钥只用于 attempt，所有者密钥用于白名单和收回。
 */
export class SpendGuard {
  constructor({ rpcUrl = RPC_URL, fee, owner, agent, tokenId, policyId, accountId }) {
    if (typeof rpcUrl === "string" && !rpcUrl.includes("testnet") && !rpcUrl.includes("localhost")) {
      throw new Error(`拒绝非测试网 RPC: ${rpcUrl}`);
    }
    this.rpcUrl = rpcUrl;
    this.server = new Server(rpcUrl);
    this.fee = fee;
    this.owner = owner;
    this.agent = agent;
    this.tokenId = tokenId;
    this.policyId = policyId;
    this.accountId = accountId;
  }

  static fromEnv(env) {
    return new SpendGuard({
      rpcUrl: env.STELLAR_RPC_URL || RPC_URL,
      fee: Keypair.fromSecret(env.FEE_SECRET),
      owner: Keypair.fromSecret(env.OWNER_SECRET),
      agent: Keypair.fromSecret(env.AGENT_SECRET),
      tokenId: env.TOKEN_CONTRACT_ID,
      policyId: env.POLICY_CONTRACT_ID,
      accountId: env.ACCOUNT_CONTRACT_ID,
    });
  }

  /**
   * 只读重算。不读取密钥，也不把临时账户写进文件。
   * 模拟读取需要一个已存在的测试网账户，所以向 Friendbot 申请一次。
   */
  static async readOnly({ rpcUrl = RPC_URL, tokenId, policyId, accountId }) {
    if (!tokenId || !policyId || !accountId) {
      throw new Error("只读重算需要代币、策略和账户三个合约号");
    }
    const fee = Keypair.random();
    const server = new Server(rpcUrl);
    await server.requestAirdrop(fee.publicKey());
    return new SpendGuard({
      rpcUrl,
      fee,
      owner: fee,
      agent: fee,
      tokenId,
      policyId,
      accountId,
    });
  }

  async contract(contractId) {
    return Client.from({
      ...clientOptions(this.fee, this.rpcUrl),
      contractId,
      server: this.server,
    });
  }

  async submit(tx, label) {
    const sent = await tx.signAndSend();
    const response = sent.getTransactionResponse;
    if (!response || response.status !== Api.GetTransactionStatus.SUCCESS) {
      throw new Error(`${label} 没有成功入账\n${explainFailure(response)}`);
    }
    return {
      hash: response.txHash,
      ledger: response.ledger,
      sent,
      response,
      decision: Number.isFinite(Number(sent.result)) ? Number(sent.result) : null,
      event: decisionFrom(response),
    };
  }

  async mint(to, amount) {
    const token = await this.contract(this.tokenId);
    const tx = await token.mint({ to, amount });
    return this.submit(tx, "铸造");
  }

  async allowMerchant(merchant) {
    const account = await this.contract(this.accountId);
    const tx = await account.allow_merchant({ merchant });
    await signAddressV2(tx, this.accountId, this.owner);
    return this.submit(tx, "白名单");
  }

  async revokeMerchant(merchant) {
    const account = await this.contract(this.accountId);
    const tx = await account.revoke_merchant({ merchant });
    await signAddressV2(tx, this.accountId, this.owner);
    return this.submit(tx, "移出白名单");
  }

  async attempt(merchant, amount) {
    const account = await this.contract(this.accountId);
    const tx = await account.attempt({ merchant, amount });
    const resourceFee = await signAddressV2(tx, this.accountId, this.agent);
    const done = await this.submit(tx, "attempt");
    return { ...done, resourceFee };
  }

  async recover(to, amount) {
    const account = await this.contract(this.accountId);
    const tx = await account.recover({ to, amount });
    await signAddressV2(tx, this.accountId, this.owner);
    return this.submit(tx, "收回");
  }

  async auditHead() {
    const policy = await this.contract(this.policyId);
    const head = (await policy.audit_head({ smart_account: this.accountId })).result;
    return {
      seq: Number(head.seq),
      head: bytesToHex(head.head),
    };
  }

  async balances() {
    const token = await this.contract(this.tokenId);
    const account = (await token.balance({ id: this.accountId })).result;
    return { account: `${account}` };
  }

  async balanceOf(address) {
    const token = await this.contract(this.tokenId);
    return `${(await token.balance({ id: address })).result}`;
  }

  /**
   * 从 getEvents 重算到 audit_head。对不上就抛错。
   */
  async recompute(startLedger) {
    let events = await fetchDecisionEvents(
      this.server,
      this.policyId,
      this.accountId,
      startLedger,
    );
    if (events.length === 0) {
      const latest = await this.server.getLatestLedger();
      events = await loadDecisionEvents(
        this.server,
        this.policyId,
        this.accountId,
        latest.sequence,
      );
    }
    const chain = recomputeChain(events);
    const stored = await this.auditHead();
    if (chain.rows.length === 0) {
      throw new Error("getEvents 没有取回 Decision 事件");
    }
    if (chain.head !== stored.head) {
      throw new Error(
        `重算链头 ${chain.head}，合约链头 ${stored.head}，序号 ${stored.seq}`,
      );
    }
    if (chain.rows[chain.rows.length - 1].seq !== stored.seq) {
      throw new Error(`重算序号 ${chain.rows.at(-1).seq}，合约序号 ${stored.seq}`);
    }
    return { ...chain, stored };
  }

  /** 页面要的预算、白名单和余额。失败就抛错，调用方不能当成 0。 */
  async snapshot(merchants) {
    const policy = await this.contract(this.policyId);
    const token = await this.contract(this.tokenId);
    const config = (await policy.get_config({ smart_account: this.accountId })).result;
    const remaining = (await policy.remaining_budget({ smart_account: this.accountId })).result;
    const head = await this.auditHead();
    const accountBalance = `${(await token.balance({ id: this.accountId })).result}`;
    const rows = [];
    for (const merchant of merchants) {
      const allowed = (
        await policy.is_merchant_allowed({
          smart_account: this.accountId,
          merchant: merchant.address,
        })
      ).result;
      const balance = `${(await token.balance({ id: merchant.address })).result}`;
      rows.push({
        id: merchant.id,
        label: merchant.label,
        address: merchant.address,
        allowed: Boolean(allowed),
        balance,
      });
    }
    return {
      dailyLimit: `${config.daily_limit}`,
      spent: `${config.spent}`,
      remaining: `${remaining}`,
      dayIndex: Number(config.day_index),
      auditSeq: head.seq,
      auditHead: head.head,
      accountBalance,
      merchants: rows,
    };
  }

  /** 给浏览器的事件材料。哈希由浏览器自己算，这里的 hash 只是对照。 */
  async decisionFeed(startLedger) {
    const latest = await this.server.getLatestLedger();
    const hinted = Number(startLedger);
    const near =
      Number.isInteger(hinted) && latest.sequence - hinted <= 5_000 && latest.sequence - hinted >= 0;
    let events = near
      ? await fetchDecisionEvents(this.server, this.policyId, this.accountId, hinted)
      : [];
    if (events.length === 0) {
      events = await loadDecisionEvents(
        this.server,
        this.policyId,
        this.accountId,
        latest.sequence,
      );
    }
    const stored = await this.auditHead();
    return {
      storedSeq: stored.seq,
      storedHead: stored.head,
      events: events.map(eventRecord).sort((left, right) => left.seq - right.seq),
    };
  }
}
