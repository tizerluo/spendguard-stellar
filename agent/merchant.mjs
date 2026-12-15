// 本机的按次付费商户。它不是链上合约，也不收主网资产。
// 放行前要核对：事件来自这个策略合约，主题是 spendguard_v1 decision，账户与报价一致，
// 商户和金额也与报价一致。同一笔交易哈希只用一次。

import { randomBytes } from "node:crypto";
import { createServer } from "node:http";

/**
 * 根据链上付款决定 HTTP 结果。
 * 拒绝、没入账、商户或金额对不上，都是 402，并且不带数据。
 */
export function fulfill(quote, chain) {
  const refused = (message) => ({
    status: 402,
    body: {
      paid: false,
      data: null,
      message,
      hash: chain?.hash || null,
      decision: chain?.decision ?? null,
      reason: chain?.reason ?? null,
    },
  });
  if (!quote) return refused("没有这笔报价");
  if (!chain?.included || typeof chain.hash !== "string" || chain.hash.length === 0) {
    return refused("没有链上付款");
  }
  // 只认这个策略合约发出的 Decision。相似字段来自别的合约时，不能放行。
  if (chain.policyOk !== true || chain.topicOk !== true || chain.policyId !== quote.policy) {
    return refused("事件不是这个策略合约的 Decision");
  }
  if (!quote.account || chain.account !== quote.account) {
    return refused("事件不属于这个账户");
  }
  if (Number(chain.decision) !== 1) return refused("链上拒绝，不返回数据");
  if (chain.merchant !== quote.merchant) return refused("付款商户和报价不一致");
  try {
    if (BigInt(chain.amount) !== BigInt(quote.amount)) return refused("付款金额和报价不一致");
  } catch {
    return refused("付款金额和报价不一致");
  }
  return {
    status: 200,
    body: {
      paid: true,
      data: quote.payload,
      hash: chain.hash,
      decision: 1,
      reason: Number(chain.reason) || 0,
    },
  };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text ? JSON.parse(text) : {});
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, body) {
  const raw = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(raw),
  });
  res.end(raw);
}

/** 交易哈希只按小写的 64 位十六进制比较和记录。大小写不同仍是同一笔。 */
export function normalizeTxHash(value) {
  if (typeof value !== "string") return null;
  const hash = value.trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hash)) return null;
  return hash;
}

function issueQuote(job, merchants, accountId, policyId) {
  return {
    id: randomBytes(16).toString("hex"),
    nonce: randomBytes(16).toString("hex"),
    job: job.id,
    merchant: merchants[job.merchantKey],
    amount: job.amount,
    account: accountId,
    policy: policyId,
    payload: job.payload,
  };
}

/**
 * 启动本地商户。lookup 负责按交易哈希读取链上结果，调用方不能把决策直接塞进请求。
 * 每张报价带一次性口令。用过的交易哈希放在内存集合里，再次使用直接 402。
 * 查链之前先占住哈希，核对失败再放开，避免两笔并发请求都放行。
 * 返回的 server 已经在监听。
 */
export function startMerchant({ port = 0, jobs, merchants, lookup, accountId, policyId }) {
  const byJob = new Map(jobs.map((job) => [job.id, job]));
  const quotes = new Map();
  const used = new Set();
  const server = createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    try {
      if (req.method === "GET" && url.pathname === "/health") {
        sendJson(res, 200, { ok: true, mock: true });
        return;
      }
      if (req.method === "POST" && url.pathname === "/quote") {
        const body = await readBody(req);
        const job = byJob.get(body.job);
        if (!job) {
          sendJson(res, 402, { paid: false, data: null, message: "没有这笔报价" });
          return;
        }
        const quote = issueQuote(job, merchants, accountId, policyId);
        quotes.set(quote.id, quote);
        sendJson(res, 200, {
          id: quote.id,
          nonce: quote.nonce,
          job: quote.job,
          merchant: quote.merchant,
          amount: `${quote.amount}`,
        });
        return;
      }
      if (req.method === "POST" && url.pathname === "/call") {
        const body = await readBody(req);
        const quote = quotes.get(body.quoteId);
        if (!quote || body.nonce !== quote.nonce) {
          sendJson(res, 402, { paid: false, data: null, message: "报价口令不对" });
          return;
        }
        const requested = normalizeTxHash(body.txHash);
        if (!requested) {
          sendJson(res, 402, { paid: false, data: null, hash: null, message: "交易哈希无效" });
          return;
        }
        // 重放同一笔 Allow 不再查链，也不再放行。大小写不同也算同一笔。
        if (used.has(requested)) {
          sendJson(res, 402, {
            paid: false,
            data: null,
            hash: requested,
            message: "这笔交易已经用过",
          });
          return;
        }
        // 先占住，再去查链。中间不能有 await，否则两笔并发会都通过检查。
        used.add(requested);
        try {
          const chain = await lookup(body.txHash);
          const lookedUp = normalizeTxHash(chain?.hash);
          if (!lookedUp || lookedUp !== requested) {
            used.delete(requested);
            sendJson(res, 402, {
              paid: false,
              data: null,
              hash: requested,
              message: "交易哈希和链上结果不一致",
            });
            return;
          }
          const outcome = fulfill(quote, { ...chain, hash: lookedUp });
          if (outcome.status === 200) {
            quotes.delete(quote.id);
          } else {
            used.delete(requested);
          }
          sendJson(res, outcome.status, outcome.body);
        } catch (error) {
          used.delete(requested);
          throw error;
        }
        return;
      }
      sendJson(res, 404, { paid: false, data: null, message: "没有这个路径" });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      sendJson(res, 402, { paid: false, data: null, message });
    }
  });
  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => resolve(server));
  });
}
