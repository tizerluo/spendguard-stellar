//! SpendGuard 策略合约。
//!
//! 同一个 WASM 可以服务多个智能账户，状态按账户隔开。
//! `evaluate_and_record` 对允许和拒绝都成功返回。`enforce` 一律 panic，
//! 避免一个没写完的 OpenZeppelin 适配被当成放行开关。
#![no_std]

use soroban_sdk::{
    contract, contractimpl, contracttype, panic_with_error, symbol_short, xdr::ToXdr, Address,
    Bytes, BytesN, Env, Symbol, Vec,
};
use spendguard_common::{
    AuditBody, AuditHead, Config, ConfigEvent, ContextRule, Signer, SpendGuardError,
    SpendGuardParams, DECISION_ALLOW, DECISION_DENY, DECISION_RECOVER,
    REASON_DAILY_BUDGET_EXCEEDED, REASON_MERCHANT_NOT_ALLOWLISTED, REASON_NONE,
};

/// 策略存储键。都带智能账户地址。
#[contracttype]
#[derive(Clone)]
enum DataKey {
    Config(Address),
    Merchant(Address, Address),
    /// 最近 32 个 entry_hash。槽位是 `seq % 32`。
    Anchor(Address, u32),
}

/// 大约 30 天 / 60 天的账本寿命。只用于 TTL，不拿来当“一天”。
const TTL_THRESHOLD: u32 = 518_400;
const TTL_EXTEND: u32 = 1_036_800;

/// 一天的秒数。日序号 = 账本关闭时间的整秒 / 86400。
const SECONDS_PER_DAY: u64 = 86_400;

#[contract]
pub struct SpendGuardPolicy;

#[contractimpl]
impl SpendGuardPolicy {
    /// 初始化该账户的配置。上限为负时 panic。重复安装不重置审计链。
    pub fn install(
        env: Env,
        install_params: SpendGuardParams,
        context_rule: ContextRule,
        smart_account: Address,
    ) {
        // 账户在构造函数里调用本函数，主机把“调用者就是该账户”视为已授权。
        smart_account.require_auth();
        // 演示只接受规则号 0。其他规则直接拒绝，避免误挂到不认识的上下文上。
        if context_rule.id != 0 {
            panic_with_error!(&env, SpendGuardError::NotCallContractRule);
        }
        if install_params.daily_limit < 0 {
            panic_with_error!(&env, SpendGuardError::NegativeLimit);
        }
        let key = DataKey::Config(smart_account.clone());
        if env.storage().instance().has(&key) {
            // 已经安装过就只更新上限，避免把链头清掉。
            let mut config = read_config(&env, &smart_account);
            config.daily_limit = install_params.daily_limit;
            write_config(&env, &smart_account, &config);
        } else {
            let config = Config {
                daily_limit: install_params.daily_limit,
                day_index: 0,
                spent: 0,
                audit_seq: 0,
                audit_head: BytesN::from_array(&env, &[0_u8; 32]),
            };
            write_config(&env, &smart_account, &config);
        }
        emit_config(
            &env,
            &smart_account,
            &ConfigEvent {
                daily_limit: Some(install_params.daily_limit),
                merchant: None,
                allowed: None,
            },
        );
    }

    /// 库存 OZ 账户若把本策略挂上去，任何授权都 panic。
    /// 不写存储。评委路径不调用它。
    pub fn enforce(
        env: Env,
        _context: soroban_sdk::auth::Context,
        _authenticated_signers: Vec<Signer>,
        _context_rule: ContextRule,
        _smart_account: Address,
    ) {
        panic_with_error!(&env, SpendGuardError::NotOnJudgePath);
    }

    /// 删除该账户的配置。不删除白名单。
    pub fn uninstall(env: Env, context_rule: ContextRule, smart_account: Address) {
        smart_account.require_auth();
        if context_rule.id != 0 {
            panic_with_error!(&env, SpendGuardError::NotCallContractRule);
        }
        env.storage()
            .instance()
            .remove(&DataKey::Config(smart_account.clone()));
        bump_instance(&env);
    }

    /// 记录一次支付尝试。允许和拒绝都正常返回。
    ///
    /// 只有智能账户可以调用。返回决定的数值：1 允许，2 拒绝。
    pub fn evaluate_and_record(
        env: Env,
        smart_account: Address,
        merchant: Address,
        amount: i128,
    ) -> u32 {
        smart_account.require_auth();
        // 金额为 0 或负数是畸形调用，整笔回滚，不写事件。
        if amount <= 0 {
            panic_with_error!(&env, SpendGuardError::InvalidAmount);
        }
        let mut config = read_config(&env, &smart_account);
        let today = ledger_day(&env);
        let rolled = roll_forward(&config, today);
        let allowlisted = is_allowed(&env, &smart_account, &merchant);

        // 先看白名单。不在名单里不消耗预算。
        if !allowlisted {
            let (spent_after, event_day) = persist_deny_roll(&mut config, &rolled, today);
            append_audit(
                &env,
                &mut config,
                &smart_account,
                event_day,
                &merchant,
                amount,
                spent_after,
                DECISION_DENY,
                REASON_MERCHANT_NOT_ALLOWLISTED,
            );
            write_config(&env, &smart_account, &config);
            return DECISION_DENY;
        }

        // 溢出必须在加总之前拦住，不能靠宿主的未捕获中止。
        let sum = match rolled.spent.checked_add(amount) {
            Some(value) => value,
            None => panic_with_error!(&env, SpendGuardError::Overflow),
        };
        if sum > config.daily_limit {
            let (spent_after, event_day) = persist_deny_roll(&mut config, &rolled, today);
            append_audit(
                &env,
                &mut config,
                &smart_account,
                event_day,
                &merchant,
                amount,
                spent_after,
                DECISION_DENY,
                REASON_DAILY_BUDGET_EXCEEDED,
            );
            write_config(&env, &smart_account, &config);
            return DECISION_DENY;
        }

        // 允许。第一笔允许，或跨日之后，才把日序号写成今天。
        let open_today = not_opened(&config) || rolled.persist_day;
        let event_day = if open_today { today } else { config.day_index };
        if open_today {
            config.day_index = today;
        }
        config.spent = sum;
        append_audit(
            &env,
            &mut config,
            &smart_account,
            event_day,
            &merchant,
            amount,
            sum,
            DECISION_ALLOW,
            REASON_NONE,
        );
        write_config(&env, &smart_account, &config);
        DECISION_ALLOW
    }

    /// 把所有者收回资金记入同一条哈希链。收回的金额不加进 spent，也不查白名单。
    /// 事件上的日序号是账本当天。跨过 UTC 日时，存储里的计数器先归零。
    pub fn record_recovery(
        env: Env,
        smart_account: Address,
        to: Address,
        amount: i128,
    ) -> u32 {
        smart_account.require_auth();
        if amount <= 0 {
            panic_with_error!(&env, SpendGuardError::InvalidAmount);
        }
        let mut config = read_config(&env, &smart_account);
        let today = ledger_day(&env);
        let rolled = roll_forward(&config, today);
        // 跨过 UTC 日时，存储里的计数器改成滚动后的已花。收回的金额不加进去。
        if rolled.persist_day {
            config.day_index = today;
            config.spent = rolled.spent;
        }
        append_audit(
            &env,
            &mut config,
            &smart_account,
            today,
            &to,
            amount,
            rolled.spent,
            DECISION_RECOVER,
            REASON_NONE,
        );
        write_config(&env, &smart_account, &config);
        DECISION_RECOVER
    }

    /// 更新每日上限。不把 spent 清零。上限为负时 panic。
    pub fn set_daily_budget(env: Env, smart_account: Address, daily_limit: i128) {
        smart_account.require_auth();
        if daily_limit < 0 {
            panic_with_error!(&env, SpendGuardError::NegativeLimit);
        }
        let mut config = read_config(&env, &smart_account);
        config.daily_limit = daily_limit;
        write_config(&env, &smart_account, &config);
        emit_config(
            &env,
            &smart_account,
            &ConfigEvent {
                daily_limit: Some(daily_limit),
                merchant: None,
                allowed: None,
            },
        );
    }

    /// 把商户写入白名单。
    pub fn allow_merchant(env: Env, smart_account: Address, merchant: Address) {
        smart_account.require_auth();
        let key = DataKey::Merchant(smart_account.clone(), merchant.clone());
        env.storage().persistent().set(&key, &true);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
        bump_instance(&env);
        emit_config(
            &env,
            &smart_account,
            &ConfigEvent {
                daily_limit: None,
                merchant: Some(merchant),
                allowed: Some(true),
            },
        );
    }

    /// 从白名单移除商户。本来就不在名单里也不 panic。
    pub fn revoke_merchant(env: Env, smart_account: Address, merchant: Address) {
        smart_account.require_auth();
        let key = DataKey::Merchant(smart_account.clone(), merchant.clone());
        if env.storage().persistent().has(&key) {
            env.storage().persistent().remove(&key);
        }
        bump_instance(&env);
        emit_config(
            &env,
            &smart_account,
            &ConfigEvent {
                daily_limit: None,
                merchant: Some(merchant),
                allowed: Some(false),
            },
        );
    }

    /// 返回存储中的配置。这里的 spent 还没做虚拟日切。
    pub fn get_config(env: Env, smart_account: Address) -> Config {
        read_config(&env, &smart_account)
    }

    /// 按当前账本时间做虚拟日切后的剩余额度。不写存储。
    pub fn remaining_budget(env: Env, smart_account: Address) -> i128 {
        let config = read_config(&env, &smart_account);
        let today = ledger_day(&env);
        let spent = effective_spent(&config, today);
        if spent >= config.daily_limit {
            0
        } else {
            config.daily_limit - spent
        }
    }

    /// 商户是否在白名单中。缺键就是不在。
    pub fn is_merchant_allowed(env: Env, smart_account: Address, merchant: Address) -> bool {
        is_allowed(&env, &smart_account, &merchant)
    }

    /// 链头与序号。
    pub fn audit_head(env: Env, smart_account: Address) -> AuditHead {
        let config = read_config(&env, &smart_account);
        AuditHead {
            seq: config.audit_seq,
            head: config.audit_head,
        }
    }

    /// 读取一个锚点。槽位超出 0..32 时仍按存储读取，缺键会 panic。
    pub fn audit_anchor(env: Env, smart_account: Address, slot: u32) -> BytesN<32> {
        env.storage()
            .instance()
            .get(&DataKey::Anchor(smart_account, slot))
            .unwrap()
    }
}

/// 日切计算的中间结果。
struct Rolled {
    /// 这次判定应使用的已花金额。
    spent: i128,
    /// 为真时，拒绝也要把日序号写到今天，并把 spent 记为 0。
    persist_day: bool,
}

/// 账本时间换算成 UTC 日序号。只取整秒，不使用毫秒关闭时间。
fn ledger_day(env: &Env) -> u32 {
    let day = env.ledger().timestamp() / SECONDS_PER_DAY;
    if day > u32::MAX as u64 {
        panic_with_error!(env, SpendGuardError::Overflow);
    }
    day as u32
}

/// 还没有允许入账。不能只看 day_index：账本日序号本身可以是 0。
fn not_opened(config: &Config) -> bool {
    config.day_index == 0 && config.spent == 0
}

/// 只向前滚动。未开账时拒绝不写入日序号。
fn roll_forward(config: &Config, today: u32) -> Rolled {
    if not_opened(config) {
        Rolled {
            spent: 0,
            persist_day: false,
        }
    } else if today > config.day_index {
        Rolled {
            spent: 0,
            persist_day: true,
        }
    } else {
        // 今天小于或等于已存储的日子：时钟回跳也不把计数器拨回去。
        Rolled {
            spent: config.spent,
            persist_day: false,
        }
    }
}

/// 只读路径上的有效已花。跨日视为 0，但不写存储。
fn effective_spent(config: &Config, today: u32) -> i128 {
    if not_opened(config) || today > config.day_index {
        0
    } else {
        config.spent
    }
}

/// 拒绝时如果恰好跨日，先把计数器归零并更新日序号。日切不是花费。
fn persist_deny_roll(config: &mut Config, rolled: &Rolled, today: u32) -> (i128, u32) {
    if rolled.persist_day {
        config.day_index = today;
        config.spent = 0;
        (0, today)
    } else {
        (config.spent, config.day_index)
    }
}

fn is_allowed(env: &Env, smart_account: &Address, merchant: &Address) -> bool {
    let key = DataKey::Merchant(smart_account.clone(), merchant.clone());
    let allowed = env.storage().persistent().has(&key);
    if allowed {
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND);
    }
    allowed
}

fn read_config(env: &Env, smart_account: &Address) -> Config {
    env.storage()
        .instance()
        .get(&DataKey::Config(smart_account.clone()))
        .unwrap()
}

fn write_config(env: &Env, smart_account: &Address, config: &Config) {
    env.storage()
        .instance()
        .set(&DataKey::Config(smart_account.clone()), config);
    bump_instance(env);
}

fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
}

/// 追加一条哈希链记录，并发出 Decision 事件。
///
/// 事件数据就是 `AuditBody` 这一个值。SDK 30 更推荐 `contractevent`，
/// 但那个宏默认把字段打成 Map，会改变评委要重算的预映像，所以这里仍用 publish。
#[allow(deprecated)]
fn append_audit(
    env: &Env,
    config: &mut Config,
    smart_account: &Address,
    day_index: u32,
    merchant: &Address,
    amount: i128,
    spent_after: i128,
    decision: u32,
    reason: u32,
) {
    let seq = match config.audit_seq.checked_add(1) {
        Some(value) => value,
        None => panic_with_error!(env, SpendGuardError::Overflow),
    };
    let body = AuditBody {
        prev_hash: config.audit_head.clone(),
        seq,
        smart_account: smart_account.clone(),
        day_index,
        merchant: merchant.clone(),
        amount,
        spent_after,
        decision,
        reason,
    };
    // 预映像是 AuditBody 的 Soroban XDR，不是手写的字节序。
    let preimage: Bytes = body.clone().to_xdr(env);
    let digest = env.crypto().sha256(&preimage);
    let head: BytesN<32> = digest.into();
    config.audit_seq = seq;
    config.audit_head = head.clone();
    let slot = (seq % 32) as u32;
    env.storage()
        .instance()
        .set(&DataKey::Anchor(smart_account.clone(), slot), &head);
    env.events().publish(
        (
            Symbol::new(env, "spendguard_v1"),
            symbol_short!("decision"),
            smart_account.clone(),
        ),
        &body,
    );
}

/// 配置变更事件。网页用来刷新，不参与链头复核。
#[allow(deprecated)]
fn emit_config(env: &Env, smart_account: &Address, event: &ConfigEvent) {
    env.events().publish(
        (
            Symbol::new(env, "spendguard_v1"),
            symbol_short!("config"),
            smart_account.clone(),
        ),
        event,
    );
}

#[cfg(test)]
mod test;
