# 进度

## 2026-12-15 账户骨架、白名单拒绝与测试网三笔支付

### 我们实现了哪些功能？

- 从默认分支 `main`（`ded586c`，不含设计历史）拉出 `cursor/spendguard-core-490f`。第一笔提交 `fc2e3051f56f39fd32f90ff6df2fa4a077fbd714` 的时间是 2026-12-15 04:07:57 UTC，把窗口前写在 `design/spendguard-plan` 上的设计文本复制进 `docs/design/`，并带上 `rust-toolchain.toml`、`.gitignore` 和 `.env.example`。那一笔没有合约代码。没有合并、变基或摘取设计分支。
- 钉住工具链：`soroban-sdk` 30.0.0、Stellar CLI 30.0.1、`@stellar/stellar-sdk` 17.4.0、Node 22.24.0。Rust 钉在 1.92.0，目标 `wasm32v1-none`。
- 四个 crate：公共错误码和类型、最小 SEP-41 演示代币、SpendGuard 策略、薄智能账户。账户的 `__check_auth` 区分所有者和代理。代理只能授权本合约的 `attempt`。`recover`、改预算和改白名单只接受所有者。
- 策略按“先白名单、再预算”判定。拒绝是成功返回加 `Deny` 事件，不转代币，也不增加 `spent`。每日计数按 UTC 日序号只向前滚动。所有者收回资金记成 `Recover`，不占用代理预算。
- 单元测试：账户 8 个、策略 17 个、代币 2 个，全部通过。
- `npm run demo` 在测试网部署了三个合约，铸造了代币，加入了商户 A，并提交了 S1 Allow、S2 超预算 Deny（reason 5）和 S3 非白名单 Deny（reason 4）。合约号和交易哈希写在 README 与 `testnet/day16-results.json`。密钥只在 gitignore 的 `.env` 里。

### 我们遇到了哪些错误？

- 环境里的 rustc 一开始是 1.83，低于 SDK 30 的最低要求。装上 1.91.0 之后，CLI 30.0.1 又拒绝用 1.91.0 编译合约。
- 策略把 `day_index == 0` 当成“还没开账”。账本时间戳为 0 时，第一笔允许写下的日序号也是 0，下一笔会被当成新的一天并把已花金额清零。测试计划里的 `1_700_000_000` 和再加 86399 秒也不是同一个 UTC 日。
- `env.events().all()` 只保留最后一次成功调用的事件。中间再读余额或配置，决策事件就没了。
- 协议 30 默认禁止一个合约被另一个合约重入。恶意代币在 `transfer` 里回调 `attempt` 时，主机直接返回 `InvalidAction`，合约自己的 `Reentered`（11）还没机会执行。失败会回滚，所以用存储标记去观察锁也会一起消失。
- SDK 17 的 XDR 类型不再使用旧的 `switch()`。上传交易的返回值解析因此中断，第一笔上传哈希没有留在脚本输出里。
- 自定义账户签名之后直接提交，`verify_sig_ed25519` 以 `ExceededLimit` 失败。第一次模拟还没执行验签，写进交易的指令预算不够。
- `try_*` 返回的是 `soroban_sdk::Error`，不能直接和枚举比较。事件体的 XDR 编码也不能和 SDK 的 `ToXdr` 混用。

### 我们是如何解决这些错误的？

- 安装 Rust 1.92.0 和 `wasm32v1-none`，并写进 `rust-toolchain.toml`。CLI 接受这个版本，也高于 SDK 要求的 1.91.0。
- “未开账”改成 `day_index == 0 && spent == 0`。日切测试改用对齐到 UTC 零点的时间戳。同一天的第二笔会累加，跨过零点才清零。
- 测试在发出事件的那一次调用之后立刻读取事件，不再先读别的合约。
- 重入锁仍然留在 `attempt` 里。测试断言主机拒绝后整笔回滚，审计序号保持 0。没有把代理的权限扩大到任意 `transfer`。
- 按 SDK 17 的 `type` 字段读取 `scvBytes`。随后用 Horizon 把费用账户的交易列出来，用 RPC 的返回值区分上传、部署和铸造，把哈希补进结果文件。
- 签完授权条目后，用 `authMode: "enforce"` 再模拟一次，让预算包含验签，再签外层交易并提交。S1、S2、S3 都成功入账。
- 合约错误和 `SpendGuardError::X.into()` 比较。事件预映像用 `stellar_xdr::WriteXdr::to_xdr`，避免调用到 SDK 那个需要 `Env` 的同名方法。

## 2026-12-15 哈希链复核与 12 月 18 日门槛

### 我们实现了哪些功能？

- 账户单测补上 S1–S3 的链头断言：序号 3，链头等于第三条的哈希，第一条 `prev_hash` 为全零。策略单测写明测试计划里的两个时间戳会跨过 UTC 午夜，日切测试仍用对齐后的日起点。单元测试现在是账户 8、策略 18、代币 2。
- `client/spendguard.mjs` 成为代理客户端。它只签模拟给出的 ADDRESS_V2，签完用 enforce 再模拟，并提供 `attempt`、白名单、收回和 `getEvents` 重算。
- `npm run recompute` 对已部署账户重算哈希链。先核对了第一套账户，链头 `d56a3e0e62f286b7fdbd5008809d4325560635de7ebfec3beccb77f5cd1419cb` 与合约一致。
- 12 月 18 日门槛用新账户重跑。S1、S2、S3 都入账，重算通过。随后收回 `1000000`，再允许支付剩余的 `6000000`，整条链序号 5，重算仍然通过。没有启用 SimpleGuard。结果在 `testnet/day18-results.json`。

### 我们遇到了哪些错误？

- 这一轮的新账户复跑没有失败。第一套账户的 `getEvents` 一次就对上了链头，所以没有改走单合约回退。
- 测试计划把 `1_700_000_000` 与再加 86399 秒写成同一天。按 UTC 日序号，这两个时间戳并不在同一天。

### 我们是如何解决这些错误的？

- 复跑通过，双合约路径保留。签名、提交和重算都走 `SpendGuard` 模块。
- 日切单测继续用对齐到零点的时间戳，并加了一条断言说明原来的两个采样点会跨日。合约的日序号公式没有改。

## 2026-12-15 演示页面、模糊测试和评委边界

### 我们实现了哪些功能？

- `http://localhost:5173` 接上了。页面显示当日预算、白名单、三个支付按钮、交易哈希、账户和商户余额，以及浏览器自己对事件 XDR 做的 SHA-256 重算。签名留在 `client/spendguard.mjs`，浏览器拿不到密钥。
- `npm run demo` 从空的 `.env` 生成密钥、向 Friendbot 申请测试网 XLM、部署三个合约、铸造、只把商户 A 加入白名单，然后打开页面。打开时已花金额是 0，链序号是 0。三个按钮才提交 S1、S2、S3。
- 页面上点完三笔：S1 `1db40da6adec253036e98666540ee7c9bc18cafb279102d694cf5f25d34c25fc`（Allow），S2 `bbe81c734ab7a6fe96f1992ee2e324faf65418f8748a3d76fd157533b4184e47`（reason 5），S3 `1473ba14d144da8062ba1df686085bcf303b465ba34d8946bdc9d7f680c4e5e8`（reason 4）。三笔之后链头 `23fddaf4134de1d2456174980b95328039cdadc7d3cfa7ba27ef041daef6d09e`。新合约号在 `testnet/day19-page.json`。
- 空白名单时页面写「还没有商户」。移出商户 A 后再点 0.4，入账为拒绝 reason 4，文案不是网络错误，余额不变。交易 `3609cddf84260e3a2f26a7fa9e59f80a9ae3ccae2033a11cc28e28eb03f16f13`。
- RPC 或提交失败时接口返回 `included: false`，页面留下上一笔哈希，并写明没有新的链上记录。`STELLAR_NETWORK=public` 或主网 RPC 会在部署前拒绝启动。重算对不上时页面显示「重算不通过」。
- 单元测试补上所有者改预算和白名单、代理被拒绝后存储不变、重入后 `spent` 仍为 0。现在是账户 9、策略 18、代币 2。页面文案和网络检查另有 16 个 Node 测试。
- 代理不能改预算、不能直接授权 `transfer`，重入整笔回滚。重入仍被主机以 `InvalidAction` 拦住，合约自己的 `Reentered`（11）不会先执行。
- 加了一个 `cargo-fuzz` 目标 `spendguard_attempt`。x402 / MPP 这一轮跳过，README 和页面都写明了，没有把它写成已完成。

### 我们遇到了哪些错误？

- 测试网 `getEvents` 在大约 20000 个账本的窗口上直接返回空列表。页面因此把一条完整的链显示成重算不通过。
- `try_*` 成功时，模糊测试里读不到 `env.events()`。断言「必须有一条 Decision 事件」把成功的支付当成了崩溃。
- 线程消毒器第一次链接失败：`rust-lld` 找不到 `libstdc++`。更早一次则是 nightly 的标准库没有带上同一套 sanitizer。
- 这一页账户在点完三笔之后，为了看空白名单又移出了商户 A。评委若现在打开，白名单是空的，S1 会得到 reason 4，而不是表格里的 Allow。

### 我们是如何解决这些错误的？

- 读事件时从 100 个账本试到 5000 个。过宽的空窗口不再覆盖已经读到的事件。浏览器重算三笔之后显示通过，对不上时显示不通过。
- 模糊测试改为以存储里的 `audit_head` 判断成功。事件还在的时候才核对预映像。合约没有改。
- 安装 nightly 的 `rust-src`，用 `--build-std` 编译标准库，并把 `LIBRARY_PATH` 指到 gcc 13 的 `libstdc++`。
- 新开一页演示就要重新跑 `npm run demo`，它会部署一个还没花预算的账户。这一套已经点过的账户留在 `testnet/day19-page.json`，不覆盖更早的 day16 和 day18 记录。

## 2026-12-15 审查修复

### 我们实现了哪些功能？

- 代币自己转给自己时，在鉴权和金额检查之后直接返回。余额不变，不再增发。零金额和负金额仍然拒绝。
- 账户在构造、`attempt`、`recover`、改预算、改白名单和 `set_agent` 成功结束时延长实例存储寿命（阈值 518400，延长到 1036800）。策略在白名单键存在时，读取路径上也延长该键的寿命。
- 所有者可以用 `set_agent` 轮换代理公钥。代理调用它得到 `WrongSigner`。存储里的新公钥被测试断言。
- 收回资金的事件使用账本当天的日序号，以及滚动后的已花金额。跨过 UTC 日时，存储里的计数器归零，收回的金额不加进去。同一天收回仍然不改变已花金额。
- `npm run demo` 把当场记录写到 gitignore 的 `testnet/live-run.json`。账户号对不上就不沿用旧支付。已提交的 day16、day18、day19 记录不能被写入。
- 页面按钮按 S1、S2、S3 顺序解锁。上一笔没有入账时，下一笔保持禁用。提交过程中全部按钮禁用。
- 根目录增加 MIT `LICENSE`。各个 `Cargo.toml` 和 `package.json` 写上 `license = "MIT"`。
- README 中英文都写明：设计笔记在提交窗口开放前起草，全部代码在窗口内编写。运行步骤包含 `npm install` 和 Stellar CLI 30.0.1 的发行包。第一笔提交的文件列表改成设计文档、`rust-toolchain.toml`、`.gitignore` 和 `.env.example`。
- 单元测试：账户 10 个、策略 19 个、代币 3 个。Node 测试 19 个。全部通过。
- `spendguard_attempt` 用线程消毒器和 `--build-std` 跑了 3482 次，26 秒，退出码 0，覆盖 5183。没有崩溃样本。

### 我们遇到了哪些错误？

- 自己转给自己时，同一把余额先减后加，第二次写回的是减之前的余额加金额，等于增发。
- 收回资金的事件沿用存储里的旧日序号和旧已花金额。跨过 UTC 日之后，事件和存储都还停在昨天。
- 演示脚本把当场支付合并进已提交的 `testnet/day19-page.json`。
- 三个支付按钮在任意一笔请求结束后会全部重新启用，S2 可以排在 S1 前面。

### 我们是如何解决这些错误的？

- `from == to` 时在金额检查之后返回。测试先铸造 10000000，再自转 50000000，余额仍是 10000000。
- 收回前用当天日序号做向前滚动。需要落账时把日序号和已花写成滚动后的值。事件的 `spent_after` 用滚动后的已花，不加上收回金额。跨日测试断言事件日序号是新的一天、`spent_after` 是 0、存储里的 `spent` 也是 0。
- 演示改写 `testnet/live-run.json`。服务端拒绝以 day16、day18、day19 结果文件作为写入路径。账户不同就丢掉文件里的支付列表。
- 按钮是否可点改由已入账的场景决定：S1 可点，S2 要有已入账的 S1，S3 要有已入账的 S2。请求未结束时全部禁用。

### 彩排

- 按 README，从干净目录执行 `npm install` 和 `npm run demo`。新的费用账户由脚本生成，工作区里的 `.env` 没有改。
- 新合约：代币 `CAIC43SJOA7NPONS4OXPBVTFVGUOI5ZTCYS723ZCTKNLBFYQBNCP6EN5`，策略 `CBLU4UTJJNESMYM5U3CUXDTDAJYXSCNTODGHKFDZP3ENKLFHDPUIRXMY`，账户 `CAF4OHDSYQZF7CC4KJXRXTISPUIKR2VY66ZJCYPPMJSF6HDKH4JD2VUU`。部署交易 `b4780e1351305ae4b5eeb9c32e8392331a40198cf5c183e4aee48180df8b84c3`。
- 页面打开时已花 0、序号 0。S2 和 S3 一开始是禁用的。点 S1 时三个按钮都禁用。S1 入账后才放开 S2，S3 仍禁用。S2 入账后才放开 S3。
- S1 `d3de76d69b52518f190f76d5ac452fd1befd4f66f87ba0e130724be16d86ef84`（decision 1，reason 0）。S2 `5b5a4120219e847e27152850efe7d5a151c399708e04a36be4cbc41f43558bcc`（decision 2，reason 5）。S3 `9e43c09f4c14784b49c1847a8fe0128f23a1798f167ddd8f8a28d4ad57656157`（decision 2，reason 4）。
- 浏览器重算通过，序号 3，链头 `7d6af2c1f5d00b61ee60a62a8be937b47f4b945b3a9384c6ed385ac338b15e64`。`npm run recompute testnet/rehearsal-page.json` 得到同一个链头。
- `npm run recompute testnet/day19-page.json` 也通过。那套账户后来还有空白名单的第 4 条，所以命令打印的链头是 `8d53f95d0802587b8412f3d9a7134a76ea332a3957968d22a36e2ed808726ae8`，不是三笔之后的 `23fddaf4…`。README 按这个结果写明。
- gitleaks 对仓库历史扫描，没有发现泄漏。公开的合约地址和交易哈希在 `.gitleaks.toml` 里允许通过。`.env` 不在允许名单里。

## 2026-12-15 规则代理与本地商户

### 我们实现了哪些功能？

- 规则代理没有模型。三笔报价都调用智能账户的 `attempt`，由代理密钥签名。代理不预判预算，也不调用 `transfer`、`mint` 或 `recover`。
- 本地 HTTP 商户是模拟。它只根据链上交易决定结果：允许才返回数据，拒绝、没入账或商户金额对不上都返回 402，并且不带数据。请求里自报的 decision 不会被采纳。
- `npm run agent-demo` 每次生成新的测试网费用账户，写到 gitignore 的 `.env.agent-demo`，不改 `.env`。终端打印 stellar.expert 测试网链接。当场记录在 gitignore 的 `testnet/agent-live.json`。一次干净运行提交在 `testnet/agent-demo.json`。
- 那次运行：代币 `CBJNLDF5DAMLOMZBVH4DPJ2W5CSBALQCS4ZRE6X4VRJZI5RUMG6YHGKP`，策略 `CCO2FN7JRMOWI5S65KPF6P3NPNOXVNTKU6YAPBP5IMMO4DKHFXBADU2X`，账户 `CCBOFQSHO6MIM2UAMN5ZQT4JSIJFI7QUJTGKULW7ARX5ZQAYZFRXW72U`。部署交易 `0f3eadb12b1d9faa63de2713156e35810189fd2a5f70764e92d5c50e7fe75d27`。
- 限额内 `b512ac9cc69a951c8226a7a6fd871fff25d50628fdc9b0cf65e15b093e70071b`，decision 1，接口 200，账户从 50000000 减到 46000000，商户 A 收到 4000000。超预算 `ce40ddf8e480b729ec2bb73e94df83a9c593194c4ebf92bc23a84ee57e780d1c`，decision 2，reason 5，接口 402，余额不变。名单外 `7369dedb50c06918bc42028522c1be303649384e46822716a15b4010da0f1e3e`，decision 2，reason 4，接口 402，余额不变。重算通过，序号 3，链头 `f9044dda4bd31ba60a60a614b95122bbadf41b920d52332031ab7ef2d368ede3`。
- 页面上 S1 入账后禁用。收回按钮要等 S1 入账才启用。
- `npm run recompute <文件>` 在结果文件已有合约号时，不再要求 `.env` 里的密钥。空密钥不会再走到 “encoded argument must be of type String”。
- README 的 CLI 安装改为解压到 `/tmp`。仓库根目录的 `stellar` 二进制和发行包被 gitignore。
- `package-lock.json` 的根包写上 `license: MIT`。

### 我们遇到了哪些错误？

- 只读重算如果用一把还没上链的随机密钥去模拟，RPC 会说账户不存在。
- 空的 `.env` 让 `Keypair.fromSecret` 收到空值，报错不是“缺少合约号”。

### 我们是如何解决这些错误的？

- 文件里已经有三个合约号、又没有密钥时，向 Friendbot 申请一个临时测试网账户，只用来模拟读取。这个账户不写入 `.env`，也不签名提交。
- 计划函数先检查网络和合约号。缺合约号时直接说明缺合约号。有合约号且没有密钥时走只读路径。

## 2026-12-15 商户只认本策略的 Decision，并拒绝重放

### 我们实现了哪些功能？

- 本地商户放行前核对三件事：事件由这次部署的策略合约发出，主题是 `spendguard_v1` 和 `decision`，账户与报价一致。商户和金额也必须与报价一致。
- 每张报价带一次性报价号和口令，写进付款请求。成功放行过的交易哈希记在集合里。同一笔 Allow 再换第二份相同报价时，商户直接返回 402，消息是「这笔交易已经用过」，不再查链。
- 测试覆盖别的合约发出的相似事件，以及重放同一哈希。两条都得到 402，并且没有数据。
- `npm run agent-demo` 在三笔链上付款之后演示这次重放。重放没有新交易，余额不变。重算序号仍是 3。
- 这次干净运行：代币 `CBN7MFX3UBAXMJ7KIGXQ7DA67XCORUTSQ5VVLWIKVTBPTL6CRJWEZWB3`，策略 `CD7BNHJNT466BI5MIEQB3L7P64IVE4ZE5H26P64DHU7DEN7EKGLHMB4P`，账户 `CDX2WOYKPFUBLQ5VLWP6OOGTWUHZ5QT3PPF4SDR6X6XW452KLMHQO5KR`。部署交易 `503b00640b54cabc57a77ef59924d0bde5d66e8559d2adaf16b0214845cfb93e`。
- 限额内 `e817b971f9dffc0c4e55fd54889317b6383ecd727ba99d21803625c71c36a698`，账本 6257901，decision 1，接口 200。超预算 `2f1967bdc55c93b897a6d2547bb149f3197f30b4c7a8b43704b7ff36c00cee31`，decision 2，reason 5，接口 402。名单外 `651981963e1d331bdf110d3c02360226f03631879424224a063f75724bfdc04b`，decision 2，reason 4，接口 402。链头 `8adb10a9810dcd17ba32f2b707302b6584eb8e62de518d72c6b8ea68b8b7658d`，序号 3。重放用的是限额内那一笔哈希，接口 402，`newTx` 为 false。

### 我们遇到了哪些错误？

- 只看事件数据里的 `decision == 1` 会把别的合约造出的相似字段也当成允许。
- 商户不记下已经用过的交易哈希，所以同一笔 Allow 可以换第二份相同报价。

### 我们是如何解决这些错误的？

- 付款核对改读事件的合约号、主题和账户。对不上就当作没有这笔 Decision，接口返回 402。
- 放行成功后把交易哈希放进集合。下一次请求带同一个哈希时直接 402，不提交新的 `attempt`。
- 重新跑了一次 `npm run agent-demo`，把新的合约号和哈希写进 `testnet/agent-demo.json` 和 README。空密钥重算通过，链头与记录一致。

## 2026-12-15 商户哈希大小写与并发占用

### 我们实现了哪些功能？

- 交易哈希在检查和记录前都收成小写，并且必须是 64 位十六进制。请求里的哈希必须和查到的链上哈希相同。小写付过一次之后，用大写再换一张新报价会得到 402。
- 查链之前先把哈希放进已用集合。核对失败才从集合里拿掉。两笔同时提交同一哈希时，只有一笔返回 200。
- README 写明：演示里的已用集合只在内存中，进程退出就清空。正式环境要把这个集合持久化。已提交的测试网合约号和交易哈希没有改。

### 我们遇到了哪些错误？

- 已用集合用请求原文检查，放行时记下的是链上哈希。大小写不同就会被当成两笔。
- 检查和记录之间有一次查链。两笔请求可以都通过检查，然后都放行。

### 我们是如何解决这些错误的？

- 两边都先规范化。对不上、或不是 64 位十六进制，就返回 402，不放行。
- 检查通过后立刻占住哈希，再去查链。不是 200 就把占位移除，已经成功的哈希继续留在集合里。

## 2026-12-15 本地 MCP

### 我们实现了哪些功能？

- 在 `mcp/` 加了一个本地 stdio 服务器，用官方 `@modelcontextprotocol/sdk`。`npm run mcp` 启动它。不发布到 npm，也没有公开端点。
- 工具只有三个：`spendguard_pay` 用代理密钥调用已有的 `attempt`，返回 Allow 或 Deny、reason、交易哈希和 stellar.expert 链接；`spendguard_status` 返回今日已花、每日上限、白名单和链头；`spendguard_verify` 重算哈希链。报价号只留在工具参数里，不上链。
- 不加载所有者密钥和费用密钥。没有收回、转账、铸造或管理工具。模型不能绕过链上策略。
- 测试覆盖工具列表、允许和拒绝的映射，以及结果里不出现密钥。
- 沿用已部署账户跑了一次，没有重新部署。限额内 `5be69aecccf0f57123612aca651f490e80ad5f7a695daa6e24cc4b79e2d6c10a`，decision 1。超预算 `fd2f9ec4d0849e86a16b71400f632fd644d41cd6719c424f00e4aa9a7f118d04`，decision 2，reason 5。链头 `749f79185c3e433122a47c5fc4e55a2563aebe0d3e795ba7a82c3bf1817ef612`，序号 5。记录在 `testnet/mcp-demo.json`。

### 我们遇到了哪些错误？

- 提交交易需要手续费账户。代理地址之前没有测试网 XLM。
- 同一账户上又多了两笔 Decision 之后，重算 `testnet/agent-demo.json` 会打印到序号 5，而不再停在文件里记下的序号 3。

### 我们是如何解决这些错误的？

- 用 Friendbot 给代理地址申请测试网 XLM，让这把密钥同时付手续费和签 `attempt`。不把所有者密钥读进来。
- README 写明代理演示文件里的三笔链头没变。同一条命令现在核对到序号 5，新的链头记在 MCP 这一节。

## 2026-12-15 MCP 环境文件与付款校验

### 我们实现了哪些功能？

- `npm run mcp:setup` 从 `.env.agent-demo` 写出 gitignore 的 `.env.mcp`。里面有代理密钥、三个合约号，以及已有的公开商户地址。不写所有者密钥和费用密钥，也不改 `.env`。代理地址没有测试网账户时才向 Friendbot 申请。
- `.env.mcp` 由 `.gitignore` 忽略。
- `spendguard_pay` 的金额上限是 10^15 最小单位，小于 i128 的最大值。商户地址用 `StrKey.isValidEd25519PublicKey` 做校验和。超过上限或校验失败时不调用 `attempt`。

### 我们遇到了哪些错误？

- README 没有写 `.env.mcp` 怎么来。
- 金额只检查是正整数，商户地址只检查形状，校验和错误的地址也能进工具。

### 我们是如何解决这些错误的？

- 增加生成脚本，并在中文和英文说明里写上命令。测试确认写出的文件不含所有者密钥，且 `.env.mcp` 被 git 忽略。
- 付款前先做上限和校验和。两种失败都有测试，并且不会调用 `attempt`。没有重新部署。

## 2026-12-22 彩排修复

### 我们实现了哪些功能？

- README 的运行章节列出 `cargo test --workspace`、`npm run test:web`、`npm run test:agent`、`npm run test:mcp` 和 `npm run build:contracts`。
- 增加 `npm run mcp:demo`，一次跑通状态、付款和重算。`mcp/record.mjs` 优先读当前的 `.env.mcp` 或最新代理演示环境，不再因为账户和已提交的 `testnet/agent-demo.json` 不同而失败。记录仍只写 gitignore 的 `testnet/mcp-live.json`。
- `.gitleaks.toml` 改回 `[allowlist]`。gitleaks 8.21.2 和 8.30.1 都不再把公开测试网哈希报成泄漏。README 写明验证版本是 8.30.1。
- S2 和 S3 入账后与 S1 一样锁住按钮。单测覆盖入账后不能再点。

### 我们遇到了哪些错误？

- 重新跑 `npm run agent-demo` 之后，`.env.agent-demo` 里是新账户，记录脚本却拿它和已提交的旧账户比较，直接失败。
- 同时写 `[allowlist]` 和 `[[allowlists]]` 时，gitleaks 8.30.1 拒绝加载。只写新格式时，8.21.2 会把公开哈希报成 `generic-api-key`。
- S2、S3 在入账后仍然可以再点。

### 我们是如何解决这些错误的？

- 记录脚本改跟当前环境，部署哈希只从账户相同的实时文件里取。已提交的记录文件仍然禁止写入。重新跑 `agent-demo`、`mcp:setup` 和 `mcp:demo` 后，新账户完成状态、限额内允许、超预算拒绝和重算。已提交的 `testnet/agent-demo.json` 与 `testnet/day19-page.json` 没有被改写。
- 配置只保留 `[allowlist]`。两个版本扫描都是 0 泄露。
- 场景一旦出现在已入账列表里，对应按钮就关闭。页面上 S1、S2、S3 入账后都不能再点，也没有多出交易。
