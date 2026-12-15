//! 薄的 SpendGuard 智能账户。
//!
//! 所有者是 Ed25519 密钥，什么管理函数都能签。
//! 代理也是 Ed25519 密钥，只能授权本合约的 `attempt`。
//! 账户自己去调用代币 `transfer`，主机不会因此再次进入 `__check_auth`。
#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contractclient, contractimpl, contracttype, panic_with_error, Address, BytesN, Env,
    Symbol, Vec,
};
use spendguard_common::{
    ContextRule, SignerSig, SpendGuardError, SpendGuardParams, DECISION_ALLOW,
};

// 大约 30 天 / 60 天的账本寿命。只延长实例存储，不当成预算窗口。
const TTL_THRESHOLD: u32 = 518_400;
const TTL_EXTEND: u32 = 1_036_800;

/// 账户实例里只放身份、代币、策略和重入锁。上限存在策略合约里。
#[contracttype]
#[derive(Clone)]
enum AccountKey {
    Owner,
    Agent,
    Token,
    Policy,
    Locked,
}

#[contract]
pub struct SpendGuardAccount;

/// 策略合约上评委路径会用到的函数。
/// 这个 trait 只给 contractclient 宏生成客户端，业务代码不直接实现它。
#[allow(dead_code)]
#[contractclient(name = "PolicyClient")]
trait PolicyCalls {
    fn install(
        env: Env,
        install_params: SpendGuardParams,
        context_rule: ContextRule,
        smart_account: Address,
    );
    fn evaluate_and_record(
        env: Env,
        smart_account: Address,
        merchant: Address,
        amount: i128,
    ) -> u32;
    fn record_recovery(env: Env, smart_account: Address, to: Address, amount: i128) -> u32;
    fn set_daily_budget(env: Env, smart_account: Address, daily_limit: i128);
    fn allow_merchant(env: Env, smart_account: Address, merchant: Address);
    fn revoke_merchant(env: Env, smart_account: Address, merchant: Address);
}

/// 演示代币只需要转账。
/// 这个 trait 只给 contractclient 宏生成客户端。
#[allow(dead_code)]
#[contractclient(name = "TokenClient")]
trait TokenCalls {
    fn transfer(env: Env, from: Address, to: Address, amount: i128);
}

#[contractimpl]
impl SpendGuardAccount {
    /// 创建账户。owner 与 agent 是 32 字节 Ed25519 公钥。
    /// 构造时把每日上限交给策略合约，账户不再存一份。
    pub fn __constructor(
        env: Env,
        owner: BytesN<32>,
        agent: BytesN<32>,
        token: Address,
        policy: Address,
        daily_limit: i128,
    ) {
        if daily_limit < 0 {
            panic_with_error!(&env, SpendGuardError::NegativeLimit);
        }
        env.storage().instance().set(&AccountKey::Owner, &owner);
        env.storage().instance().set(&AccountKey::Agent, &agent);
        env.storage().instance().set(&AccountKey::Token, &token);
        env.storage().instance().set(&AccountKey::Policy, &policy);
        env.storage().instance().set(&AccountKey::Locked, &false);

        let account = env.current_contract_address();
        // 规则号恒为 0。install 里的 require_auth 由“账户正在调用策略”隐式满足。
        PolicyClient::new(&env, &policy).install(
            &SpendGuardParams { daily_limit },
            &ContextRule { id: 0 },
            &account,
        );
        bump_instance(&env);
    }

    /// 代理或所有者发起的一次支付尝试。
    /// 拒绝时不调用 transfer，但本函数仍成功返回。
    pub fn attempt(env: Env, merchant: Address, amount: i128) -> u32 {
        let account = env.current_contract_address();
        // 先看重入锁。内层 require_auth 会被主机当成非法上下文，到不了锁。
        enter(&env);
        // 外部交易必须为这次调用带上所有者或代理的签名。
        account.require_auth();
        let policy: Address = env.storage().instance().get(&AccountKey::Policy).unwrap();
        let decision = PolicyClient::new(&env, &policy).evaluate_and_record(
            &account,
            &merchant,
            &amount,
        );
        if decision == DECISION_ALLOW {
            let token: Address = env.storage().instance().get(&AccountKey::Token).unwrap();
            // 这里的 from 是账户自己。代币里的 require_auth 不应再次进入本函数。
            TokenClient::new(&env, &token).transfer(&account, &merchant, &amount);
        }
        leave(&env);
        bump_instance(&env);
        decision
    }

    /// 仅所有者。把代币转到 `to`，并记一条 Recover。不受预算和白名单约束。
    pub fn recover(env: Env, to: Address, amount: i128) {
        let account = env.current_contract_address();
        enter(&env);
        account.require_auth();
        if amount <= 0 {
            panic_with_error!(&env, SpendGuardError::InvalidAmount);
        }
        let policy: Address = env.storage().instance().get(&AccountKey::Policy).unwrap();
        // 先记账再转账。任何一步 panic，整笔一起回滚。
        PolicyClient::new(&env, &policy).record_recovery(&account, &to, &amount);
        let token: Address = env.storage().instance().get(&AccountKey::Token).unwrap();
        TokenClient::new(&env, &token).transfer(&account, &to, &amount);
        leave(&env);
        bump_instance(&env);
    }

    /// 仅所有者。转调策略合约上的同名函数。
    pub fn set_daily_budget(env: Env, daily_limit: i128) {
        let account = env.current_contract_address();
        account.require_auth();
        let policy: Address = env.storage().instance().get(&AccountKey::Policy).unwrap();
        PolicyClient::new(&env, &policy).set_daily_budget(&account, &daily_limit);
        bump_instance(&env);
    }

    /// 仅所有者。把商户加入白名单。
    pub fn allow_merchant(env: Env, merchant: Address) {
        let account = env.current_contract_address();
        account.require_auth();
        let policy: Address = env.storage().instance().get(&AccountKey::Policy).unwrap();
        PolicyClient::new(&env, &policy).allow_merchant(&account, &merchant);
        bump_instance(&env);
    }

    /// 仅所有者。把商户移出白名单。
    pub fn revoke_merchant(env: Env, merchant: Address) {
        let account = env.current_contract_address();
        account.require_auth();
        let policy: Address = env.storage().instance().get(&AccountKey::Policy).unwrap();
        PolicyClient::new(&env, &policy).revoke_merchant(&account, &merchant);
        bump_instance(&env);
    }

    /// 仅所有者。换成一把新的代理公钥。旧代理立刻不能再签 `attempt`。
    pub fn set_agent(env: Env, agent: BytesN<32>) {
        let account = env.current_contract_address();
        account.require_auth();
        env.storage().instance().set(&AccountKey::Agent, &agent);
        bump_instance(&env);
    }

    /// 所有者公钥。
    pub fn owner(env: Env) -> BytesN<32> {
        env.storage().instance().get(&AccountKey::Owner).unwrap()
    }

    /// 代理公钥。
    pub fn agent(env: Env) -> BytesN<32> {
        env.storage().instance().get(&AccountKey::Agent).unwrap()
    }
}

/// 置重入锁。已置位则整笔回滚。
fn enter(env: &Env) {
    let locked: bool = env
        .storage()
        .instance()
        .get(&AccountKey::Locked)
        .unwrap_or(false);
    if locked {
        panic_with_error!(env, SpendGuardError::Reentered);
    }
    env.storage().instance().set(&AccountKey::Locked, &true);
}

/// 清除重入锁。panic 会回滚，锁不会留到下一笔交易。
fn leave(env: &Env) {
    env.storage().instance().set(&AccountKey::Locked, &false);
}

/// 延长账户实例存储。构造、支付、收回和管理函数成功结束时都调用。
fn bump_instance(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND);
}

#[contractimpl(contracttrait)]
impl CustomAccountInterface for SpendGuardAccount {
    type Signature = Vec<SignerSig>;
    type Error = SpendGuardError;

    /// 区分所有者和代理。
    ///
    /// 目标必须是本账户。函数名是 `attempt` 时，两把密钥都可以。
    /// 其他函数只接受所有者。验签用主机的 ed25519，不自己拼协议预映像。
    fn __check_auth(
        env: Env,
        signature_payload: soroban_sdk::crypto::Hash<32>,
        signatures: Vec<SignerSig>,
        auth_contexts: Vec<Context>,
    ) -> Result<(), SpendGuardError> {
        if signatures.is_empty() {
            return Err(SpendGuardError::EmptySigners);
        }
        let owner: BytesN<32> = env.storage().instance().get(&AccountKey::Owner).unwrap();
        let agent: BytesN<32> = env.storage().instance().get(&AccountKey::Agent).unwrap();
        let mut owner_ok = false;
        let mut agent_ok = false;
        let message: soroban_sdk::Bytes = signature_payload.into();
        for signature in signatures.iter() {
            if signature.public_key == owner {
                // 主机在验签失败时会 panic。未知公钥在调用它之前就返回 BadSignature。
                env.crypto()
                    .ed25519_verify(&signature.public_key, &message, &signature.signature);
                owner_ok = true;
            } else if signature.public_key == agent {
                env.crypto()
                    .ed25519_verify(&signature.public_key, &message, &signature.signature);
                agent_ok = true;
            } else {
                return Err(SpendGuardError::BadSignature);
            }
        }

        if auth_contexts.is_empty() {
            return Err(SpendGuardError::WrongSigner);
        }
        let me = env.current_contract_address();
        let attempt = Symbol::new(&env, "attempt");
        for context in auth_contexts.iter() {
            let Context::Contract(call) = context else {
                // 不授权部署合约。
                return Err(SpendGuardError::WrongSigner);
            };
            if call.contract != me {
                // 代理不能直接给代币或策略签授权。那些调用由本合约自己发起。
                return Err(SpendGuardError::WrongSigner);
            }
            if call.fn_name == attempt {
                if !(owner_ok || agent_ok) {
                    return Err(SpendGuardError::WrongSigner);
                }
            } else if !owner_ok {
                return Err(SpendGuardError::WrongSigner);
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod test;
