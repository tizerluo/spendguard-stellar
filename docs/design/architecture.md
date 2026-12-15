# SpendGuard for Stellar — 架构

准备日期：2026-12-13。评分窗口从 2026-12-14 16:00 UTC（北京时间 2026-12-15 00:00）开始。本文只描述设计。本分支没有合约、客户端、前端或包管理文件。

## 中文摘要

SpendGuard 是一个仅用于 Stellar 测试网的智能账户。用户自己持有所有者密钥，给 AI 代理一把只能调用 `attempt` 的代理密钥。代理可以按 x402 或 MPP 的方式支付，但每一笔都要经过链上的每日预算和商户白名单。允许和拒绝都会留下一笔**成功入账**的交易：合约发出 `Decision` 事件，并把哈希链的链头写进合约存储。拒绝时代币不动、当日已花金额不增加。

不采用 OpenZeppelin 现成的 `spending_limit` 作为判定器。该策略只认识 `transfer` 的金额，使用按账本滚动的窗口，拒绝时 `panic`，官方示例停在模拟阶段，没有交易哈希，也无法表达商户白名单。Smart Account Kit 不在关键路径上：它未经独立审计，自带 JavaScript SDK 16，而黑客松要求应用使用 SDK 17.4.0。

每日窗口按账本关闭时间的整秒 Unix 时间除以 86400，得到 UTC 日序号，并且只向前滚动。Protocol 30 的 `closeTime` 仍是整秒；连续账本可以落在同一秒。

## 目标

一个人把花费权交给 AI 代理，同时保留三件事：

1. 每日上限。
2. 只有被点名的商户能收款。
3. 事后任何人都能用公开的测试网数据复核当时的决定。

评委克隆仓库后，用一条命令在测试网跑通三个场景：限额内支付成功、超预算被拒绝、非白名单商户被拒绝。三条结果都有可打开的交易哈希。余额变化和事件与文档一致。

评分权重：能跑起来的产品 30，创新 25，市场契合 25，代码质量 20。评委无法当场复核的说法，按没做计。

## 明确不做的事

- 不部署主网，不处理真实资产，不发社交帖子。
- 不做另一个 x402 付费墙，也不做代理注册表。官方把这两类标成已经做滥的方向。x402 和 MPP 只作为代理已经会说的支付传输；被评分的部分是账户上的限额、白名单和审计链。
- 不把 Smart Account Kit 的 passkey 放进评委必经路径。
- 不在文档或仓库里写密钥、种子或私人地址。

## 组件

| 组件 | 职责 | 关键路径 |
| --- | --- | --- |
| 智能账户 | 持有演示代币。`__check_auth` 区分所有者和代理。代理只能授权本合约的 `attempt`。所有者可以改规则、收回资金。 | 是。用 Soroban SDK 30.0.0 新写的薄账户，走 Stellar 文档里的合约账户模式。 |
| SpendGuard 策略合约 | 保存白名单、当日累计、审计链头。`evaluate_and_record` 对允许和拒绝都成功返回，并写事件。 | 是。自定义策略，不复用 OZ `spending_limit`。 |
| 代理客户端 | 用测试网费用账户当交易源，为智能账户的 `attempt` 签授权条目，再提交。 | 是。`@stellar/stellar-sdk` 17.4.0。 |
| 演示网页 | 展示余额、剩余预算、白名单和三次按钮。每个结果给出交易哈希、事件和链头。 | 是。React。优先 Scaffold Stellar；插件若与 CLI 30.0.1 不兼容，就用 Vite + React，同一条 `npm run demo`。 |
| 审计日志 | 存储里只放链头和序号。完整条目在 `Decision` 事件里。复核人从事件重算哈希，对照链头。 | 是。 |

策略合约和账户分开，是为了让规则状态按 `(账户, 规则)` 隔离，同一个策略部署可以被多个演示账户使用。12 月 18 日若两条合约还串不起来，就合并成一个合约，对外行为不变。见 `milestones.md`。

```mermaid
flowchart LR
  owner[所有者密钥]
  agent[代理密钥]
  page[演示网页]
  client[代理客户端]
  fee[测试网费用账户]
  account[智能账户]
  policy[SpendGuard 策略]
  token[演示代币]
  merchant[商户地址]

  owner --> page
  page --> client
  agent --> client
  fee --> client
  client --> account
  account --> policy
  account --> token
  token --> merchant
```

## 授权边界

账户构造时写入两个 Ed25519 公钥、代币合约地址和策略合约地址。之后代币地址不变。

`__check_auth` 对本次授权里的每个调用上下文做同一件事：

- 调用目标是本账户，函数名是 `attempt`：代理公钥或所有者公钥的签名都可以。
- 其他函数（改预算、改白名单、`recover`）：只接受所有者公钥。
- 目标不是本账户：拒绝。代理因此不能直接给代币合约签 `transfer`。

账户在 `attempt` 内部自己调用 `token.transfer`。按 Soroban 的常规授权模型，合约为自己的地址调用 `require_auth` 时不再进入 `__check_auth`。这是本设计能在一次成功交易里完成“记账 + 转账”的前提。实现时要用单测锁住它：`attempt` 期间 `__check_auth` 只出现对 `attempt` 的检查。若主机行为相反，就在测试计划里把失败记下来，并只允许“调用者是账户自己”的内部转账上下文。不要为了绕过测试去给代理开放任意代币授权。

所有者的 `recover(to, amount)` 不看白名单，也不计入代理的每日预算。这是人收回资金的路径。它写入同一条哈希链，决定类型为 `Recover`，避免链头被一笔绕过审计的转账打断。

协议 27 的委托授权（CAP-71，`SOROBAN_CREDENTIALS_ADDRESS_WITH_DELEGATES`）不在关键路径上。代理签的是自定义账户自己的 `__check_auth` 载荷。这样避开委托列表的排序、去重和嵌套。风险见 `risks.md`。

## 数据流

三次流程都是一笔被费用账户提交、被纳入账本的交易。业务上的拒绝也成功入账。交易结果是成功，代币余额不变，事件里的 `decision` 为 `Deny`。

官方 Agent Wallet 示例在模拟失败时直接退出，不提交，因此没有交易哈希。官方事件文档写明：Soroban 元数据里被共识哈希的 `events` 只在交易成功时填充。把拒绝做成 `panic`，评委就可能只看到一次模拟错误。本设计不把这种结果当作链上记录。

### 限额内支付

```mermaid
sequenceDiagram
  participant Agent
  participant Fee as 费用账户
  participant Account as 智能账户
  participant Policy as 策略合约
  participant Token as 演示代币

  Agent->>Fee: 签好的 attempt 授权
  Fee->>Account: attempt(merchant, amount)
  Account->>Policy: evaluate_and_record
  Policy-->>Account: Allow，已增加 spent，已发 Decision
  Account->>Token: transfer(账户, merchant, amount)
  Token-->>Fee: 交易成功
```

前提：商户在白名单里，`spent + amount <= daily_limit`，金额为正，且没有溢出。

结果：

- 交易状态成功。
- 账户余额减少 `amount`，商户余额增加 `amount`。
- `spent` 增加 `amount`。若 UTC 日序号向前变了，则先把 `spent` 归零再加。
- 发出一条 `decision = Allow` 的事件。`audit_head` 等于该条的 `entry_hash`。

### 超预算

`evaluate_and_record` 发现 `spent + amount` 超过当日上限。它不修改 `spent`，写入 `decision = Deny`、`reason = DailyBudgetExceeded`，然后正常返回。账户看到 `Deny` 后不调用 `transfer`。

结果：交易成功；双方代币余额不变；`spent` 不变；事件可在 RPC `getEvents` 里按策略合约查到。

### 非白名单商户

检查顺序是先白名单、后预算。非白名单商户即使金额仍在预算内也拒绝，并且不增加 `spent`。`reason = MerchantNotAllowlisted`。其余与超预算相同。

这个顺序是为了让“拒绝”不消耗预算，也让较便宜的存储读取发生在金额运算之前。

## 每日预算如何重置

日序号：

```text
day_index = ledger_timestamp_seconds / 86400
```

`ledger.timestamp()` 在 Protocol 30 仍是整秒 Unix 时间。CAP-88 另有毫秒级 `closeTimeMs`，但它不进入合约读到的时间戳。整秒 `closeTime` 由毫秒值向下取整，所以连续两个账本可以拥有相同的时间戳。重置以日序号变化为准，不以“新账本”为准。

滚动规则只向前：

- 存储中的 `day_index` 为 0：第一次 `Allow` 时写入今天的序号，`spent` 从 0 开始。
- 今天的序号大于存储值：把 `spent` 设为 0，再把存储中的日序号改成今天，然后才做本次加法。
- 今天的序号小于或等于存储值：不重置。时钟回跳跨过午夜时，不会把已经进入新的一天的计数器拨回去。

账本关闭时间可能落后几秒，或最多超前约 60 秒。回跳幅度远小于一天，但恰好跨过 UTC 午夜时，只向前的规则会把重置推迟到下一次观察到更大的日序号。这是有意的。

改预算立刻影响比较式 `spent + amount <= new_limit`，但不把 `spent` 清零。把上限改到已花金额之下，则当天后续的正金额支付都会被拒绝，直到日序号向前滚动。

不使用 OpenZeppelin 的 `period_ledgers`（文档里的例子是 17280 个账本约等于 5 秒一个账本的一天）。Protocol 30 为更快的账本关闭去掉了障碍，账本个数不再是稳定的“一天”。

只读函数 `remaining_budget` 按同样规则计算“如果现在发生一笔支付，剩余是多少”，但不写存储。UI 必须读这个函数，不要把可能过期的 `spent` 直接当成今日已花。

## 审计记录如何在链上可复核

每一笔 `Allow`、`Deny` 和 `Recover` 都做两件事，发生在同一笔成功交易里：

1. 用上一条的链头计算本条 `entry_hash`，把新链头和序号写入实例存储。
2. 发出 `Decision` 合约事件，数据就是被哈希的那条结构。

创世链头是 32 个 0 字节，序号从 0 开始。第一条记录的 `prev_hash` 是创世链头，`seq` 为 1。

```text
entry_hash = sha256(AuditBody 的 Soroban XDR)
```

`AuditBody` 的字段顺序在 `contract-interface.md` 里固定。复核步骤：

1. 用 RPC `getEvents` 拉取该账户的 `Decision` 事件，按 `seq` 排序。
2. 从创世链头起，逐条检查 `prev_hash`，并按同一 XDR 重算 `entry_hash`。
3. 最后一条的 `entry_hash` 必须等于合约里的 `audit_head`，序号必须等于 `audit_seq`。

哈希链证明的是：在这条链头之前，日志没有被悄悄删掉或换序。它不证明链外的故事。`Allow` 的真实性还要看同一笔交易里的代币转账；`Deny` 的真实性是同一笔交易里余额不变且 `spent` 不变。

存储只保留链头，不保留全部历史。历史在事件里。Stellar RPC 的 `getEvents` 有有限的账本保留窗口（文档给出的默认值是 120960 个账本，大约 7 天，随出块速度变化）。演示当场复核足够。超过保留窗口后，链头仍然在，但旧事件需要自己归档。实例存储里再留最近 32 个 `entry_hash`，方便窗口内的抽查不依赖一次拉全量。这 32 条不是完整叙事，只是链头附近的锚。

`link_rejection` 不在本设计里。合约读不到另一笔交易的结果，无法核对外来的“失败哈希”。把一笔可能从未入账的模拟失败写进链，会让链头看起来比它实际证明的更多。

## 和 x402 / MPP 的关系

评委必经的三次支付调用账户的 `attempt`，使用演示脚本自己部署、自己铸造的 SEP-41 代币。这样不依赖 Circle 水龙头，商户地址也不需要经典信任线。

x402 在 Stellar 上用的是 Soroban 授权条目；MPP 的 charge 意图用的是 SAC `transfer`。两者最后都要智能账户同意一笔转账。本演示的 `attempt` 就是这道同意，只是把同意和限额写在同一笔成功交易里。

可选的第四步：若测试网上的 x402 facilitator 或 MPP charge 当时可用，代理再用同一账户对官方测试网 USDC 做一笔限额内支付。USDC 合约（公开的测试网资产，7 位小数）是 `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`，网络标识 `stellar:testnet`。这一步失败不影响三次必经场景。不使用主网 USDC，文档里不记录主网合约号。实现前用官方文档再核对一次测试网合约号。

官方 Agent Wallet 页面提醒：智能账户付款人需要的资源费远高于经典账户，facilitator 的费用上限可能不够。所以 USDC 路径是附加演示，不是评分所依赖的路径。

## 版本钉住

| 软件 | 版本 | 用途 |
| --- | --- | --- |
| 协议 | 30 Bell，测试网与主网均已升级 | 只连测试网 |
| Stellar CLI | 30.0.1 | 构建与部署。SDK 30 的合约必须用 CLI 30.0.0 或更新来构建 |
| Soroban Rust SDK | 30.0.0 | 账户和策略 |
| JavaScript SDK | 17.4.0 | 代理客户端和网页 |
| Node.js | 22.20 或更新 | 高于黑客松资源页的 22.12 下限，并满足 Scaffold 教程写出的 22.20 |

## 来源与核对状态

下面这些 URL 是写本文时打开或检索过的。实现时以当时的页面为准。

已对照过内容：

- Protocol 30 的内容与升级说明：<https://stellar.org/blog/developers/introducing-bell-protocol-30-on-stellar>，<https://stellar.org/blog/developers/bell-protocol-30-upgrade-guide>，<https://stellar.org/protocol-upgrades>
- 整秒时间戳与 CAP-88：<https://developers.stellar.org/docs/learn/fundamentals/stellar-data-structures/ledgers>，<https://docs.rs/soroban-sdk/latest/soroban_sdk/ledger/struct.Ledger.html>
- SDK 与 CLI 版本表：<https://developers.stellar.org/docs/networks/software-versions>
- SDK 30 发布说明（含“须用 CLI 30 构建”，以及该 SDK 版本本身尚未审计）：<https://stellar.org/blog/developers/soroban-rust-sdk-v30>，<https://github.com/stellar/rs-soroban-sdk/releases>
- 合约账户的限额与白名单模式：<https://developers.stellar.org/docs/build/guides/contract-accounts/advanced-patterns>
- 委托授权：<https://developers.stellar.org/docs/build/smart-contracts/example-contracts/delegate-auth>，<https://github.com/stellar/stellar-protocol/blob/master/core/cap-0071-01.md>，<https://stellar.github.io/js-stellar-sdk/migration/protocol-27-soroban-auth/>
- OpenZeppelin 策略、上下文规则、授权流、Agent Wallet：<https://docs.openzeppelin.com/stellar-contracts/accounts/policies>，<https://docs.openzeppelin.com/stellar-contracts/accounts/context-rules>，<https://docs.openzeppelin.com/stellar-contracts/accounts/authorization-flow>，<https://docs.openzeppelin.com/stellar-contracts/accounts/agent-wallet>
- `spending_limit` 读取 `transfer` 的第 3 个参数（金额）、滚动账本窗口、超限即 panic：<https://github.com/OpenZeppelin/stellar-contracts/blob/v0.8.0/packages/accounts/src/policies/spending_limit.rs>（行为依据检索到的源码片段；行号实现时再对）
- Smart Account Kit 的未审计声明、SDK 16 与 SDK 17 的 base64 边界、preimage-v1：<https://github.com/stellar/smart-account-kit/blob/main/README.md>，<https://github.com/stellar/smart-account-kit/blob/main/CHANGELOG.md>
- v0.8.0 部署清单（构建时的 soroban-sdk 是 28.0.0，CLI 是 28.1.0）：<https://github.com/stellar/smart-account-kit/blob/master/docs/deployments-stellar-accounts-0.8-2026-10-25.md>
- OZ `v0.9.0-rc.1`（2026-12-04，预发布，写明尚未审计）：<https://github.com/OpenZeppelin/stellar-contracts/releases/tag/v0.9.0-rc.1>
- 事件只在交易成功时进入被哈希的 `events`：<https://developers.stellar.org/docs/learn/fundamentals/stellar-data-structures/events>
- `getEvents` 与保留窗口：<https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getEvents>
- x402 与 MPP：<https://developers.stellar.org/docs/build/agentic-payments/x402>，<https://developers.stellar.org/docs/build/agentic-payments/x402/seller-and-agent-guide>，<https://developers.stellar.org/docs/build/agentic-payments/mpp>，<https://developers.stellar.org/docs/build/agentic-payments/mpp/charge-guide>
- 模糊测试：<https://developers.stellar.org/docs/build/guides/testing/fuzzing>
- Scaffold Stellar：<https://developers.stellar.org/docs/tools/scaffold-stellar>，<https://github.com/stellar-scaffold/cli>，<https://stellarscaffold.org/docs/tutorial/getting-started>

未能核实，实现时必须再查：

- OpenZeppelin `v0.9.0-rc.1` 是否依赖 soroban-sdk 30。发布说明没有写依赖版本。本设计不依赖这个 RC。
- Agent Wallet 页面说 Smart Account Kit 对 v0.8.0 摘要的支持“在 PR #17 审核中”。这次没有找到该 PR。Kit 的 0.9.0 变更日志（2026-10-25）已经写了 `preimage-v1`。以实现当天安装的包为准，不要以那句 PR 说明为准。
- 当前测试网 RPC 是否会把失败交易里的合约事件放进 `getEvents`。事件文档说被哈希的 `events` 只在成功时填充。stellar-rpc PR #459（<https://github.com/stellar/stellar-rpc/pull/459>）写了会存储失败交易的事件。两处对“拒绝时能不能靠事件”结论相反。本设计不依赖失败交易的事件。
- `__check_auth` 在 SDK 30 中的准确参数类型。下面接口文档给的是长期使用的形状；地址绑定改变的是被签名的载荷，不是本文假定的新参数。以 SDK 30 的自定义账户示例为准。
- 合约为自己的地址 `require_auth` 时是否一定不再进入 `__check_auth`。用单测确认。
- Scaffold Stellar 当前插件能否在 CLI 30.0.1 上跑通。文档没有写这组版本。跑不通就换 Vite。
- 黑客松资源页上的 Node 22.12。软件版本表里没有看到 Node 版本。x402 卖家指南写的是用 Node 24 测过命令。Scaffold 教程写的是 Node 22.20 或更高。演示钉在 22.20+。
- 测试网口令的精确字符串。实现时从 `@stellar/stellar-sdk` 17.4.0 的 `Networks.TESTNET` 读取，不手抄进业务逻辑。预期会看到公开的测试网口令 `Test SDF Network ; September 2015`。
- Coinbase x402 facilitator 与 `@stellar/mpp` 在黑客松那几天是否在线，以及智能账户的资源费是否落在赞助上限内。文档描述了这些服务，这次没有做连通性探测。
- 测试网 USDC 合约号在实现当天是否仍是卖家指南里的那个。指南与 CCTP 文档目前一致，部署前再查一次。
