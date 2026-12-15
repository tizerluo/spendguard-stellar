//! 演示用的最小 SEP-41 代币。
//!
//! 只实现评委路径需要的 `transfer` / `balance`，外加铸造。
//! 小数位是 7，和测试网 USDC 一致。1 个代币 = 10_000_000。
//! 不提供 `approve`、`transfer_from`、`burn`。
#![no_std]

use soroban_sdk::{contract, contractimpl, contracttype, Address, Env, String};
use spendguard_common::SpendGuardError;

/// 实例存储和余额的键。
#[contracttype]
#[derive(Clone)]
enum TokenKey {
    Admin,
    Decimals,
    Name,
    Symbol,
    Balance(Address),
}

/// 大约 30 天的账本数，只用于延长存储寿命，不用于预算窗口。
const TTL_THRESHOLD: u32 = 518_400;
/// 延长到大约 60 天，避免评委隔夜再打开时余额过期。
const TTL_EXTEND: u32 = 1_036_800;

#[contract]
pub struct Token;

#[contractimpl]
impl Token {
    /// 创建演示代币。`admin` 可以铸造，不能绕过智能账户的限额。
    pub fn __constructor(
        env: Env,
        admin: Address,
        decimals: u32,
        name: String,
        symbol: String,
    ) {
        env.storage().instance().set(&TokenKey::Admin, &admin);
        env.storage().instance().set(&TokenKey::Decimals, &decimals);
        env.storage().instance().set(&TokenKey::Name, &name);
        env.storage().instance().set(&TokenKey::Symbol, &symbol);
        // 构造时就延长实例寿命。
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
    }

    /// 小数位。演示固定为 7。
    pub fn decimals(env: Env) -> u32 {
        env.storage().instance().get(&TokenKey::Decimals).unwrap()
    }

    /// 代币名称。
    pub fn name(env: Env) -> String {
        env.storage().instance().get(&TokenKey::Name).unwrap()
    }

    /// 代币符号。
    pub fn symbol(env: Env) -> String {
        env.storage().instance().get(&TokenKey::Symbol).unwrap()
    }

    /// 读取余额。没有记录就是 0。
    pub fn balance(env: Env, id: Address) -> i128 {
        balance_of(&env, &id)
    }

    /// 管理员铸造。金额必须为正。
    pub fn mint(env: Env, to: Address, amount: i128) {
        let admin: Address = env.storage().instance().get(&TokenKey::Admin).unwrap();
        admin.require_auth();
        if amount <= 0 {
            soroban_sdk::panic_with_error!(&env, SpendGuardError::InvalidAmount);
        }
        let next = match balance_of(&env, &to).checked_add(amount) {
            Some(value) => value,
            None => soroban_sdk::panic_with_error!(&env, SpendGuardError::Overflow),
        };
        let key = TokenKey::Balance(to);
        env.storage().persistent().set(&key, &next);
        bump(&env, &key);
    }

    /// SEP-41 转账。`from` 必须授权。
    ///
    /// 智能账户调用自己的地址时，主机不会再次进入 `__check_auth`。
    pub fn transfer(env: Env, from: Address, to: Address, amount: i128) {
        // 先授权，再动余额。调用者是账户自己时，这一步由主机隐式通过。
        from.require_auth();
        if amount <= 0 {
            soroban_sdk::panic_with_error!(&env, SpendGuardError::InvalidAmount);
        }
        // 自己转给自己时，减完再加会写回原来的余额加金额，等于增发。这里直接返回。
        if from == to {
            return;
        }
        let from_balance = balance_of(&env, &from);
        let to_balance = balance_of(&env, &to);
        // 余额不够就回滚。这不是预算拒绝，不写 Decision 事件。
        let from_next = match from_balance.checked_sub(amount) {
            Some(value) => value,
            None => soroban_sdk::panic_with_error!(&env, SpendGuardError::Overflow),
        };
        let to_next = match to_balance.checked_add(amount) {
            Some(value) => value,
            None => soroban_sdk::panic_with_error!(&env, SpendGuardError::Overflow),
        };
        let from_key = TokenKey::Balance(from);
        let to_key = TokenKey::Balance(to);
        env.storage().persistent().set(&from_key, &from_next);
        env.storage().persistent().set(&to_key, &to_next);
        bump(&env, &from_key);
        bump(&env, &to_key);
    }
}

/// 读余额。缺键视为 0。
fn balance_of(env: &Env, id: &Address) -> i128 {
    env.storage()
        .persistent()
        .get(&TokenKey::Balance(id.clone()))
        .unwrap_or(0)
}

/// 延长这条余额和代币实例的 TTL。
fn bump(env: &Env, key: &TokenKey) {
    env.storage()
        .persistent()
        .extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND);
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
}

#[cfg(test)]
mod test;
