// 演示页面的本机服务。密钥留在这个进程里，浏览器只拿到状态和交易哈希。
// 提交失败时 included 为 false，不把模拟结果说成已经入账。

import { createServer } from "node:http";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { S1_AMOUNT, S2_AMOUNT, S3_AMOUNT } from "../client/spendguard.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const webDir = join(root, "web");

const FILES = {
  "/": "index.html",
  "/index.html": "index.html",
  "/app.js": "app.js",
  "/style.css": "style.css",
  "/copy.mjs": "copy.mjs",
};

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

const SCENES = {
  s1: { who: "A", amount: S1_AMOUNT, label: "支付给商户 A，0.4" },
  s2: { who: "A", amount: S2_AMOUNT, label: "再支付给商户 A，0.7" },
  s3: { who: "B", amount: S3_AMOUNT, label: "支付给商户 B，0.1" },
  recover: { who: "B", amount: S3_AMOUNT, label: "所有者收回 0.1", owner: true },
};

function sendJson(res, status, body) {
  const raw = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(raw);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 4096) {
        reject(new Error("请求太大"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (error) {
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function merchantList(merchants) {
  return [
    { id: "A", label: "商户 A", address: merchants.A },
    { id: "B", label: "商户 B", address: merchants.B },
  ];
}

/**
 * 真正提交。抛错或没有哈希都算没有入账。
 */
export async function performPay(guard, scene, merchants) {
  const spec = SCENES[scene];
  if (!spec || !merchants[spec.who]) {
    return {
      status: 400,
      body: { included: false, hash: null, message: "这次没有新的链上记录" },
    };
  }
  try {
    const merchant = merchants[spec.who];
    const done = spec.owner
      ? await guard.recover(merchant, spec.amount)
      : await guard.attempt(merchant, spec.amount);
    if (!done || typeof done.hash !== "string" || done.hash.length === 0) {
      return {
        status: 502,
        body: { included: false, hash: null, message: "这次没有新的链上记录" },
      };
    }
    return {
      status: 200,
      body: {
        included: true,
        hash: done.hash,
        decision: done.decision,
        event: done.event,
        ledger: done.ledger,
        scene,
        label: spec.label,
      },
    };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.error(`支付没有入账：${detail.split("\n")[0]}`);
    return {
      status: 502,
      body: { included: false, hash: null, message: "这次没有新的链上记录" },
    };
  }
}

function readRecord(recordPath) {
  try {
    return JSON.parse(readFileSync(recordPath, "utf8"));
  } catch {
    return {};
  }
}

/** 已提交的测试网记录只能读，不能被当场演示改写。 */
export function assertLiveRecordPath(recordPath) {
  const normalized = String(recordPath || "").replaceAll("\\", "/");
  const frozen = ["day16-results.json", "day18-results.json", "day19-page.json", "agent-demo.json", "rehearsal-page.json"];
  if (frozen.some((name) => normalized.endsWith(`/${name}`) || normalized === name)) {
    throw new Error("不能写入已提交的测试网记录");
  }
}

/** 只有记录里的账户和当前账户相同，才沿用里面的支付。 */
export function paymentsForAccount(record, accountId) {
  if (!record || !accountId || record.account !== accountId) return [];
  return Array.isArray(record.payments) ? record.payments : [];
}

function writeRecord(recordPath, meta, payments) {
  if (!recordPath) return;
  assertLiveRecordPath(recordPath);
  mkdirSync(dirname(recordPath), { recursive: true });
  const current = readRecord(recordPath);
  const sameAccount = !current.account || !meta.account || current.account === meta.account;
  const base = sameAccount ? current : {};
  writeFileSync(
    recordPath,
    `${JSON.stringify({ ...base, ...meta, payments }, null, 2)}\n`,
  );
}

/**
 * 在本机端口上提供页面和三个按钮的接口。
 * 返回已经在监听的 server。调用方不要 unref，这样进程会留着。
 */
export function startServer({ guard, merchants, port, recordPath, meta = {} }) {
  if (recordPath) assertLiveRecordPath(recordPath);
  const existing = readRecord(recordPath);
  const payments = paymentsForAccount(existing, meta.account);
  let paying = false;
  if (recordPath && Object.keys(existing).length === 0) {
    writeRecord(recordPath, meta, payments);
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    try {
      if (req.method === "GET" && url.pathname === "/api/state") {
        const state = await guard.snapshot(merchantList(merchants));
        sendJson(res, 200, { ...state, payments });
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/events") {
        const feed = await guard.decisionFeed();
        sendJson(res, 200, feed);
        return;
      }
      if (req.method === "POST" && url.pathname === "/api/pay") {
        if (paying) {
          sendJson(res, 409, {
            included: false,
            hash: null,
            message: "上一笔还没有入账",
          });
          return;
        }
        const body = await readBody(req);
        paying = true;
        try {
          const outcome = await performPay(guard, body.scene, merchants);
          if (outcome.body.included) {
            payments.push({
              scene: outcome.body.scene,
              label: outcome.body.label,
              hash: outcome.body.hash,
              decision: outcome.body.decision,
              event: outcome.body.event,
              ledger: outcome.body.ledger,
            });
            writeRecord(recordPath, meta, payments);
            console.log(`入账 ${outcome.body.label} ${outcome.body.hash}`);
          }
          sendJson(res, outcome.status, outcome.body);
        } finally {
          paying = false;
        }
        return;
      }
      if (req.method === "GET" && FILES[url.pathname]) {
        const name = FILES[url.pathname];
        const file = readFileSync(join(webDir, name));
        const ext = name.includes(".") ? name.slice(name.lastIndexOf(".")) : ".html";
        res.writeHead(200, {
          "content-type": TYPES[ext] || "application/octet-stream",
          "cache-control": "no-store",
        });
        res.end(file);
        return;
      }
      sendJson(res, 404, { included: false, message: "没有这个地址" });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      console.error(`接口失败 ${url.pathname}：${detail.split("\n")[0]}`);
      if (!res.headersSent) {
        sendJson(res, 502, {
          included: false,
          ok: false,
          hash: null,
          message: "这次没有新的链上记录",
        });
      }
    }
  });

  return new Promise((resolve, reject) => {
    server.on("error", reject);
    server.listen(port, "127.0.0.1", () => {
      resolve(server);
    });
  });
}

const isMain = process.argv[1] && process.argv[1].endsWith("server.mjs");
if (isMain) {
  console.error("请用 npm run demo 启动页面。这个文件自己不读密钥。");
  process.exit(1);
}
