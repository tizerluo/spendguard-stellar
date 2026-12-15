# 进度

## 2026-12-15 账户骨架、白名单拒绝与测试网三笔支付

### 我们实现了哪些功能？

- 从默认分支 `main`（`ded586c`，不含设计历史）拉出 `cursor/spendguard-core-490f`。第一笔提交 `fc2e3051f56f39fd32f90ff6df2fa4a077fbd714` 的时间是 2026-12-15 04:07:57 UTC，只复制窗口前写在 `design/spendguard-plan` 上的设计文本。没有合并、变基或摘取那条分支。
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
