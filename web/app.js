// 演示页面。签名留在服务端。这里只展示状态，并用事件的 XDR 自己算 SHA-256。

import {
  allowlistCopy,
  formatAmount,
  headPreview,
  nextHash,
  payNotice,
  recomputeVerdict,
  sceneUnlocked,
  scenesFromEvents,
} from "./copy.mjs";

const buttons = [...document.querySelectorAll("button[data-scene]")];
const notice = document.querySelector("#notice");
const banner = document.querySelector("#banner");
const remaining = document.querySelector("#remaining");
const spent = document.querySelector("#spent");
const allowlist = document.querySelector("#allowlist");
const allowlistDetail = document.querySelector("#allowlist-detail");
const balances = document.querySelector("#balances");
const txs = document.querySelector("#txs");
const recompute = document.querySelector("#recompute");
const headPreviewEl = document.querySelector("#head-preview");
const headFull = document.querySelector("#head-full");
const recomputeDetail = document.querySelector("#recompute-detail");

let pending = false;
let allowlistEmpty = true;
let lastHash = "";
let payments = [];

function landedScenes() {
  return payments.filter((payment) => payment.hash && payment.scene).map((payment) => payment.scene);
}

function setBusy(busy) {
  pending = busy;
  const landed = landedScenes();
  for (const button of buttons) {
    const scene = button.dataset.scene;
    button.disabled = busy || !sceneUnlocked(scene, landed);
  }
}

function showNotice(text) {
  notice.textContent = text || "";
}

function rememberHash(hash) {
  lastHash = hash || lastHash;
}

function renderPayments() {
  txs.replaceChildren();
  if (payments.length === 0) {
    const item = document.createElement("li");
    item.className = "empty";
    item.textContent = "还没有点击。";
    txs.append(item);
    return;
  }
  for (const payment of payments) {
    const item = document.createElement("li");
    const link = document.createElement("a");
    link.href = `https://stellar.expert/explorer/testnet/tx/${payment.hash}`;
    link.target = "_blank";
    link.rel = "noreferrer";
    link.textContent = payment.hash;
    const label = document.createElement("div");
    label.textContent = payment.label || payment.scene || "交易";
    const reason = payment.event?.reason;
    const decision = payment.decision;
    const detail = document.createElement("div");
    detail.textContent = `decision ${decision ?? "—"} · reason ${reason ?? "—"}`;
    item.append(label, link, detail);
    txs.append(item);
  }
}

function renderState(state) {
  remaining.textContent = formatAmount(state.remaining);
  spent.textContent = `已花 ${formatAmount(state.spent)} · 上限 ${formatAmount(state.dailyLimit)}`;
  const copy = allowlistCopy(state.merchants);
  allowlistEmpty = copy.empty;
  allowlist.textContent = copy.text;
  banner.hidden = !copy.empty;
  banner.textContent = copy.empty ? "还没有商户" : "";
  allowlistDetail.replaceChildren();
  balances.replaceChildren();
  const accountItem = document.createElement("li");
  accountItem.textContent = `账户 ${formatAmount(state.accountBalance)}`;
  balances.append(accountItem);
  for (const merchant of state.merchants || []) {
    const row = document.createElement("li");
    row.textContent = `${merchant.label} ${merchant.allowed ? "在名单里" : "不在名单里"}`;
    allowlistDetail.append(row);
    const balance = document.createElement("li");
    balance.textContent = `${merchant.label} ${formatAmount(merchant.balance)}`;
    balances.append(balance);
  }
  headPreviewEl.textContent = headPreview(state.auditHead);
  headFull.textContent = state.auditHead || "—";
  if (Array.isArray(state.payments) && state.payments.length > payments.length) {
    payments = state.payments;
    const latest = payments[payments.length - 1];
    if (latest?.hash) lastHash = latest.hash;
    renderPayments();
  }
}

function eventLabel(row) {
  if (Number(row.reason) === 5) return "超过当日预算";
  if (Number(row.reason) === 4) return "商户不在白名单";
  if (Number(row.decision) === 1) return "允许";
  if (Number(row.decision) === 3) return "所有者收回";
  return `序号 ${row.seq}`;
}

function paintVerdict(verdict, detail) {
  recompute.textContent = verdict.text;
  recompute.className = `verdict ${verdict.fresh ? "neutral" : verdict.ok ? "ok" : "fail"}`;
  recomputeDetail.textContent = detail || "";
}

async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function decodeBase64(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** 浏览器自己哈希 XDR。服务端给的 hash 不参与结论。 */
export async function hashFeed(feed) {
  const events = [];
  for (const row of feed.events || []) {
    const hash = await sha256Hex(decodeBase64(row.xdr));
    events.push({ prevHash: row.prevHash, hash, seq: row.seq });
  }
  return recomputeVerdict({
    storedSeq: feed.storedSeq,
    storedHead: feed.storedHead,
    events,
  });
}

async function refresh() {
  const stateResponse = await fetch("/api/state");
  if (!stateResponse.ok) {
    showNotice("读不到链上状态。页面上的数字不是新的结果，也没有新的链上记录。");
    paintVerdict({ ok: false, fresh: false, text: "重算不通过" }, "没有拿到状态，不能当成通过。");
    return;
  }
  renderState(await stateResponse.json());
  const eventsResponse = await fetch("/api/events");
  if (!eventsResponse.ok) {
    paintVerdict({ ok: false, fresh: false, text: "重算不通过" }, "没有拿到事件，不能当成通过。");
    return;
  }
  const feed = await eventsResponse.json();
  if (Array.isArray(feed.events) && feed.events.length > 0) {
    const scenes = scenesFromEvents(feed.events);
    payments = feed.events.map((row, index) => ({
      scene: scenes[index],
      label: eventLabel(row),
      hash: row.txHash,
      decision: row.decision,
      event: { reason: row.reason, decision: row.decision },
    }));
    const latest = payments[payments.length - 1];
    if (latest?.hash) lastHash = latest.hash;
    renderPayments();
  }
  const verdict = await hashFeed(feed);
  const detail = verdict.fresh
    ? "链头还是全 0。点击之后这里会变成通过或不通过。"
    : `序号 ${feed.storedSeq} · 浏览器算出的链头 ${verdict.ok ? "与合约一致" : "与合约不一致"}`;
  paintVerdict(verdict, detail);
  if (!verdict.fresh) {
    headPreviewEl.textContent = headPreview(feed.storedHead);
    headFull.textContent = feed.storedHead || "—";
  }
}

async function pay(scene) {
  if (pending) return;
  const previous = lastHash;
  setBusy(true);
  showNotice("正在提交，等入账。");
  try {
    const response = await fetch("/api/pay", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scene }),
    });
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    const note = payNotice(body, allowlistEmpty);
    if (!response.ok) note.included = false;
    lastHash = nextHash(previous, note);
    showNotice(note.text);
    if (note.included) {
      payments = [
        ...payments,
        {
          scene,
          label: body.label,
          hash: note.hash,
          decision: body.decision,
          event: body.event,
        },
      ];
      renderPayments();
    } else {
      rememberHash(previous);
    }
  } catch {
    lastHash = previous;
    showNotice("这次没有新的链上记录。上一次成功的哈希还留在页面上。");
  }
  try {
    await refresh();
  } catch {
    paintVerdict({ ok: false, fresh: false, text: "重算不通过" }, "刷新失败，不能当成通过。");
  }
  setBusy(false);
}

for (const button of buttons) {
  button.addEventListener("click", () => {
    pay(button.dataset.scene);
  });
}

refresh()
  .catch(() => {
    showNotice("读不到链上状态。页面上的数字不是新的结果。");
    paintVerdict({ ok: false, fresh: false, text: "重算不通过" }, "没有拿到事件，不能当成通过。");
  })
  .finally(() => {
    if (!pending) setBusy(false);
  });
