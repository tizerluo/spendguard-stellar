# README 大纲

实现阶段把本大纲写成仓库根目录的 `README.md`。根 README 不在本设计分支里。大纲先写中文，再写英文。两份章节对齐，方便评委和队内同时阅读。

交易哈希和合约号留空，到测试网彩排成功后再填。不要编造。

---

## 中文

### 这是什么

SpendGuard 是 Stellar 测试网上的一个智能账户。用户把每日预算和商户白名单写在链上，再把一把权限很窄的密钥交给 AI 代理。代理可以支付，但超出当日预算，或付给不在名单上的商户时，代币不会转出。允许和拒绝都会留下一笔已入账的交易和一条可重算的哈希链事件。

### 给谁用

给愿意让代理自动付小额费用、但不愿意把一整只钱包交给代理的人。典型场景是代理按次购买 API 或工具。演示使用测试网代币，没有真实资金。

### 设计来源声明

规则引擎和哈希链审计日志的想法，来自一个此前的私人项目：用规则约束 x402 付款，并把每一次决定接进哈希链。那个项目不是本仓库。

本黑客松的全部代码在提交窗口内编写。窗口开始于 2026-12-14 16:00 UTC。窗口开始之前，本仓库只有 `docs/design/` 下的设计文档，没有合约、客户端、前端或包文件。

### 如何运行

需要：

- Rust 与 Cargo
- Stellar CLI 30.0.1
- Node.js 22.20 或更新
- 能访问 Stellar 测试网的网络

不需要 Docker，不需要主网账户。

然后在仓库根目录执行下面这一条命令。

### 环境变量

只列出名字。值由 `npm run demo` 在本地生成，或由运行的人写入 gitignored 的 `.env`。README 和 `.env.example` 里不放真实密钥。

| 名字 | 含义 |
| --- | --- |
| `STELLAR_NETWORK` | 固定为 `testnet` |
| `STELLAR_RPC_URL` | 测试网 RPC。默认 `https://soroban-testnet.stellar.org` |
| `STELLAR_NETWORK_PASSPHRASE` | 不手写。程序从 `@stellar/stellar-sdk` 的 `Networks.TESTNET` 读取 |
| `TOKEN_CONTRACT_ID` | 演示代币。首次部署后由脚本写回 |
| `POLICY_CONTRACT_ID` | SpendGuard 策略 |
| `ACCOUNT_CONTRACT_ID` | 智能账户 |
| `FEE_SECRET` | 只付手续费的测试网密钥。本地生成 |
| `OWNER_SECRET` | 所有者 Ed25519 种子。本地生成 |
| `AGENT_SECRET` | 代理 Ed25519 种子。本地生成 |
| `MERCHANT_A` | 白名单商户地址。脚本部署后写回 |
| `MERCHANT_B` | 非白名单对照地址 |

没有主网变量。脚本若发现 `STELLAR_NETWORK` 不是 `testnet`，应当拒绝启动。

### 一条启动命令

```bash
npm run demo
```

它编译合约、部署到测试网、铸造演示代币、设好 1 个代币的每日上限和商户 A，然后打开 `http://localhost:5173`。

### 测试网合约与交易

彩排之后填入。评委用这些哈希自行核对，不依赖网页文案。

| 项目 | 测试网标识 |
| --- | --- |
| 演示代币 | （待填） |
| 策略合约 | （待填） |
| 智能账户 | （待填） |
| S1 限额内 0.4，Allow | （待填交易哈希） |
| S2 超预算 0.7，Deny reason 5 | （待填交易哈希） |
| S3 非白名单 0.1，Deny reason 4 | （待填交易哈希） |

预期与 `docs/design/test-plan.md` 的表格一致。三笔交易都应当是成功入账。只有 S1 改变代币余额。

### 安全边界

仅测试网。合约和 Smart Account Kit 都没有面向主网资金的审计结论。不要向这些合约转入任何你在意的资产。所有者密钥可以收回资金；代理密钥不可以。

---

## English

### What it is

SpendGuard is a Stellar testnet smart account. The user sets a daily budget and a merchant allowlist on-chain, then gives an AI agent a narrowly scoped key. The agent can pay, but tokens do not move when the payment is over the day's budget or the merchant is not on the list. Both an approval and a rejection are included transactions, and each appends a recomputable hash-chained event.

### Who it is for

Someone who will let an agent pay small charges and will not hand the agent a whole wallet. The usual case is an agent buying an API call or a tool. The demo uses testnet tokens and no real funds.

### Where the design came from

The rule engine and the hash-chained audit log come from a prior private project: rules constrained x402 payments, and each decision was linked into a hash chain. That project is not this repository.

All hackathon code is written during the submission window. The window starts at 2026-12-14 16:00 UTC. Before that, this repository contained only the design notes under `docs/design/`. It had no contracts, client, frontend, or package files.

### How to run

Install:

- Rust and Cargo
- Stellar CLI 30.0.1
- Node.js 22.20 or newer
- Network access to Stellar testnet

Docker is not required. A mainnet account is not required.

Then run the single command below from the repository root.

### Environment variables

Names only. `npm run demo` generates values locally, or the operator writes them into a gitignored `.env`. The README and `.env.example` contain no live secrets.

| Name | Meaning |
| --- | --- |
| `STELLAR_NETWORK` | Always `testnet` |
| `STELLAR_RPC_URL` | Testnet RPC. Default `https://soroban-testnet.stellar.org` |
| `STELLAR_NETWORK_PASSPHRASE` | Not hardcoded. Read from `Networks.TESTNET` in `@stellar/stellar-sdk` |
| `TOKEN_CONTRACT_ID` | Demo token. Written by the first deploy |
| `POLICY_CONTRACT_ID` | SpendGuard policy |
| `ACCOUNT_CONTRACT_ID` | Smart account |
| `FEE_SECRET` | Testnet key that only pays fees. Generated locally |
| `OWNER_SECRET` | Owner Ed25519 seed. Generated locally |
| `AGENT_SECRET` | Agent Ed25519 seed. Generated locally |
| `MERCHANT_A` | Allowlisted merchant. Written after deploy |
| `MERCHANT_B` | Control merchant, not allowlisted |

There is no mainnet variable. The script refuses to start unless `STELLAR_NETWORK` is `testnet`.

### One command

```bash
npm run demo
```

It builds the contracts, deploys them to testnet, mints the demo token, sets a daily budget of 1 token and merchant A, and serves `http://localhost:5173`.

### Testnet contracts and transactions

Fill these in after the dress rehearsal. Judges check the hashes themselves.

| Item | Testnet id |
| --- | --- |
| Demo token | (to be filled) |
| Policy contract | (to be filled) |
| Smart account | (to be filled) |
| S1 in-budget 0.4, Allow | (transaction hash) |
| S2 over budget 0.7, Deny reason 5 | (transaction hash) |
| S3 non-allowlisted 0.1, Deny reason 4 | (transaction hash) |

Outcomes match the table in `docs/design/test-plan.md`. All three transactions are included successfully. Only S1 moves tokens.

### Safety boundary

Testnet only. Neither these contracts nor the Smart Account Kit carry an audit conclusion that would cover mainnet funds. Do not send assets you care about to these contracts. The owner key can recover funds. The agent key cannot.
