# SpendGuard 合约接口

本文给实现用的签名、存储、事件、错误码和授权模型。签名用 Rust 形状书写，便于对照 Soroban SDK 30.0.0。它们不是本分支里的源码。

中文注释写在每条函数上方，实现时保留。

## 选择

做**自定义策略合约**，并由一个**薄的自定义智能账户**调用它。

复用 OpenZeppelin `spending_limit` 或 Smart Account Kit 里对它的封装，满足不了这个产品：

- 该策略只接受挂在 `CallContract(代币)` 规则上的 `transfer`，金额取参数下标 2。它不看收款人。
- 窗口是 `period_ledgers` 的滚动账本，不是 UTC 日。协议 30 之后，账本个数不再稳定地等于一天。
- `enforce` 必须在条件失败时 panic。Agent Wallet 教程里的超限结果是模拟错误 `Error(Contract, #3221)`，示例在提交前退出，没有交易哈希。
- 它的事件主题是 `spending_limit_enforced`，数据里没有商户、没有拒绝原因、也没有把上一条哈希链进来。
- 历史条目上限 815。代理微支付会把窗口打满，之后是 `HistoryCapacityExceeded`。
- Kit 的类型化策略客户端只覆盖 threshold、weighted threshold 和 spending limit 这三种示例策略。

自定义策略仍然实现 OpenZeppelin 文档中的 `Policy` 三个入口，以便将来挂到库存 OZ 账户上时失败即关闭。评委路径不走 panic。评委路径调用 `evaluate_and_record`，允许和拒绝都成功返回。

不使用 OZ `v0.9.0-rc.1`。该标签写明是审计用的预发布，尚未审计。已发布的 v0.8.0 账户 WASM 用 soroban-sdk 28 构建。关键路径上的两个合约都用 SDK 30.0.0 和 CLI 30.0.1 编译，避免把 SDK 28 的 WASM 和 SDK 30 的策略拼在一次授权里。

Smart Account Kit 不参与构造、签名或提交。可选的后期试验：所有者改用 passkey。那不是 12 月 18 日门槛之前的工作。

## 策略合约 `SpendGuard`

存储按账户隔离，同一个 WASM 可以服务多个智能账户。演示只用一个账户、一个代币、一个预算。

### 安装参数

```rust
/// 安装时的每日上限，单位是代币的最小单位。
pub struct SpendGuardParams {
    pub daily_limit: i128,
}
```

### OZ 风格的三个入口

文档页上的 trait 使用拥有所有权的参数；检索到的 v0.8.0 `spending_limit` 源码使用引用。以实现当天 `stellar-accounts` 里真实 trait 的参数形态为准，再决定要不要写引用。下面按文档页的形态列出。

```rust
/// 初始化该账户在本策略下的配置。上限为负时 panic。
fn install(
    e: &Env,
    install_params: SpendGuardParams,
    context_rule: ContextRule,
    smart_account: Address,
);

/// 库存 OZ 账户若把本策略挂到代币规则上，任何授权都 panic。
/// 评委路径不调用它。挂上它是为了失败即关闭，而不是为了放行转账。
fn enforce(
    e: &Env,
    context: Context,
    authenticated_signers: Vec<Signer>,
    context_rule: ContextRule,
    smart_account: Address,
);

/// 删除该账户这一条规则的配置。不删除白名单。
fn uninstall(
    e: &Env,
    context_rule: ContextRule,
    smart_account: Address,
);
```

`install` 和 `uninstall` 首先 `smart_account.require_auth()`。`enforce` 直接 `panic_with_error!(NotOnJudgePath)`。不要在 `enforce` 里写存储。

### 评委路径

```rust
/// 记录一次尝试。Allow 与 Deny 都正常返回。
/// 仅智能账户可以调用。返回 Decision 的数值。
pub fn evaluate_and_record(
    e: Env,
    smart_account: Address,
    merchant: Address,
    amount: i128,
) -> u32;
```

调用顺序：

1. `smart_account.require_auth()`。
2. 金额 `<= 0` 则 panic `InvalidAmount`。这是畸形调用，不是业务拒绝。
3. 读白名单。不在名单里：追加 `Deny` / `MerchantNotAllowlisted`，不改 `spent`，返回 `Deny`。
4. 按架构文档的规则做只向前的日切。然后若 `spent + amount` 溢出，panic `Overflow`。若和大于 `daily_limit`：追加 `Deny` / `DailyBudgetExceeded`，不改 `spent`，返回 `Deny`。
5. 否则把 `spent` 加上 `amount`，追加 `Allow`，返回 `Allow`。

`recover` 不走这个函数。账户在所有者路径上单独调用 `record_recovery`。

```rust
/// 把所有者收回资金记入同一条哈希链。不改变 spent，不检查白名单。
pub fn record_recovery(
    e: Env,
    smart_account: Address,
    to: Address,
    amount: i128,
) -> u32;
```

### 所有者管理

这些函数只做 `smart_account.require_auth()`。代理调不到它们，因为账户的 `__check_auth` 不接受代理对这些函数的授权。策略合约不再维护第二套管理员公钥。

```rust
/// 更新每日上限。不重置 spent。上限为负时 panic。
pub fn set_daily_budget(e: Env, smart_account: Address, daily_limit: i128);

/// 把商户写入白名单。
pub fn allow_merchant(e: Env, smart_account: Address, merchant: Address);

/// 从白名单移除商户。不存在则记一次成功的空操作，不 panic。
pub fn revoke_merchant(e: Env, smart_account: Address, merchant: Address);
```

### 只读

```rust
/// 返回存储中的配置。spent 可能还没做“虚拟日切”。
pub fn get_config(e: Env, smart_account: Address) -> Config;

/// 按当前账本时间做虚拟日切后的剩余额度，不写存储。
pub fn remaining_budget(e: Env, smart_account: Address) -> i128;

/// 商户是否在白名单中。
pub fn is_merchant_allowed(e: Env, smart_account: Address, merchant: Address) -> bool;

/// 链头与序号。
pub fn audit_head(e: Env, smart_account: Address) -> AuditHead;
```

## 智能账户 `SpendGuardAccount`

```rust
/// 创建账户。owner 与 agent 是 Ed25519 公钥，各 32 字节。
pub fn __constructor(
    e: Env,
    owner: BytesN<32>,
    agent: BytesN<32>,
    token: Address,
    policy: Address,
    daily_limit: i128,
);

/// SDK 30 自定义账户的授权入口。参数形态以 SDK 示例为准。
/// 代理只能通过 attempt 的上下文；其余只接受 owner。
pub fn __check_auth(
    e: Env,
    signature_payload: Hash<32>,
    signatures: Vec<SignerSig>,
    auth_contexts: Vec<Context>,
) -> Result<(), Error>;

/// 代理或所有者发起的一次支付尝试。返回 Allow 或 Deny 的数值。
pub fn attempt(e: Env, merchant: Address, amount: i128) -> u32;

/// 仅所有者。把代币转到 to，并记一条 Recover。不受预算和白名单约束。
pub fn recover(e: Env, to: Address, amount: i128);

/// 仅所有者。转调策略合约上的同名管理函数。
pub fn set_daily_budget(e: Env, daily_limit: i128);
pub fn allow_merchant(e: Env, merchant: Address);
pub fn revoke_merchant(e: Env, merchant: Address);
```

`attempt` 的本体：

1. 置重入锁。已置位则 panic `Reentered`。
2. 调用 `policy.evaluate_and_record`，把自己的地址作为 `smart_account`。
3. 返回值是 `Allow` 时，调用 `token.transfer(当前合约, merchant, amount)`。
4. 清除重入锁并返回该决定。
5. 返回值是 `Deny` 时不转账。

`SignerSig` 在实现时定义成一个合约类型：公钥 `BytesN<32>` 加上 64 字节 Ed25519 签名。`__check_auth` 用 `env.crypto().ed25519_verify` 对照 `signature_payload`。验签失败 panic `BadSignature`。不要自己拼 Protocol 27 的预映像；客户端签模拟给出的 `ADDRESS_V2` 载荷。

构造函数把 `daily_limit` 交给 `policy.install`。账户不另存一份上限，避免两处数字分叉。账户实例存储只保留 `owner`、`agent`、`token`、`policy` 和重入锁。

## 回退：单合约 `SimpleGuard`

12 月 18 日若账户和策略的授权还对不上，删掉独立策略，把上面的状态和函数收进一个合约。对外仍是 `__constructor`、`__check_auth`、`attempt`、`recover` 和三个管理函数。事件与错误码不变。评委脚本不需要知道内部曾经想拆成两个合约。

## 存储

策略合约。键都带 `smart_account`，满足 OZ 对有状态策略“按账户隔离”的要求。演示没有 OZ 的 `context_rule_id`；回退成单合约后仍然使用同一键形状，规则号恒为 0，以免演示数据布局再改一次。

| 键 | 存储类 | 值 |
| --- | --- | --- |
| `Config(account)` | 实例 | `Config` |
| `Merchant(account, merchant)` | 持久 | `bool`。缺键即不在白名单 |
| `Anchor(account, slot)` | 实例 | `BytesN<32>`。`slot = seq % 32`，最近 32 个 `entry_hash` |

```rust
pub struct Config {
    pub daily_limit: i128,
    pub day_index: u32,
    pub spent: i128,
    pub audit_seq: u64,
    pub audit_head: BytesN<32>,
}

pub struct AuditHead {
    pub seq: u64,
    pub head: BytesN<32>,
}
```

创世 `audit_head` 为 32 字节 0，`audit_seq` 为 0，`day_index` 为 0，`spent` 为 0。

持久白名单条目在每次写入时延长 TTL。实例配置在每次 `evaluate_and_record` 和每次管理写入时延长 TTL。演示周期短于归档窗口，仍要写延长，避免评委隔夜再打开时条目过期。

## 事件

```rust
pub struct AuditBody {
    pub prev_hash: BytesN<32>,
    pub seq: u64,
    pub smart_account: Address,
    pub day_index: u32,
    pub merchant: Address,
    pub amount: i128,
    pub spent_after: i128,
    pub decision: u32,
    pub reason: u32,
}
```

字段顺序就是哈希预映像的顺序，不要重排。

```text
entry_hash = sha256(AuditBody 的 Soroban XDR)
```

实现时使用 SDK 30 的 XDR 编码助手（预期是 `ToXdr`）。单测里固定一条已知输入的哈希，防止编码器被换成另一种字节序。SDK 30 会把重名的类型在规范里改名；`AuditBody`、`Config`、`Decision` 各自只用一个名字。

`decision`：

| 值 | 名称 | spent_after |
| --- | --- | --- |
| 1 | Allow | 本次日切并加上 amount 之后的 spent |
| 2 | Deny | 与调用前的有效 spent 相同（日切已经发生的话，是日切后的 0 加上 0） |
| 3 | Recover | 与代理预算计数器无关，等于调用前的有效 spent |

Deny 若恰好跨日，先把计数器日切到 0 并更新 `day_index`，再写 `spent_after = 0`。日切本身要发生，否则过了午夜的第一笔拒绝会让只读剩余额度仍显示昨天的 `spent`。日切不是“花费”。

`reason`：Allow 和 Recover 为 0。Deny 为下面的 `MerchantNotAllowlisted` 或 `DailyBudgetExceeded`。

主题，三个，都在主机的主题数量限制之内：

```text
("spendguard_v1", "decision", smart_account)
```

数据即 `AuditBody`。`Recover` 的 `merchant` 字段填写收款地址 `to`。

管理操作另发一条不进入哈希链的事件，主题 `("spendguard_v1", "config", smart_account)`，数据里带新的上限或商户地址和 `allowed: bool`。配置事件帮助网页刷新，不参与链头复核。

## 错误码

`#[contracterror]`，`#[repr(u32)]`。数字写死，避免重排枚举导致评委看到的 `#N` 对不上文档。

| 码 | 名称 | 何时 |
| --- | --- | --- |
| 1 | NotTransfer | 保留。本路径不解析外部 `transfer`。不要复用这个数字。 |
| 2 | InvalidAmount | 金额 `<= 0` |
| 3 | FromMismatch | 保留，防止将来有人从参数里读 `from` 时错用数字 |
| 4 | MerchantNotAllowlisted | 业务拒绝，不 panic |
| 5 | DailyBudgetExceeded | 业务拒绝，不 panic |
| 6 | NotCallContractRule | `install` 被用在无法识别的规则上时 |
| 7 | NegativeLimit | 上限 `< 0` |
| 8 | EmptySigners | `__check_auth` 没有给出任何签名 |
| 9 | BadSignature | Ed25519 验证失败，或公钥既不是 owner 也不是 agent |
| 10 | Overflow | `spent + amount` 溢出 |
| 11 | Reentered | `attempt` 重入 |
| 12 | NotOnJudgePath | 有人调用了 `enforce` |
| 13 | WrongSigner | 代理试图授权管理函数或 `recover` |

业务拒绝的 4 和 5 出现在事件的 `reason` 里，交易本身成功。其余码是 panic，交易失败。演示的三次场景不依赖这些 panic。

## 授权模型

| 动作 | 谁的签名 | 交易源 |
| --- | --- | --- |
| `attempt` | 代理或所有者 | 测试网费用账户，只付手续费 |
| `set_daily_budget`、`allow_merchant`、`revoke_merchant`、`recover` | 仅所有者 | 同一个费用账户即可 |
| `evaluate_and_record`、`record_recovery` | 由智能账户的 `require_auth` 满足，不单独给代理一把能直调策略的钥匙 | 作为账户调用的子调用 |

费用账户的密钥不能移动演示代币。它不是 `owner`，也不是 `agent`。

代理公钥不拥有 `Default` 那样的“匹配一切”规则。本账户没有上下文规则表；函数名白名单写在 `__check_auth` 里，效果相同：代理的权限面只有 `attempt`。

所有者可以 `recover` 到任意地址，包括不在白名单里的地址，金额也可以大于当日剩余。产品含义是：限额约束的是代理，不是人。网页上要把“剩余预算”标成代理预算，避免评委以为所有者也被限额。

## 代币假设

`transfer(from, to, amount)` 三个参数，`from` 是智能账户。这与 SEP-41 和 OZ `spending_limit` 读取 `args[2]` 作为金额的做法一致。演示代币由我们部署，实现时用该合约的规范再确认一次参数顺序。

金额使用代币最小单位。演示代币使用 7 位小数，和测试网 USDC 的小数位一致，让可选的 USDC 路径不用换算规则。1 个代币 = `10_000_000`。

不接受 `transfer_from`、`approve`、`burn`。账户代码里没有这些调用。

## 客户端签名

1. 用费用账户模拟 `attempt`。
2. 从模拟结果取出智能账户的 `ADDRESS_V2` 授权条目。SDK 17 默认就走地址绑定后的载荷。不要设置回退到旧 `ADDRESS` 载荷的开关。
3. 用代理的 Ed25519 种子签该载荷，把签名写回条目。
4. 再模拟一次。业务拒绝在这里仍然是成功的模拟：返回值是 `Deny`。
5. 组装、用费用账户签名、提交、轮询，直到拿到交易哈希。

Allow 和 Deny 都执行第 5 步。不要在模拟返回 `Deny` 时退出。

JavaScript 依赖只声明 `@stellar/stellar-sdk` 17.4.0。不安装 `smart-account-kit`，因此不存在 SDK 16 与 SDK 17 两份 XDR 类的问题。
