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
- 本分支的第一笔提交 `fc2e3051f56f39fd32f90ff6df2fa4a077fbd714` 发生在 **2026-12-15 04:07:57 UTC**。它包含 `docs/design/` 里的设计文档，以及 `rust-toolchain.toml`、`.gitignore`、`.env.example`。里面没有合约代码。复制发生在窗口开始之后。
- 合约、客户端、测试和 `package.json` 都写在这第一笔提交之后，也就是窗口之内。窗口开始之前，本分支没有合约、客户端、前端或包文件。

设计笔记在提交窗口开放前起草，全部代码在窗口内编写。

### 如何运行

需要：

- Rust 与 Cargo。`soroban-sdk` 30.0.0 要求至少 1.91.0。Stellar CLI 30.0.1 拒绝用 1.91.0 编译合约，所以本仓库用 `rust-toolchain.toml` 把工具链钉在 **1.92.0**，目标 `wasm32v1-none`。进入仓库后，rustup 会按这个文件选择编译器。
- Stellar CLI 30.0.1。从发行包 `stellar-cli-30.0.1-x86_64-unknown-linux-gnu.tar.gz` 解压出 `stellar`，放进 `PATH`。
- Node.js 22.20 或更新
- 能访问 Stellar 测试网的网络

不需要 Docker，不需要主网账户。

在仓库根目录先安装依赖，再启动演示。CLI 的压缩包和解压出的二进制放在 `/tmp`，不要留在仓库根目录：

```bash
mkdir -p "$HOME/.local/bin"
curl -fsSL -o /tmp/stellar-cli-30.0.1-x86_64-unknown-linux-gnu.tar.gz \
  https://github.com/stellar/stellar-cli/releases/download/v30.0.1/stellar-cli-30.0.1-x86_64-unknown-linux-gnu.tar.gz
tar -xzf /tmp/stellar-cli-30.0.1-x86_64-unknown-linux-gnu.tar.gz -C /tmp
install -m 755 /tmp/stellar "$HOME/.local/bin/stellar"
export PATH="$HOME/.local/bin:$PATH"

npm install
npm run demo
```

这条命令会检查 Node 与 CLI 版本。`STELLAR_NETWORK` 或 RPC 只要不是测试网（包括只写在 `.env` 里的值），命令会拒绝启动，不会部署。它在本地生成 gitignore 的 `.env`（不打印密钥），用 Friendbot 给费用账户打测试网 XLM，编译并部署演示代币、策略合约和智能账户，铸造代币，把商户 A 加入白名单，然后打开 `http://localhost:5173`。

页面上能看到当日预算、白名单、三个按钮、交易哈希、账户和商户余额，以及浏览器自己算出的重算结果。三个按钮按 S1、S2、S3 的顺序点：上一笔入账之前，下一笔不能点。每一笔入账之后，对应按钮锁住，不能再点。脚本不会提前把这三笔付掉。当场记录写在 gitignore 的 `testnet/live-run.json`，不会改写已经提交的 `testnet/day16-results.json`、`testnet/day18-results.json` 或 `testnet/day19-page.json`。签名仍在 `client/spendguard.mjs`，用的是模拟给出的 ADDRESS_V2 载荷。浏览器拿不到密钥。单独复核已部署账户可以运行 `npm run recompute`。已经部署过、只想重新打开页面时，用 `npm run demo -- --page`。

规则代理另有一条命令。它每次使用新的测试网费用账户，密钥写在 gitignore 的 `.env.agent-demo`，不改 `.env`：

```bash
npm run agent-demo
```

这条命令部署合约，在本机启动模拟商户，让代理按顺序做三笔 `attempt`，再用同一笔 Allow 换第二份相同报价，然后重算哈希链。第二次报价在链下得到 402，不再提交新交易。终端打印每笔交易的 stellar.expert 测试网链接。当场记录写在 gitignore 的 `testnet/agent-live.json`。

本地 API 商户是模拟：它跑在本机，不收真实资金，也不上主网。链上真实的是智能账户的 `attempt`（由代理密钥签名）、Decision 事件，以及仅在允许时发生的演示代币转账。超预算和名单外的请求会在链上留下拒绝事件，代币不转出，接口返回 402。代理不能绕过策略。商户只接受这个策略合约发出的、主题为 `spendguard_v1` 和 `decision`、并且账户与报价一致的 Decision。用过的交易哈希不能再换一份数据。演示里这个集合只放在内存中，进程退出后就清空。正式环境要把用过的哈希持久化。

评委复跑单测和合约构建：

```bash
cargo test --workspace
npm run test:web
npm run test:agent
npm run test:mcp
npm run build:contracts
```

密钥扫描用 gitleaks。本次验证的版本是 **8.30.1**。配置使用 `[allowlist]`，gitleaks **8.21.2** 和 8.30.1 都不会把公开的测试网合约号和交易哈希报成 `generic-api-key`。`.env` 不在允许名单里。

```bash
gitleaks detect --config .gitleaks.toml
```

**x402 / MPP 这一轮跳过。** 没有探测 facilitator，没有发起 MPP charge，也没有用测试网 USDC 付过款。页面底部写了同一句话。不要把跳过读成已经完成。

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

没有主网变量。脚本若发现进程环境或 `.env` 里的 `STELLAR_NETWORK` 不是 `testnet`，或者 RPC 指向主网，会拒绝启动。

### 测试网合约与交易

下面这套是审查修复之后，按 README 从干净目录重新部署、再用页面按 S1、S2、S3 顺序点出来的账户。页面打开时已花金额是 0，链序号是 0。三笔都成功入账。浏览器对事件 XDR 做 SHA-256，重算到的链头与 `audit_head` 一致。RPC 为 `https://soroban-testnet.stellar.org`。原始记录在 `testnet/rehearsal-page.json`。账本时间是 **2026-12-15 UTC**（S1 在账本 6257677）。

| 项目 | 测试网标识 |
| --- | --- |
| 演示代币 | `CAIC43SJOA7NPONS4OXPBVTFVGUOI5ZTCYS723ZCTKNLBFYQBNCP6EN5` |
| 策略合约 | `CBLU4UTJJNESMYM5U3CUXDTDAJYXSCNTODGHKFDZP3ENKLFHDPUIRXMY` |
| 智能账户 | `CAF4OHDSYQZF7CC4KJXRXTISPUIKR2VY66ZJCYPPMJSF6HDKH4JD2VUU` |
| 部署交易 | `b4780e1351305ae4b5eeb9c32e8392331a40198cf5c183e4aee48180df8b84c3` |
| S1 限额内 0.4，Allow | `d3de76d69b52518f190f76d5ac452fd1befd4f66f87ba0e130724be16d86ef84` |
| S2 超预算 0.7，Deny reason 5 | `5b5a4120219e847e27152850efe7d5a151c399708e04a36be4cbc41f43558bcc` |
| S3 非白名单 0.1，Deny reason 4 | `9e43c09f4c14784b49c1847a8fe0128f23a1798f167ddd8f8a28d4ad57656157` |

S1 的 `decision` 是 1，`reason` 是 0，`spent_after` 是 `4000000`。S2 的 `decision` 是 2，`reason` 是 5。S3 的 `decision` 是 2，`reason` 是 4。后两笔没有转代币。三笔之后的链头是 `7d6af2c1f5d00b61ee60a62a8be937b47f4b945b3a9384c6ed385ac338b15e64`。

交易在浏览器里的地址是 `https://stellar.expert/explorer/testnet/tx/<HASH>`。合约是 `https://stellar.expert/explorer/testnet/contract/<CONTRACT_ID>`。把尖括号里的占位换成上表的哈希或合约号。

核对这一节的链头：

```bash
npm run recompute testnet/rehearsal-page.json
```

这条命令改用该文件里的合约地址，并从部署交易或 S1 的账本往回读取事件。通过时，重算出的链头等于 `7d6af2c1f5d00b61ee60a62a8be937b47f4b945b3a9384c6ed385ac338b15e64`，序号是 3。结果文件里已经有合约号时，不需要 `.env` 里的密钥。

### 代理调用本地商户

下面这套是 `npm run agent-demo` 的一次干净运行。本地 API 商户是模拟。链上真实的是三笔 `attempt`、Decision 事件，以及限额内那一笔的演示代币转账。原始记录在 `testnet/agent-demo.json`。S1 在账本 6257901，时间是 **2026-12-15 UTC**。

| 项目 | 测试网标识 |
| --- | --- |
| 演示代币 | `CBN7MFX3UBAXMJ7KIGXQ7DA67XCORUTSQ5VVLWIKVTBPTL6CRJWEZWB3` |
| 策略合约 | `CD7BNHJNT466BI5MIEQB3L7P64IVE4ZE5H26P64DHU7DEN7EKGLHMB4P` |
| 智能账户 | `CDX2WOYKPFUBLQ5VLWP6OOGTWUHZ5QT3PPF4SDR6X6XW452KLMHQO5KR` |
| 部署交易 | `503b00640b54cabc57a77ef59924d0bde5d66e8559d2adaf16b0214845cfb93e` |
| 限额内 0.4，Allow，接口 200 | `e817b971f9dffc0c4e55fd54889317b6383ecd727ba99d21803625c71c36a698` |
| 超预算 0.7，Deny reason 5，接口 402 | `2f1967bdc55c93b897a6d2547bb149f3197f30b4c7a8b43704b7ff36c00cee31` |
| 非白名单 0.1，Deny reason 4，接口 402 | `651981963e1d331bdf110d3c02360226f03631879424224a063f75724bfdc04b` |

限额内那一笔 `decision` 是 1，`reason` 是 0，账户余额从 `50000000` 减到 `46000000`，商户 A 收到 `4000000`，接口返回了模拟数据。后两笔 `decision` 是 2，余额没有变化，接口没有数据。三笔之后的链头是 `8adb10a9810dcd17ba32f2b707302b6584eb8e62de518d72c6b8ea68b8b7658d`，序号是 3。把同一笔 Allow 再交给第二份相同报价时，商户返回 402，消息是「这笔交易已经用过」。没有新的链上交易，余额也不变。

```bash
npm run recompute testnet/agent-demo.json
```

文件里三笔之后的链头仍是上面的 `8adb10a9…`，序号是 3。后来的 MCP 调用沿用同一账户又记了两笔，所以这条命令现在核对到序号 5，打印的链头是 `749f79185c3e433122a47c5fc4e55a2563aebe0d3e795ba7a82c3bf1817ef612`。

更早一次用页面按钮提交的记录在 `testnet/day19-page.json`。那套合约是代币 `CCGORJI3CGKTK6JYHLANKBZP5TEL7V44UF47IURLR733YH7N3XN6OA6R`、策略 `CBDHXOJQJUGZDZR77P5LUMO3ZWRNMAWBGM2LPPMCEE7SXPWFGQOJP34G`、账户 `CB65JYJJAF5VZ35CK7CKZM5R4ZVUCU5TFFC7YNSODLYPXDV65633JPGO`。部署交易是 `90ae97a58c40309bb89fb3dce5a8785d7dac9e83a96a78a7ab626be72a834d14`。三笔哈希是 S1 `1db40da6adec253036e98666540ee7c9bc18cafb279102d694cf5f25d34c25fc`、S2 `bbe81c734ab7a6fe96f1992ee2e324faf65418f8748a3d76fd157533b4184e47`、S3 `1473ba14d144da8062ba1df686085bcf303b465ba34d8946bdc9d7f680c4e5e8`。三笔之后的链头是 `23fddaf4134de1d2456174980b95328039cdadc7d3cfa7ba27ef041daef6d09e`。

核对那次记录：

```bash
npm run recompute testnet/day19-page.json
```

命令同样改用文件里的合约地址，并从那次部署交易往回读事件。三笔之后的链头是上面的 `23fddaf4…`。随后为了核对空白名单，所有者把商户 A 移出（`4b1fd7de1849b55cbe0266fbb79232688a540751e4ee780921696183dec442d4`），再点 0.4，交易 `3609cddf84260e3a2f26a7fa9e59f80a9ae3ccae2033a11cc28e28eb03f16f13` 入账。这条把序号推进到 4，链头成为 `8d53f95d0802587b8412f3d9a7134a76ea332a3957968d22a36e2ed808726ae8`。所以上面这条命令现在核对到序号 4，打印的链头是 `8d53f95d…`，与文件里的 `auditHeadAfterEmptyDeny` 一致。

更早的 day18 记录在 `testnet/day18-results.json`。这些交易的账本时间是 **2026-12-15 UTC**（S1 在账本 6257123，关闭时间 2026-12-15 04:34:28 UTC）。那三笔的哈希是 S1 `78af81dabe30c214bb766020b3eec97adda972450eb649d774f83457e4c9e19c`、S2 `a5f4d74cd1676e35f87343f2fede5232f84098429d9cf4d80146473ae5bde09c`、S3 `49e2aefa437826d3ace523564de500c43836bc5a4668e0c04d6bf4bcc76d3860`。三笔之后的链头是 `29e3b8fa43cf0b7a44c0db0ae036aee03d28ef7b71b0884294edee1981fc75da`。

day18 记录接着做了两笔核对：所有者收回 `1000000` 到不在白名单的地址（`d8ab36ea546f9b9a83dcde5252756507b512dfca2f72b62fc47f30976652cdfa`），代理再付剩余的 `6000000`（`f1b03e7f32873ffe13ff9fac05d853ccd5bb90eefafd1551f174f8d20e62afb8`）。收回不增加 `spent`。含这两笔之后链序号是 5，重算仍然通过，链头是 `b898d091ceda8d27d5ddd076df7e8fe2ed3babc896cabf1197656c1c4918bb04`。

更早一套账户的记录在 `testnet/day16-results.json`。那三笔的哈希是 S1 `3e98a3d7ec9f57d07f9df7d0fe725577e7482695645a4944f3e20aa04c3dc142`、S2 `fb694fe81879a04cca2f19306d18bb46d3a9751f9c87e8888582de35ace36bb8`、S3 `74276be0f6389b574d2fd4f6755fe0d376610f116a7e7b65d8586f65830465e0`。用 `getEvents` 重算后，链头仍是 `d56a3e0e62f286b7fdbd5008809d4325560635de7ebfec3beccb77f5cd1419cb`。

### 本地 MCP

这是一层很薄的本地封装。它用官方 `@modelcontextprotocol/sdk`，通过标准输入输出启动，不发布到 npm 或任何注册表，也没有公开端点。

先生成 `.env.mcp`。这条命令从 gitignore 的 `.env.agent-demo` 抄出 `AGENT_SECRET`、三个合约号，以及已有的公开商户地址，写成 gitignore 的 `.env.mcp`。不抄所有者密钥和费用密钥，也不改 `.env`。代理地址如果还没有测试网账户，就向 Friendbot 申请手续费。

```bash
npm run mcp:setup
npm run mcp
```

要一次跑通三个工具，用演示命令。它先读 `spendguard_status`，再各做一笔限额内和超预算的 `spendguard_pay`，最后做 `spendguard_verify`。当场记录写在 gitignore 的 `testnet/mcp-live.json`，不会改写已提交的 `testnet/agent-demo.json`、`testnet/mcp-demo.json` 或 `testnet/day19-page.json`。重新跑过 `npm run agent-demo` 之后，它跟当前的 `.env.mcp` 或 `.env.agent-demo`，不会因为账户和已提交的旧记录不同而停下。

```bash
npm run mcp:demo
```

`.env.mcp` 被 `.gitignore` 忽略，不会提交。进程只读 `SPENDGUARD_ENV`。没设置时读这个文件。所有者密钥和费用密钥即使写在同一个文件里也不会加载。报价号只出现在工具参数和返回值里，合约不保存它。金额必须是 1 到 10^15 的整数。商户地址要用 Stellar 的校验和。

工具只有三个：

- `spendguard_pay`：商户、金额、报价号。调用已有客户端的 `attempt`，由代理密钥签名。返回 Allow 或 Deny、`reason`、交易哈希和 stellar.expert 测试网链接。
- `spendguard_status`：今日已花、每日上限、白名单、链头。
- `spendguard_verify`：用 `getEvents` 重算哈希链。

没有收回、转账、铸造、改预算或改白名单的工具。模型手里只有代理密钥。放行和拒绝都由链上策略决定。模型不能绕过链上策略。

Claude Desktop 和 Cursor 都可以用下面这份配置。把路径换成仓库在你机器上的位置：

```json
{
  "mcpServers": {
    "spendguard": {
      "command": "node",
      "args": ["/PATH/TO/spendguard-stellar/mcp/server.mjs"],
      "env": {
        "SPENDGUARD_ENV": "/PATH/TO/spendguard-stellar/.env.mcp"
      }
    }
  }
}
```

Cursor 也可以把 `command` 写成 `npm`，`args` 写成 `["run", "mcp"]`，并加上指向仓库的 `cwd`。

下面是一次真实调用的摘录。账户沿用上一节的代理演示，没有重新部署。时间是 **2026-12-15 UTC**，第一笔在账本 6258003。用户让模型先向商户 A 付 0.4，报价号 `mcp-within-budget`，再付 0.7，报价号 `mcp-over-budget`。

模型调用 `spendguard_pay`。返回 Allow，`decision` 是 1，`reason` 是 0，交易是 `5be69aecccf0f57123612aca651f490e80ad5f7a695daa6e24cc4b79e2d6c10a`。

模型再次调用 `spendguard_pay`。返回 Deny，`decision` 是 2，`reason` 是 5，交易是 `fd2f9ec4d0849e86a16b71400f632fd644d41cd6719c424f00e4aa9a7f118d04`。这第二笔没有转出代币。

模型改不了每日上限，也没有直接转账的工具。拒绝是链上策略作出的。

| 项目 | 测试网标识 |
| --- | --- |
| 演示代币 | `CBN7MFX3UBAXMJ7KIGXQ7DA67XCORUTSQ5VVLWIKVTBPTL6CRJWEZWB3` |
| 策略合约 | `CD7BNHJNT466BI5MIEQB3L7P64IVE4ZE5H26P64DHU7DEN7EKGLHMB4P` |
| 智能账户 | `CDX2WOYKPFUBLQ5VLWP6OOGTWUHZ5QT3PPF4SDR6X6XW452KLMHQO5KR` |
| 限额内 0.4，Allow | `5be69aecccf0f57123612aca651f490e80ad5f7a695daa6e24cc4b79e2d6c10a` |
| 超预算 0.7，Deny reason 5 | `fd2f9ec4d0849e86a16b71400f632fd644d41cd6719c424f00e4aa9a7f118d04` |

两笔之后今日已花是 `8000000`，每日上限是 `10000000`。商户 A 在白名单里，商户 B 不在。链头是 `749f79185c3e433122a47c5fc4e55a2563aebe0d3e795ba7a82c3bf1817ef612`，序号是 5。原始记录在 `testnet/mcp-demo.json`。

```bash
npm run recompute testnet/mcp-demo.json
```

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
- The first commit on this branch, `fc2e3051f56f39fd32f90ff6df2fa4a077fbd714`, is **2026-12-15 04:07:57 UTC**. It contains the design docs under `docs/design/`, plus `rust-toolchain.toml`, `.gitignore`, and `.env.example`. It contains no contract code. The copy is after the window opened.
- Contracts, the client, tests, and `package.json` were written after that first commit, inside the window. Before the window, this branch had no contracts, client, frontend, or package files.

Design notes were drafted before the submission window opened; all code was written inside the window.

### How to run

Install:

- Rust and Cargo. `soroban-sdk` 30.0.0 requires at least 1.91.0. Stellar CLI 30.0.1 refuses to compile contracts with 1.91.0, so `rust-toolchain.toml` pins **1.92.0** and target `wasm32v1-none`. rustup selects that compiler when you enter the repository.
- Stellar CLI 30.0.1. Unpack `stellar` from the release tarball `stellar-cli-30.0.1-x86_64-unknown-linux-gnu.tar.gz` and put it on `PATH`.
- Node.js 22.20 or newer
- Network access to Stellar testnet

Docker is not required. A mainnet account is not required.

From the repository root, install dependencies, then start the demo. Put the CLI tarball and the unpacked binary in `/tmp`, not in the repository root:

```bash
mkdir -p "$HOME/.local/bin"
curl -fsSL -o /tmp/stellar-cli-30.0.1-x86_64-unknown-linux-gnu.tar.gz \
  https://github.com/stellar/stellar-cli/releases/download/v30.0.1/stellar-cli-30.0.1-x86_64-unknown-linux-gnu.tar.gz
tar -xzf /tmp/stellar-cli-30.0.1-x86_64-unknown-linux-gnu.tar.gz -C /tmp
install -m 755 /tmp/stellar "$HOME/.local/bin/stellar"
export PATH="$HOME/.local/bin:$PATH"

npm install
npm run demo
```

The command checks the Node and CLI versions. If `STELLAR_NETWORK` or the RPC is not testnet, including a value that exists only in `.env`, it refuses to start and does not deploy. It writes a gitignored `.env` locally without printing secrets, funds the fee account with Friendbot, builds and deploys the demo token, policy, and smart account, mints tokens, allowlists merchant A, and opens `http://localhost:5173`.

The page shows the daily budget, the allowlist, three buttons, transaction hashes, account and merchant balances, and a recompute result the browser calculates itself. The three buttons follow S1, then S2, then S3: the next button stays disabled until the previous transaction is included. After a payment is included, that button locks and cannot be clicked again. The script does not submit those payments first. The live record is the gitignored `testnet/live-run.json`. It does not rewrite the committed `testnet/day16-results.json`, `testnet/day18-results.json`, or `testnet/day19-page.json`. Signatures stay in `client/spendguard.mjs` and use the simulated ADDRESS_V2 payload. The browser never receives a secret. `npm run recompute` checks an account that is already deployed. `npm run demo -- --page` reopens the page without deploying again.

The rule-based agent has its own command. Each run uses a new testnet fee account. The keys go in the gitignored `.env.agent-demo` and do not change `.env`:

```bash
npm run agent-demo
```

The command deploys the contracts, starts the local mock merchant, has the agent submit three `attempt` calls in order, then offers the same Allow hash for a second identical quote, and recomputes the hash chain. That second quote is refused off-chain with 402, and no new transaction is submitted. The terminal prints a stellar.expert testnet link for each transaction. The live record is the gitignored `testnet/agent-live.json`.

The API merchant is a local mock. It does not take real funds and it is not on mainnet. What is real on-chain is the smart account `attempt` signed by the agent key, the Decision events, and the demo-token transfer that happens only when the payment is allowed. An over-budget or non-allowlisted request still leaves a deny event on-chain, moves no tokens, and the API returns 402. The agent cannot bypass the policy. The merchant accepts a Decision only when this policy contract emitted it, the topics are `spendguard_v1` and `decision`, and the account matches the quote. A transaction hash that already paid cannot buy the data again. The demo keeps that used-hash set in memory, so it is empty after the process exits. Production would persist it.

Judges can rerun the unit tests and the contract build with:

```bash
cargo test --workspace
npm run test:web
npm run test:agent
npm run test:mcp
npm run build:contracts
```

Secret scanning uses gitleaks. The version used for this verification is **8.30.1**. The config uses `[allowlist]`, so both gitleaks **8.21.2** and 8.30.1 leave public testnet contract ids and transaction hashes unreported as `generic-api-key`. `.env` is not on the allowlist.

```bash
gitleaks detect --config .gitleaks.toml
```

**x402 / MPP is skipped this round.** There was no facilitator probe, no MPP charge, and no testnet USDC payment. The page says the same thing. Skipping it is not the same as finishing it.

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

There is no mainnet variable. The script refuses to start when `STELLAR_NETWORK` in the process environment or in `.env` is not `testnet`, or when the RPC points at mainnet.

### Testnet contracts and transactions

This account was deployed from a clean directory after the review fixes, then the page buttons submitted S1, S2, and S3 in order. Spent was 0 and the audit sequence was 0 when the page opened. All three payments were included, and the browser SHA-256 of the event XDR matched `audit_head`. The RPC is `https://soroban-testnet.stellar.org`. The raw record is `testnet/rehearsal-page.json`. The ledger time is **2026-12-15 UTC** (S1 is ledger 6257677).

| Item | Testnet id |
| --- | --- |
| Demo token | `CAIC43SJOA7NPONS4OXPBVTFVGUOI5ZTCYS723ZCTKNLBFYQBNCP6EN5` |
| Policy contract | `CBLU4UTJJNESMYM5U3CUXDTDAJYXSCNTODGHKFDZP3ENKLFHDPUIRXMY` |
| Smart account | `CAF4OHDSYQZF7CC4KJXRXTISPUIKR2VY66ZJCYPPMJSF6HDKH4JD2VUU` |
| Deploy transaction | `b4780e1351305ae4b5eeb9c32e8392331a40198cf5c183e4aee48180df8b84c3` |
| S1 in-budget 0.4, Allow | `d3de76d69b52518f190f76d5ac452fd1befd4f66f87ba0e130724be16d86ef84` |
| S2 over budget 0.7, Deny reason 5 | `5b5a4120219e847e27152850efe7d5a151c399708e04a36be4cbc41f43558bcc` |
| S3 non-allowlisted 0.1, Deny reason 4 | `9e43c09f4c14784b49c1847a8fe0128f23a1798f167ddd8f8a28d4ad57656157` |

S1 has `decision` 1, `reason` 0, and `spent_after` `4000000`. S2 has `decision` 2 and `reason` 5. S3 has `decision` 2 and `reason` 4. Those two did not move tokens. After the three payments the chain head is `7d6af2c1f5d00b61ee60a62a8be937b47f4b945b3a9384c6ed385ac338b15e64`.

A transaction link looks like `https://stellar.expert/explorer/testnet/tx/<HASH>`. A contract link looks like `https://stellar.expert/explorer/testnet/contract/<CONTRACT_ID>`. Replace the placeholder with a hash or contract id from the table.

Check this section's chain head:

```bash
npm run recompute testnet/rehearsal-page.json
```

The script uses the contract ids in that file and reads events from the deploy transaction or from S1's ledger. When it passes, the head is `7d6af2c1f5d00b61ee60a62a8be937b47f4b945b3a9384c6ed385ac338b15e64` and the sequence is 3. A result file that already contains the contract ids does not need secrets in `.env`.

### Agent calls to the local merchant

This account is one clean `npm run agent-demo` run. The API merchant is a local mock. What is real on-chain is the three `attempt` calls, the Decision events, and the demo-token transfer on the in-budget payment. The raw record is `testnet/agent-demo.json`. S1 is ledger 6257901, on **2026-12-15 UTC**.

| Item | Testnet id |
| --- | --- |
| Demo token | `CBN7MFX3UBAXMJ7KIGXQ7DA67XCORUTSQ5VVLWIKVTBPTL6CRJWEZWB3` |
| Policy contract | `CD7BNHJNT466BI5MIEQB3L7P64IVE4ZE5H26P64DHU7DEN7EKGLHMB4P` |
| Smart account | `CDX2WOYKPFUBLQ5VLWP6OOGTWUHZ5QT3PPF4SDR6X6XW452KLMHQO5KR` |
| Deploy transaction | `503b00640b54cabc57a77ef59924d0bde5d66e8559d2adaf16b0214845cfb93e` |
| Within budget 0.4, Allow, HTTP 200 | `e817b971f9dffc0c4e55fd54889317b6383ecd727ba99d21803625c71c36a698` |
| Over budget 0.7, Deny reason 5, HTTP 402 | `2f1967bdc55c93b897a6d2547bb149f3197f30b4c7a8b43704b7ff36c00cee31` |
| Not allowlisted 0.1, Deny reason 4, HTTP 402 | `651981963e1d331bdf110d3c02360226f03631879424224a063f75724bfdc04b` |

The in-budget payment has `decision` 1 and `reason` 0. The account balance moved from `50000000` to `46000000`, merchant A received `4000000`, and the API returned the mock payload. The other two have `decision` 2, the balances did not change, and the API returned no data. After the three payments the chain head is `8adb10a9810dcd17ba32f2b707302b6584eb8e62de518d72c6b8ea68b8b7658d` and the sequence is 3. Offering that same Allow hash for a second identical quote returns 402 with the message that the transaction was already used. There is no new on-chain transaction, and the balances stay the same.

```bash
npm run recompute testnet/agent-demo.json
```

The file still records the head after those three payments, `8adb10a9…`, sequence 3. A later MCP call used the same account and appended two decisions, so this command now checks through sequence 5 and prints head `749f79185c3e433122a47c5fc4e55a2563aebe0d3e795ba7a82c3bf1817ef612`.

An earlier page-button run is in `testnet/day19-page.json`. That account used token `CCGORJI3CGKTK6JYHLANKBZP5TEL7V44UF47IURLR733YH7N3XN6OA6R`, policy `CBDHXOJQJUGZDZR77P5LUMO3ZWRNMAWBGM2LPPMCEE7SXPWFGQOJP34G`, and account `CB65JYJJAF5VZ35CK7CKZM5R4ZVUCU5TFFC7YNSODLYPXDV65633JPGO`. The deploy transaction is `90ae97a58c40309bb89fb3dce5a8785d7dac9e83a96a78a7ab626be72a834d14`. The three hashes are S1 `1db40da6adec253036e98666540ee7c9bc18cafb279102d694cf5f25d34c25fc`, S2 `bbe81c734ab7a6fe96f1992ee2e324faf65418f8748a3d76fd157533b4184e47`, and S3 `1473ba14d144da8062ba1df686085bcf303b465ba34d8946bdc9d7f680c4e5e8`. After those three the head is `23fddaf4134de1d2456174980b95328039cdadc7d3cfa7ba27ef041daef6d09e`.

Check that earlier record:

```bash
npm run recompute testnet/day19-page.json
```

The command uses the contract ids in the file and reads events from that deploy transaction. The head after the three payments is the `23fddaf4…` above. A later empty-allowlist check revoked merchant A (`4b1fd7de1849b55cbe0266fbb79232688a540751e4ee780921696183dec442d4`) and included `3609cddf84260e3a2f26a7fa9e59f80a9ae3ccae2033a11cc28e28eb03f16f13`. That moved the sequence to 4 and the head to `8d53f95d0802587b8412f3d9a7134a76ea332a3957968d22a36e2ed808726ae8`. The command now checks through sequence 4 and prints that `8d53f95d…` head, which matches `auditHeadAfterEmptyDeny` in the file.

An earlier day18 record is in `testnet/day18-results.json`. Those transactions closed on **2026-12-15 UTC** (S1 is ledger 6257123, closed at 2026-12-15 04:34:28 UTC). Its hashes are S1 `78af81dabe30c214bb766020b3eec97adda972450eb649d774f83457e4c9e19c`, S2 `a5f4d74cd1676e35f87343f2fede5232f84098429d9cf4d80146473ae5bde09c`, and S3 `49e2aefa437826d3ace523564de500c43836bc5a4668e0c04d6bf4bcc76d3860`. After those three the head is `29e3b8fa43cf0b7a44c0db0ae036aee03d28ef7b71b0884294edee1981fc75da`.

That day18 record then recovered `1000000` to a non-allowlisted address (`d8ab36ea546f9b9a83dcde5252756507b512dfca2f72b62fc47f30976652cdfa`) and the agent paid the remaining `6000000` (`f1b03e7f32873ffe13ff9fac05d853ccd5bb90eefafd1551f174f8d20e62afb8`). Recovery did not increase `spent`. With those two included, the sequence is 5, the recompute still passes, and the head is `b898d091ceda8d27d5ddd076df7e8fe2ed3babc896cabf1197656c1c4918bb04`.

An earlier account is recorded in `testnet/day16-results.json`. Its hashes are S1 `3e98a3d7ec9f57d07f9df7d0fe725577e7482695645a4944f3e20aa04c3dc142`, S2 `fb694fe81879a04cca2f19306d18bb46d3a9751f9c87e8888582de35ace36bb8`, and S3 `74276be0f6389b574d2fd4f6755fe0d376610f116a7e7b65d8586f65830465e0`. Recomputing those events still yields head `d56a3e0e62f286b7fdbd5008809d4325560635de7ebfec3beccb77f5cd1419cb`.

### Local MCP

This is a thin local wrapper. It uses the official `@modelcontextprotocol/sdk`, speaks over standard input and output, is not published to npm or any registry, and has no public endpoint.

Create `.env.mcp` first. The command copies `AGENT_SECRET`, the three contract ids, and any public merchant addresses from the gitignored `.env.agent-demo` into the gitignored `.env.mcp`. It does not copy the owner secret or the fee secret, and it does not change `.env`. If the agent address has no testnet account yet, the command asks Friendbot for fee XLM.

```bash
npm run mcp:setup
npm run mcp
```

To exercise all three tools in one run, use the demo command. It reads `spendguard_status`, makes one in-budget and one over-budget `spendguard_pay`, then runs `spendguard_verify`. The live record is the gitignored `testnet/mcp-live.json`. It does not rewrite the committed `testnet/agent-demo.json`, `testnet/mcp-demo.json`, or `testnet/day19-page.json`. After a fresh `npm run agent-demo`, it follows the current `.env.mcp` or `.env.agent-demo` and does not stop just because the account differs from the old committed record.

```bash
npm run mcp:demo
```

`.env.mcp` is listed in `.gitignore` and is not committed. The process reads `SPENDGUARD_ENV`, or this file when that variable is unset. An owner secret or a fee secret in the same file is not loaded. The quote id is only a tool argument and a return value. The contract does not store it. An amount must be an integer from 1 to 10^15. A merchant address must pass the Stellar checksum.

There are three tools:

- `spendguard_pay`: merchant, amount, and quote id. It calls the existing client `attempt` and the agent key signs. It returns Allow or Deny, `reason`, the transaction hash, and a stellar.expert testnet link.
- `spendguard_status`: today's spent amount, the daily limit, the allowlist, and the chain head.
- `spendguard_verify`: recomputes the hash chain from `getEvents`.

No tool can recover, transfer, mint, or change the budget or the allowlist. The model holds only the agent key. Allow and deny both come from the on-chain policy. The model cannot bypass the on-chain policy.

Claude Desktop and Cursor can both use this config. Replace the path with the repository on your machine:

```json
{
  "mcpServers": {
    "spendguard": {
      "command": "node",
      "args": ["/PATH/TO/spendguard-stellar/mcp/server.mjs"],
      "env": {
        "SPENDGUARD_ENV": "/PATH/TO/spendguard-stellar/.env.mcp"
      }
    }
  }
}
```

Cursor can also set `command` to `npm`, `args` to `["run", "mcp"]`, and `cwd` to the repository.

This is a transcript of one real call. It reused the agent-demo account above and did not redeploy. The time is **2026-12-15 UTC**, and the first payment is ledger 6258003. The user asked the model to pay merchant A 0.4 with quote id `mcp-within-budget`, then 0.7 with quote id `mcp-over-budget`.

The model called `spendguard_pay`. The result was Allow, `decision` 1, `reason` 0, transaction `5be69aecccf0f57123612aca651f490e80ad5f7a695daa6e24cc4b79e2d6c10a`.

The model called `spendguard_pay` again. The result was Deny, `decision` 2, `reason` 5, transaction `fd2f9ec4d0849e86a16b71400f632fd644d41cd6719c424f00e4aa9a7f118d04`. That second payment moved no tokens.

The model cannot change the daily limit, and it has no transfer tool. The refusal is the on-chain policy.

| Item | Testnet id |
| --- | --- |
| Demo token | `CBN7MFX3UBAXMJ7KIGXQ7DA67XCORUTSQ5VVLWIKVTBPTL6CRJWEZWB3` |
| Policy contract | `CD7BNHJNT466BI5MIEQB3L7P64IVE4ZE5H26P64DHU7DEN7EKGLHMB4P` |
| Smart account | `CDX2WOYKPFUBLQ5VLWP6OOGTWUHZ5QT3PPF4SDR6X6XW452KLMHQO5KR` |
| Within budget 0.4, Allow | `5be69aecccf0f57123612aca651f490e80ad5f7a695daa6e24cc4b79e2d6c10a` |
| Over budget 0.7, Deny reason 5 | `fd2f9ec4d0849e86a16b71400f632fd644d41cd6719c424f00e4aa9a7f118d04` |

After the two payments, today's spent amount is `8000000` and the daily limit is `10000000`. Merchant A is allowlisted and merchant B is not. The chain head is `749f79185c3e433122a47c5fc4e55a2563aebe0d3e795ba7a82c3bf1817ef612` and the sequence is 5. The raw record is `testnet/mcp-demo.json`.

```bash
npm run recompute testnet/mcp-demo.json
```

### Safety boundary

Testnet only. These contracts do not carry an audit conclusion that would cover mainnet funds. Do not send assets you care about to these contracts. The owner key can recover funds. The agent key can only call `attempt`. The decision logic is this repo's own policy contract. OpenZeppelin `spending_limit` is not the decider, and Smart Account Kit is not on the critical path.
