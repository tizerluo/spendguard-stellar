# SpendGuard for Stellar

## 中文

### 这是什么

SpendGuard 是 Stellar 测试网上的一个智能账户。用户把每日预算和商户白名单写在链上，再把一把权限很窄的密钥交给 AI 代理。代理可以支付，但超出当日预算，或付给不在名单上的商户时，代币不会转出。允许和拒绝都会留下一笔已入账的交易和一条可重算的哈希链事件。

### 给谁用

给愿意让代理自动付小额费用、但不愿意把一整只钱包交给代理的人。典型场景是代理按次购买 API 或工具。演示使用测试网代币，没有真实资金。

### 设计来源声明

规则引擎和哈希链审计日志的想法，来自一个此前的私人项目：用规则约束 x402 付款，并把每一次决定接进哈希链。那个项目不是本仓库。

提交窗口从 **2026-12-14 16:00 UTC** 开始。窗口开始之前的设计工作如下：

- 设计说明写在分支 `design/spendguard-plan` 的提交 `6d4d037`（2026-12-13），文件在 `docs/design/`。内容包括架构、合约接口、演示脚本、日程、README 大纲、风险和测试计划。
- 仓库默认分支 `main` 当时只有空的初始提交 `ded586c`（2026-12-13），**不包含**那份设计提交。本工作分支从 `main` 拉出，没有合并、变基或摘取设计分支的提交，因此 `6d4d037` 不是本分支的祖先。
- 本分支的第一笔提交 `fc2e3051f56f39fd32f90ff6df2fa4a077fbd714` 发生在 **2026-12-15 04:07:57 UTC**，只是把那些设计文本复制进 `docs/design/`。复制发生在窗口开始之后。
- 合约、客户端、测试和 `package.json` 都写在这第一笔提交之后，也就是窗口之内。窗口开始之前，本分支没有合约、客户端、前端或包文件。

### 如何运行

需要：

- Rust 与 Cargo。`soroban-sdk` 30.0.0 要求至少 1.91.0。Stellar CLI 30.0.1 拒绝用 1.91.0 编译合约，所以本仓库把工具链钉在 **1.92.0**，目标 `wasm32v1-none`。
- Stellar CLI 30.0.1
- Node.js 22.20 或更新
- 能访问 Stellar 测试网的网络

不需要 Docker，不需要主网账户。

然后在仓库根目录执行：

```bash
npm run demo
```

这条命令会检查 Node 与 CLI 版本，拒绝非 `testnet`，在本地生成 gitignore 的 `.env`（不打印密钥），用 Friendbot 给费用账户打测试网 XLM，编译并部署演示代币、策略合约和智能账户，铸造代币，把商户 A 加入白名单，再提交三笔支付。网页 `http://localhost:5173` 还没接上，这条命令现在只完成链上部分。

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

没有主网变量。脚本若发现 `STELLAR_NETWORK` 不是 `testnet`，会拒绝启动。

### 测试网合约与交易

下面是 2026-12-15 在测试网提交并核对过的结果。RPC 为 `https://soroban-testnet.stellar.org`。原始记录在 `testnet/day16-results.json`。

| 项目 | 测试网标识 |
| --- | --- |
| 演示代币 | `CDJ4C24VZJP4W5FO3ZAFHIGFXWB4XL7WWC5IKLBHXNE3ZIEM7CTUJ4AG` |
| 策略合约 | `CBUYDMRGIOUFHASWXEMDQSTZI64OPOBRME7X3BAE5VJTHALH6Q4GKBRH` |
| 智能账户 | `CCV7GCRNKBW72FEWXGGEZARCB5JXTAU77L6J346DGLZSHZJ2LGPKXJRE` |
| 上传代币 | `504c37a70ddfe9329ebb56650fd7754e0cba2df1d36440e092f1279d8e118736` |
| 上传策略 | `6dcc5ba331d3f44e507b82d26337376d7101c8261b56778957840c8a3df4f8b4` |
| 上传账户 | `55baf75b8dfb025a59f98ad5d2085ca3b07a88556ec63370de68ff1e05101b44` |
| 部署代币 | `ffbc9284338ce8e3dc379fac52850df813b85608883b444bb1cf6199f1910a1c` |
| 部署策略 | `d156b908f74615132a767913d96fbadb04bfe0ac0b39c3c4ee888a1d6df92e6b` |
| 部署账户 | `f2f94457897352426118ba30cffd77ac2511c25e47c03986f9b3fd160032e8ed` |
| 铸造 | `70b36766a15981ccebb84956337400f6390be439f4c6af21a854d37f76b41468` |
| 加入商户 A | `cf6286e7a71be1779c3a9c016fe7f7515f1150449a6f9bce58432f19544a9f91` |
| S1 限额内 0.4，Allow | `3e98a3d7ec9f57d07f9df7d0fe725577e7482695645a4944f3e20aa04c3dc142` |
| S2 超预算 0.7，Deny reason 5 | `fb694fe81879a04cca2f19306d18bb46d3a9751f9c87e8888582de35ace36bb8` |
| S3 非白名单 0.1，Deny reason 4 | `74276be0f6389b574d2fd4f6755fe0d376610f116a7e7b65d8586f65830465e0` |

三笔支付都成功入账。S1 的 `decision` 是 1，`reason` 是 0，账户余额从 `50000000` 降到 `46000000`，商户 A 收到 `4000000`。S2 的 `decision` 是 2，`reason` 是 5。S3 的 `decision` 是 2，`reason` 是 4。后两笔没有再转代币，`spent_after` 仍是 `4000000`。审计序号走到 3。

### 安全边界

仅测试网。这些合约没有面向主网资金的审计结论。不要向这些合约转入任何你在意的资产。所有者密钥可以收回资金；代理密钥只能调用 `attempt`。判定逻辑是本仓库自己的策略合约，没有使用 OpenZeppelin 的 `spending_limit` 做决定，也没有把 Smart Account Kit 放在关键路径上。

---

## English

### What it is

SpendGuard is a Stellar testnet smart account. The user sets a daily budget and a merchant allowlist on-chain, then gives an AI agent a narrowly scoped key. The agent can pay, but tokens do not move when the payment is over the day's budget or the merchant is not on the list. Both an approval and a rejection are included transactions, and each appends a recomputable hash-chained event.

### Who it is for

Someone who will let an agent pay small charges and will not hand the agent a whole wallet. The usual case is an agent buying an API call or a tool. The demo uses testnet tokens and no real funds.

### Where the design came from

The rule engine and the hash-chained audit log come from a prior private project: rules constrained x402 payments, and each decision was linked into a hash chain. That project is not this repository.

The submission window starts at **2026-12-14 16:00 UTC**. Design work from before that window:

- The design notes live on branch `design/spendguard-plan` in commit `6d4d037` (2026-12-13), under `docs/design/`. They cover architecture, the contract interface, the demo script, the schedule, this outline, risks, and the test plan.
- The default branch `main` then contained only the empty initial commit `ded586c` (2026-12-13). It does **not** contain that design commit. This working branch starts from `main`. It does not merge, rebase, or cherry-pick the design branch, so `6d4d037` is not an ancestor.
- The first commit on this branch, `fc2e3051f56f39fd32f90ff6df2fa4a077fbd714`, is **2026-12-15 04:07:57 UTC**. It only copies that design text into `docs/design/`. The copy is after the window opened.
- Contracts, the client, tests, and `package.json` were written after that first commit, inside the window. Before the window, this branch had no contracts, client, frontend, or package files.

### How to run

Install:

- Rust and Cargo. `soroban-sdk` 30.0.0 requires at least 1.91.0. Stellar CLI 30.0.1 refuses to compile contracts with 1.91.0, so this repo pins **1.92.0** and target `wasm32v1-none`.
- Stellar CLI 30.0.1
- Node.js 22.20 or newer
- Network access to Stellar testnet

Docker is not required. A mainnet account is not required.

Then run this from the repository root:

```bash
npm run demo
```

The command checks the Node and CLI versions, refuses anything other than `testnet`, writes a gitignored `.env` locally without printing secrets, funds the fee account with Friendbot, builds and deploys the demo token, policy, and smart account, mints tokens, allowlists merchant A, and submits the three payments. The page at `http://localhost:5173` is not wired up yet. This command currently does the on-chain part.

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

### Testnet contracts and transactions

These were submitted and checked on testnet on 2026-12-15. The RPC is `https://soroban-testnet.stellar.org`. The raw record is `testnet/day16-results.json`.

| Item | Testnet id |
| --- | --- |
| Demo token | `CDJ4C24VZJP4W5FO3ZAFHIGFXWB4XL7WWC5IKLBHXNE3ZIEM7CTUJ4AG` |
| Policy contract | `CBUYDMRGIOUFHASWXEMDQSTZI64OPOBRME7X3BAE5VJTHALH6Q4GKBRH` |
| Smart account | `CCV7GCRNKBW72FEWXGGEZARCB5JXTAU77L6J346DGLZSHZJ2LGPKXJRE` |
| Upload token | `504c37a70ddfe9329ebb56650fd7754e0cba2df1d36440e092f1279d8e118736` |
| Upload policy | `6dcc5ba331d3f44e507b82d26337376d7101c8261b56778957840c8a3df4f8b4` |
| Upload account | `55baf75b8dfb025a59f98ad5d2085ca3b07a88556ec63370de68ff1e05101b44` |
| Deploy token | `ffbc9284338ce8e3dc379fac52850df813b85608883b444bb1cf6199f1910a1c` |
| Deploy policy | `d156b908f74615132a767913d96fbadb04bfe0ac0b39c3c4ee888a1d6df92e6b` |
| Deploy account | `f2f94457897352426118ba30cffd77ac2511c25e47c03986f9b3fd160032e8ed` |
| Mint | `70b36766a15981ccebb84956337400f6390be439f4c6af21a854d37f76b41468` |
| Allowlist merchant A | `cf6286e7a71be1779c3a9c016fe7f7515f1150449a6f9bce58432f19544a9f91` |
| S1 in-budget 0.4, Allow | `3e98a3d7ec9f57d07f9df7d0fe725577e7482695645a4944f3e20aa04c3dc142` |
| S2 over budget 0.7, Deny reason 5 | `fb694fe81879a04cca2f19306d18bb46d3a9751f9c87e8888582de35ace36bb8` |
| S3 non-allowlisted 0.1, Deny reason 4 | `74276be0f6389b574d2fd4f6755fe0d376610f116a7e7b65d8586f65830465e0` |

All three payments were included successfully. S1 has `decision` 1 and `reason` 0. The account balance moved from `50000000` to `46000000`, and merchant A received `4000000`. S2 has `decision` 2 and `reason` 5. S3 has `decision` 2 and `reason` 4. Those two did not move tokens, and `spent_after` stayed `4000000`. The audit sequence reached 3.

### Safety boundary

Testnet only. These contracts do not carry an audit conclusion that would cover mainnet funds. Do not send assets you care about to these contracts. The owner key can recover funds. The agent key can only call `attempt`. The decision logic is this repo's own policy contract. OpenZeppelin `spending_limit` is not the decider, and Smart Account Kit is not on the critical path.
