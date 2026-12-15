// 本机的按次付费商户。它不是链上合约，也不收主网资产。
// 只有查到一笔已入账、decision 为允许、且商户和金额都与报价一致的 attempt，才返回数据。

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

/**
 * 启动本地商户。lookup 负责按交易哈希读取链上结果，调用方不能把决策直接塞进请求。
 * 返回的 server 已经在监听。
 */
export function startMerchant({ port = 0, jobs, merchants, lookup }) {
  const quotes = new Map(
    jobs.map((job) => [
      job.id,
      {
        id: job.id,
        merchant: merchants[job.merchantKey],
        amount: job.amount,
        payload: job.payload,
      },
    ]),
  );
  const server = createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    try {
      if (req.method === "GET" && url.pathname === "/health") {
        sendJson(res, 200, { ok: true, mock: true });
        return;
      }
      if (req.method === "POST" && url.pathname === "/call") {
        const body = await readBody(req);
        const quote = quotes.get(body.job);
        const chain = await lookup(body.txHash);
        const outcome = fulfill(quote, chain);
        sendJson(res, outcome.status, outcome.body);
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
