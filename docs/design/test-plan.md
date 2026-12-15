# SpendGuard 测试计划

链上行为以测试为准。评委打不开的哈希，或和事件对不上的余额，都算没做。全部在测试网或本地 `Env` 里进行，不碰主网。

三次演示场景的数字在单元测试、测试网集成和网页按钮里使用同一组值。

## 固定场景数字

演示代币 7 位小数。每日上限 `10_000_000`（1 个代币）。

| 编号 | 收款人 | 金额 | 调用前 spent | 预期决定 | 调用后 spent | 余额 |
| --- | --- | --- | --- | --- | --- | --- |
| S1 | 白名单商户 A | `4_000_000` | 0 | Allow (1) | `4_000_000` | 账户减 `4_000_000`，A 增加 `4_000_000` |
| S2 | 商户 A | `7_000_000` | `4_000_000` | Deny (2)，reason 5 | `4_000_000` | 双方不变 |
| S3 | 未列入的商户 B | `1_000_000` | `4_000_000` | Deny (2)，reason 4 | `4_000_000` | 双方不变 |

S3 单独再跑一遍：把 spent 预设为 0，确认“不在白名单”不会因为金额还够就被记成花费。

S1 的事件：`seq = 1`，`prev_hash` 为 32 字节 0，`spent_after = 4_000_000`，`reason = 0`。S2、S3 的 `prev_hash` 等于上一条的 `entry_hash`。三笔之后 `audit_seq = 3`，`audit_head` 等于第三条的 `entry_hash`。

## 单元测试

使用 `soroban-sdk` 的 `Env`，不连网络。每个测试独立注册合约。

授权与隔离：

- 代理调用 `attempt` 成功走到策略。
- 代理调用 `set_daily_budget`、`allow_merchant`、`revoke_merchant`、`recover` 得到 `WrongSigner` (13)，存储不变。
- 所有者可以改上限、改白名单、`recover`。
- 费用来源的概念在单测里不存在；另有一个无关密钥调用 `attempt` 得到 `BadSignature` (9)。
- 直接调用策略的 `evaluate_and_record` 而不带账户授权，失败。
- `enforce` 返回 `NotOnJudgePath` (12)，且不写 `audit_seq`。

金额与预算：

- S1、S2、S3 的表格。
- 恰好等于剩余额度的支付 Allow；比剩余多 1 的支付 Deny，reason 5。
- 金额 0 和负数 panic `InvalidAmount` (2)，无事件，`audit_seq` 不变。
- `spent + amount` 溢出 panic `Overflow` (10)。构造方式是把上限设到接近 `i128::MAX` 的合法值，再传入一个会使和溢出的金额。若上限本身不能这么大，则用测试替身把 `spent` 预置到接近上限的值。溢出路径必须在加总之前拦住，不能靠宿主的未捕获中止。
- 把上限改成低于当前 `spent` 的正数之后，下一笔正金额 Deny；`spent` 仍是旧值。
- 上限为负，`set_daily_budget` 与 `install` panic `NegativeLimit` (7)。

白名单：

- 未添加时 `is_merchant_allowed` 为 false。
- 添加后为 true。撤销后为 false。
- 撤销一个本来就不在名单里的地址，不 panic。
- 撤销后立刻 `attempt`，得到 reason 4，且不增加 `spent`。

日切。用 `env.ledger().set_timestamp`：

- 时间戳 `1_700_000_000` 与 `1_700_000_000 + 86399` 属于同一日。两笔各 `4_000_000` 的 Allow 之后 `spent = 8_000_000`。
- 再把时间戳设为 `1_700_000_000 + 86400`，支付 `10_000_000`，Allow，`spent` 等于 `10_000_000` 而不是 `18_000_000`。
- 把时间戳拨回前一日，再支付 `1_000_000`。若当前存储的日序号已经是较新的一天，则不重置，按当天剩余判断。这个测试把“只向前”写成断言。
- 同一时间戳推进账本序号两次，不重置。
- 跨日的第一笔是 Deny（商户不在名单里）时，`day_index` 更新，`spent` 变为 0。随后同一天的 S1 规模支付仍然 Allow。
- `remaining_budget` 在跨日之后、任何写入之前，返回完整上限，并且不改变存储中的 `spent`。

审计：

- 连续三笔的 `prev_hash` 串起来，重算的哈希等于 `audit_head`。
- Deny 不增加 `spent`，但 `audit_seq` 增加，链不断。
- `recover` 记 `decision = 3`，`spent` 不变，代币按金额移动，链头前进。
- 最近 32 个锚点与事件哈希一致。第 33 笔覆盖最旧的槽，链头仍等于最后一条。

重入与内部授权：

- `attempt` 期间 `__check_auth` 的上下文只有 `attempt`。若单测观察到内部 `transfer` 再次进入 `__check_auth`，测试失败并停下来改设计，不要把代理的权限扩到任意 `transfer`。
- 代币合约在 `transfer` 里回调 `attempt` 时，得到 `Reentered` (11)，整笔回滚，`spent` 与链头都不变。

回退单合约若启用，上述断言原样跑在那个合约上。不保留两套预期。

## 测试网集成

网络只使用测试网 RPC `https://soroban-testnet.stellar.org`。口令从 SDK 的 `Networks.TESTNET` 读取。

一次集成脚本完成：

1. Friendbot 给费用账户注资。
2. 部署演示代币、策略、账户。铸造余额给账户。上限设为 `10_000_000`。白名单只有商户 A。
3. 提交 S1、S2、S3。每笔都轮询到入账。
4. 断言三笔的状态都是成功。
5. 用 RPC 读代币余额、`get_config`、`audit_head`。
6. `getEvents` 过滤策略合约、主题 `spendguard_v1` / `decision` / 该账户，得到至少这三笔的事件。按 `seq` 重算哈希链。
7. 把三个交易哈希和两个合约号打印出来，供 README 填表。不打印密钥。

另外两笔：

- 所有者 `recover` `1_000_000` 到一个不在白名单的地址。交易成功，代理的 `spent` 仍是 `4_000_000`，链头前进。
- 把账本时间留在同一天，再由代理支付 `6_000_000` 给 A（剩余 `6_000_000`）。预期 Allow。这证明 S2 没有把预算偷偷扣掉。

资源费：记录 S1 的模拟资源费。若费用账户余额不够，集成脚本加大 Friendbot 注资，而不是改合约去跳过授权。

可选，不阻塞：对官方测试网 USDC 再跑一笔 S1 规模的支付，但只在脚本探测到 x402 或 MPP 的测试网端点返回可用时执行。探测失败就打印 `SKIP optional rail`，退出码仍为 0。不把跳过写成“已用 x402 付成”。

## 性质与模糊测试

按官方模糊测试指南使用 `cargo-fuzz`：nightly、`cargo fuzz init`、合约 `crate-type` 同时包含 `lib` 与 `cdylib`、fuzz 目标依赖带 `testutils` 的 `soroban-sdk`。命令形态：

```bash
cargo +nightly fuzz run --sanitizer=thread spendguard_attempt
```

输入用 `arbitrary` 派生，至少包含：

- `amount: i128`
- `merchant_pick: u8`（映射到“白名单内 / 白名单外 / 零地址这样的边界地址”）
- `timestamp: u64`
- `limit: i128`
- `is_agent: bool`

每次迭代在新的 `Env` 里部署，随机执行 1 到 20 次 `attempt` 或管理调用。断言：

- `spent` 永远 `>= 0` 且 `spent <= daily_limit`。上限中途被调低时，`spent` 可以暂时大于新上限，但此后直到日切，`spent` 不再增加。
- 返回 `Deny` 或 panic 的那一次调用前后，代币总供给不变，`spent` 不增加。panic 时 `audit_seq` 也不增加。
- `Allow` 时收款人余额的增量等于 `amount`，且收款人当时在白名单里。
- `day_index` 单调不减。
- 每次成功的 `evaluate_and_record` 或 `record_recovery` 之后，`audit_head` 等于用上一条链头重算的结果，`seq` 正好加 1。
- 代理身份不能使 `daily_limit` 或白名单发生变化。

第一轮先跑到覆盖 S1–S3 附近的输入即可，把崩溃样本留在仓库的 fuzz 语料里。不追求一整夜的运行。若某个断言失败，先改合约，再把该输入收成单元测试。

不把 `cargo-afl` 作为门槛。官方文档同时写了 afl；一套 cargo-fuzz 就够交代码质量里的性质测试。

## 演示场景与网页

网页三个按钮分别提交 S1、S2、S3，预期与表格一致。按钮在前一笔入账前不可重复提交，避免并行的两笔 Allow 用同一笔剩余额度。

网页在每笔之后显示：

- 交易哈希，链到测试网浏览器的交易页。
- 返回的 `decision` 与 `reason`。
- 账户与商户的余额。
- `remaining_budget` 与 `audit_head` 的前 8 字节，以及“重算通过 / 不通过”。

重算在浏览器里做：取回事件，按与合约相同的 XDR 预映像计算 SHA-256。与链头不一致时页面显示失败，而不是只显示绿勾。

空状态：白名单为空时按下 S1，预期与 S3 相同（reason 4），页面把这说成“还没有商户”，而不是网络错误。

错误状态：RPC 超时或费用账户 XLM 不足时，页面保留上一次成功的哈希，并写出这次没有新的链上记录。不要把模拟返回值伪装成已入账。

## 评委必须能复核的东西

README 里最终要有：

- 测试网策略合约号、账户合约号、演示代币合约号。
- S1、S2、S3 的交易哈希。
- 每笔的预期决定，与本文表格相同。

评委不需要相信网页上的文字。他们可以用哈希在测试网浏览器或 `getTransaction` 里看到成功状态，用余额接口看到只有 S1 转了账，用 `getEvents` 重算到与 `audit_head` 相同的链头。
