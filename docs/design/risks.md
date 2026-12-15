# 风险与对策

只讨论测试网实现会碰到的技术风险。不涉及主网发布、真实资金或公开宣传。

## 协议 27 的委托授权

CAP-71 增加了 `delegate_account_auth`，以及带委托树的凭证 `SOROBAN_CREDENTIALS_ADDRESS_WITH_DELEGATES`。委托地址必须出现在凭证里，每一层按地址排序且不能重复。模拟默认不会发出这种凭证，客户端要自己组装。签的是绑定顶层地址的同一份载荷，不是每个委托自己的地址。

SDK 的迁移说明把默认凭证改成了 `ADDRESS_V2`。旧的未绑定地址的 `ADDRESS` 载荷仍然存在，但模拟和 `authorizeInvocation()` 默认不再用它。

对策：关键路径不使用委托。自定义账户在 `__check_auth` 里用 `ed25519_verify` 检查所有者和代理的签名，客户端签模拟返回的 `ADDRESS_V2` 载荷。不调用 `buildWithDelegatesEntry`，也不把代理做成 `Delegated(G-address)`。

若有人以后把所有者换成 OZ 外部验证器，就要同时处理 preimage-v1 摘要和可能的委托树。那是 passkey 试验，不是 12 月 18 日的门槛。试验失败就删掉，不影响 `attempt`。

来源：<https://github.com/stellar/stellar-protocol/blob/master/core/cap-0071-01.md>，<https://stellar.github.io/js-stellar-sdk/migration/protocol-27-soroban-auth/>，<https://developers.stellar.org/docs/build/smart-contracts/example-contracts/delegate-auth>。

## Smart Account Kit 未经独立审计

Kit 的 README 有明确警告：该 SDK、演示、中继代理和索引器集成没有经过独立的第三方安全审计；缺陷可能导致未授权交易、无法访问或资产损失。它还写明，底层 OpenZeppelin 合约有另一份范围不同的审计，而已部署的 v0.8.0 与 Protocol 27 工件使用的源码修订晚于那份审计的范围。

Kit 依赖 `@stellar/stellar-sdk` 16。黑客松应用使用 17.4.0。README 要求在边界上传递 base64 XDR，不能把 SDK 17 的交易对象直接交给 Kit。类型化策略客户端不包含我们的自定义策略。

对策：安装和运行路径都不依赖 `smart-account-kit`。不把它的测试网部署清单写进演示配置。文档里提到它，只是为了说明为什么不把它放在关键路径上。

来源：<https://github.com/stellar/smart-account-kit/blob/main/README.md>，<https://github.com/stellar/smart-account-kit/blob/master/docs/deployments-stellar-accounts-0.8-2026-10-25.md>。

Agent Wallet 页面说 Kit 对账户 v0.8.0 摘要的支持还在 PR #17。这次没有找到该 PR。Kit 0.9.0 的变更日志已经记录了 `preimage-v1`。那句 PR 说明视为过时。即便日志是对的，上面的审计和 SDK 主版本问题仍然成立，所以结论不变。

## OpenZeppelin 账户与 spending_limit

`spending_limit` 没有商户参数，窗口按账本滚动，超限 panic，历史最多 815 条。Agent Wallet 教程把超限留在模拟阶段。事件文档写明，被共识哈希的合约事件列表只在交易成功时填充。用 panic 做拒绝，评委可能没有交易哈希，也没有 `Decision` 事件。

v0.8.0 的已发布 WASM 用 soroban-sdk 28.0.0 和 CLI 28.1.0 构建。升级指南说已有合约在协议 30 之后仍能运行，但新合约要用 SDK 30，并且必须用 CLI 30 构建。把 SDK 28 的账户和 SDK 30 的策略接在同一次授权里，不在我们验证过的组合之内。

`v0.9.0-rc.1`（2026-12-04）写明是审计用预发布，尚未审计，不要用于生产。它的 SDK 依赖版本这次没有从发布说明里看到。

Soroban Rust SDK 30 自己的发布说明也写了：这个 SDK 版本尚未审计。

对策：两个合约都用 SDK 30.0.0 与 CLI 30.0.1 从源码编译，只部署测试网。`evaluate_and_record` 对业务拒绝成功返回并写事件。`enforce` 若被调用则 panic，避免一个没写完的 OZ 适配被当成放行开关。演示代币只铸造我们自己的测试余额。

来源：<https://docs.openzeppelin.com/stellar-contracts/accounts/policies>，<https://docs.openzeppelin.com/stellar-contracts/accounts/agent-wallet>，<https://github.com/OpenZeppelin/stellar-contracts/releases/tag/v0.9.0-rc.1>，<https://stellar.org/blog/developers/soroban-rust-sdk-v30>，<https://stellar.org/blog/developers/bell-protocol-30-upgrade-guide>，<https://developers.stellar.org/docs/learn/fundamentals/stellar-data-structures/events>。

## 测试网 x402 与 MPP 不一定能用

文档确认的事实：

- x402 在 Stellar 上使用 Soroban 授权条目，测试网网络名是 `stellar:testnet`，测试网 USDC（7 位小数）合约为 `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`。
- Coinbase facilitator 支持 `stellar:testnet` 并可以赞助手续费。OpenZeppelin 也有一套测试网 facilitator URL。这次没有对这两个端点做连通性探测。
- MPP charge 是逐笔 SAC `transfer`。MPP 的 session / channel 规范页面写着仍在起草。
- Agent Wallet 页面写明：智能账户付款人需要的资源费远高于经典账户，要先确认 facilitator 的费用上限装得下。
- 经典 G 账户持有 USDC 需要信任线。合约地址不需要。Circle 水龙头这次没有验证是否对脚本开放。

对策：评委必经路径使用脚本部署并铸造的 7 位小数演示代币，商户也是脚本创建的地址，不需要信任线和水龙头。x402 或 MPP 只作为可选的第四步。探测失败就在页面和 README 标明跳过。不把“文档里存在 facilitator”写成“我们完成了一笔 x402 支付”。

来源：<https://developers.stellar.org/docs/build/agentic-payments/x402>，<https://developers.stellar.org/docs/build/agentic-payments/x402/seller-and-agent-guide>，<https://developers.stellar.org/docs/build/agentic-payments/mpp>，<https://developers.stellar.org/docs/build/agentic-payments/mpp/charge-guide>。

## 失败交易上的事件

若实现不小心让业务拒绝 panic，则：

- 按事件文档，成功路径才会填充被哈希的 `events`。
- stellar-rpc PR #459 声称 `getEvents` 会存储失败交易的事件，并停止存储诊断事件。诊断事件本身不进入账本哈希。
- 两份材料对“评委能不能用 `getEvents` 看到拒绝”并不一致。

对策：不依赖这个未决行为。Allow、Deny、Recover 都走成功入账的交易。评委用交易哈希、余额和事件三条一起看。模拟阶段的 `Deny` 返回值只作为提交前的提示，页面在轮询完成之前不把它显示成链上记录。

## RPC 保留窗口

`getEvents` 只保留有限账本，文档中的默认是 120960 个账本，大约 7 天，并随出块间隔变化。超过窗口后，链头还在合约里，早期事件不一定还能从 RPC 拉到。

对策：演示和彩排放在同一周。合约保存链头和最近 32 个 `entry_hash`。README 里的哈希是评委的入口；事件重算是当场的检查，不承诺永久存档。

来源：<https://developers.stellar.org/docs/data/apis/rpc/api-reference/methods/getEvents>。

## 时间与“一天”的含义

`env.ledger().timestamp()` 仍是整秒。CAP-88 的毫秒关闭时间不进入这个值。连续账本可以共享同一个整秒。关闭时间可能落后几秒或超前最多约 60 秒。

对策：日序号用整秒除以 86400，只在新序号更大时重置。单元测试覆盖同一秒、同一日、下一日和向前拨钟。不使用 17280 个账本当一天。账本变快时，按账本设置的 `valid_until` 会提前到期；本设计的代理权限不设账本到期，收回权限靠所有者轮换密钥的后续工作。演示周期内不轮换。

来源：<https://developers.stellar.org/docs/learn/fundamentals/stellar-data-structures/ledgers>，<https://stellar.org/blog/developers/bell-protocol-30-upgrade-guide>。

## 所有者可以绕过限额

这是产品决定，不是漏洞，但容易被讲错。所有者的 `recover` 不看白名单，也不计入代理的 `spent`。若把所有者密钥也交给代理，限额就没有意义。

对策：两把密钥分开生成。网页把预算标成代理预算。`recover` 进入同一条哈希链，类型为 `Recover`，避免出现一笔改了余额却不在链上的转账。三分钟脚本默认不演示 `recover`，README 用一句话写清。

## 代理绕过 `attempt`

若 `__check_auth` 放行任意合约调用，代理可以自己签 `token.transfer`，策略不会运行。

对策：代理只被接受于本账户的 `attempt`。单测断言内部转账不会再次把任意 `transfer` 授权给代理。重入锁挡住代币回调里的第二次 `attempt`。测试失败时停止加功能，先收紧授权。

## 资源费与 Friendbot

智能账户的授权模拟比经典账户贵。费用账户的测试网 XLM 可能不够。

对策：启动脚本在模拟之后若余额不足，就再请 Friendbot 注资并重试有限次数。仍失败则退出并说明这是手续费不足，而不是规则拒绝。不通过删掉签名来“修好”费用。

Friendbot 或测试网 RPC 本身不可用时，演示无法部署。12 月 22 日的彩排哈希留在 README 里，供评委在页面打不开时仍能打开先前的交易。彩排不能代替评委自己跑 `npm run demo`。

## Scaffold 与 CLI 30

Scaffold 文档把 `stellar scaffold` 当作 CLI 插件，默认开发流程会起本地 quickstart（那一步需要 Docker）。这次没有验证 `stellar-scaffold-cli` 0.0.34 能否加载 CLI 30.0.1。

对策：`npm run demo` 部署到公开测试网，不启动本地链。插件在 12 月 15 日若无法加载，当天就改用 Vite + React + SDK 17.4.0，命令名不变。不把 Docker 写进评委前置。

来源：<https://developers.stellar.org/docs/tools/scaffold-stellar>，<https://github.com/stellar-scaffold/cli>，<https://stellarscaffold.org/docs/tutorial/getting-started>。

## Node 版本说法不一致

黑客松资源页要求 Node 22.12 或更新。Stellar 软件版本表这次没有列出 Node。x402 卖家指南写的是命令在 Node 24 上跑过。Scaffold 教程写 Node 22.20 或更高。

对策：演示钉在 Node 22.20+。`npm run demo` 在更旧的 Node 上直接退出并打印要求。不在 22.12 与 22.20 之间再找一个折中版本。

## 合约为自己授权这一假设

设计假定：账户在 `attempt` 里调用 `token.transfer` 时，代币对账户地址的 `require_auth` 不会再次进入 `__check_auth`。这是 Soroban 合约代表自己花费的常规模型，但这次没有用 SDK 30 跑过一遍。

对策：这是 12 月 16 日单元测试的第一条断言。若主机再次进入 `__check_auth`，只把“当前合约调用自己所持代币”的那一个上下文加进允许列表，并继续拒绝外部直接提交的 `transfer`。不要为此改用委托授权。

## 哈希链能证明什么

链头证明条目没有在链头之后被删改。它不证明一条由链外塞进来的失败交易哈希。所以接口里没有 `link_rejection`。Deny 的证明是那笔成功交易自身：事件、未变化的余额、未增加的 `spent`。

SDK 30 会把规范里的重名类型改成 `State2` 这样的名字，从而改变生成客户端。对策：审计结构只用 `AuditBody` 这一个名字，并用一条固定输入的哈希单测钉住 XDR 预映像。
