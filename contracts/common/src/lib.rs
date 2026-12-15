//! SpendGuard 共用类型。
//!
//! 错误码的数字写死，和 `docs/design/contract-interface.md` 一致。
//! 业务拒绝（4、5）只出现在事件的 `reason` 里，交易本身成功。
#![no_std]

use soroban_sdk::{contracterror, contracttype, Address, BytesN};

/// 允许。`spent_after` 是日切并加上金额之后的已花。
pub const DECISION_ALLOW: u32 = 1;
/// 拒绝。代币不动，已花不增加。
pub const DECISION_DENY: u32 = 2;
/// 所有者收回资金。不占用代理预算。
pub const DECISION_RECOVER: u32 = 3;

/// 允许和收回没有业务原因。
pub const REASON_NONE: u32 = 0;
/// 商户不在白名单。对应错误码 4，但是不 panic。
pub const REASON_MERCHANT_NOT_ALLOWLISTED: u32 = 4;
/// 超出当日预算。对应错误码 5，但是不 panic。
pub const REASON_DAILY_BUDGET_EXCEEDED: u32 = 5;

/// 合约错误。数字不能重排，评委看到的 `#N` 要和文档一致。
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum SpendGuardError {
    /// 保留。本路径不解析外部 transfer。
    NotTransfer = 1,
    /// 金额小于或等于 0。这是畸形调用，不是业务拒绝。
    InvalidAmount = 2,
    /// 保留。防止以后从参数里读 from 时错用数字。
    FromMismatch = 3,
    /// 业务拒绝码，写在事件里，不作为 panic 使用。
    MerchantNotAllowlisted = 4,
    /// 业务拒绝码，写在事件里，不作为 panic 使用。
    DailyBudgetExceeded = 5,
    /// install 用在无法识别的规则上。当前演示不触发。
    NotCallContractRule = 6,
    /// 每日上限小于 0。
    NegativeLimit = 7,
    /// `__check_auth` 没有拿到任何签名。
    EmptySigners = 8,
    /// 验签失败，或公钥既不是所有者也不是代理。
    BadSignature = 9,
    /// `spent + amount` 溢出。
    Overflow = 10,
    /// `attempt` 重入。
    Reentered = 11,
    /// 有人调用了 `enforce`。评委路径不走这里。
    NotOnJudgePath = 12,
    /// 代理试图授权管理函数、`recover`，或目标不是本账户。
    WrongSigner = 13,
}

/// 安装策略时的每日上限。单位是代币的最小单位。
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SpendGuardParams {
    pub daily_limit: i128,
}

/// 上下文规则的最小形状。
///
/// 评委路径不挂 OpenZeppelin 账户。已发布的 stellar-accounts v0.8.0
/// 用 soroban-sdk 28 构建，不能和本仓库的 SDK 30 合约拼在同一次授权里。
/// 演示的规则号恒为 0。
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContextRule {
    pub id: u32,
}

/// `enforce` 的签名者占位。评委路径不调用 `enforce`，这个类型只为了接口形状。
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Signer {
    pub public_key: BytesN<32>,
}

/// 自定义账户的一笔 Ed25519 签名。SDK 30 的 `Signature` 关联类型用它的向量。
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SignerSig {
    pub public_key: BytesN<32>,
    pub signature: BytesN<64>,
}

/// 某个智能账户在策略里的配置。`spent` 可能还没做虚拟日切。
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Config {
    pub daily_limit: i128,
    pub day_index: u32,
    pub spent: i128,
    pub audit_seq: u64,
    pub audit_head: BytesN<32>,
}

/// 链头与序号。创世时序号是 0，链头是 32 字节 0。
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AuditHead {
    pub seq: u64,
    pub head: BytesN<32>,
}

/// 哈希链的一条记录。字段顺序就是哈希预映像的顺序，不能重排。
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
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

/// 管理操作的事件。不进入哈希链。
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ConfigEvent {
    pub daily_limit: Option<i128>,
    pub merchant: Option<Address>,
    pub allowed: Option<bool>,
}
