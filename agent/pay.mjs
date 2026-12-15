// 规则代理。每一笔都调用智能账户的 attempt，由代理密钥签名。
// 这里不预判预算，也不调用 transfer、mint 或 recover。

/**
 * 先付款，再把交易哈希交给本地商户。商户自己查链。
 * guard.attempt 内部只用代理密钥。
 */
export async function payAndCall({ guard, baseUrl, job, merchants }) {
  if (typeof guard?.attempt !== "function") {
    throw new Error("代理只能通过 attempt 付款");
  }
  const merchant = merchants[job.merchantKey];
  if (!merchant) throw new Error(`没有商户 ${job.merchantKey}`);
  const paid = await guard.attempt(merchant, job.amount);
  const response = await fetch(`${baseUrl}/call`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ job: job.id, txHash: paid.hash }),
  });
  let body = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }
  return {
    id: job.id,
    title: job.title,
    merchant,
    amount: `${job.amount}`,
    hash: paid.hash,
    ledger: paid.ledger ?? null,
    decision: paid.decision,
    reason: paid.event?.reason ?? null,
    httpStatus: response.status,
    api: body,
  };
}

/**
 * 按规则表顺序跑完。拒绝的报价也会提交 attempt，不能在本地跳过。
 */
export async function runJobs({ guard, baseUrl, jobs, merchants }) {
  const cases = [];
  for (const job of jobs) {
    cases.push(await payAndCall({ guard, baseUrl, job, merchants }));
  }
  return cases;
}
