//! 账户授权、转账和拒绝不转账的测试。
#![cfg(test)]
extern crate std;

use ed25519_dalek::{Signer, SigningKey};
use soroban_sdk::auth::{Context, ContractContext};
use soroban_sdk::testutils::{Address as _, AuthorizedFunction, Events as _, Ledger as _};
use soroban_sdk::{xdr::ToXdr, Address, BytesN, Env, IntoVal, String, Symbol, Vec};
use spendguard_common::{
    AuditBody, SignerSig, SpendGuardError, DECISION_ALLOW, DECISION_DENY, DECISION_RECOVER,
    REASON_DAILY_BUDGET_EXCEEDED, REASON_MERCHANT_NOT_ALLOWLISTED,
};
use spendguard_policy::SpendGuardPolicy;
use spendguard_token::{Token, TokenClient as DemoTokenClient};

use crate::{SpendGuardAccount, SpendGuardAccountClient};

const LIMIT: i128 = 10_000_000;
const MINT: i128 = 50_000_000;

struct Fixture {
    env: Env,
    owner_sk: SigningKey,
    agent_sk: SigningKey,
    owner: BytesN<32>,
    agent: BytesN<32>,
    token: Address,
    policy: Address,
    account: Address,
    merchant_a: Address,
    merchant_b: Address,
}

fn keypair(seed: u8) -> (SigningKey, [u8; 32]) {
    let sk = SigningKey::from_bytes(&[seed; 32]);
    let pk = sk.verifying_key().to_bytes();
    (sk, pk)
}

fn setup() -> Fixture {
    let env = Env::default();
    env.mock_all_auths();
    // 离开 Unix 纪元，避免日序号 0 和“尚未开账”撞在一起。
    env.ledger().set_timestamp(1_700_000_000);
    let (owner_sk, owner_bytes) = keypair(1);
    let (agent_sk, agent_bytes) = keypair(2);
    let owner = BytesN::from_array(&env, &owner_bytes);
    let agent = BytesN::from_array(&env, &agent_bytes);
    let admin = Address::generate(&env);
    let token = env.register(
        Token,
        (
            admin,
            7_u32,
            String::from_str(&env, "SpendGuard Demo"),
            String::from_str(&env, "SGD"),
        ),
    );
    let policy = env.register(SpendGuardPolicy, ());
    let account = env.register(
        SpendGuardAccount,
        (owner.clone(), agent.clone(), token.clone(), policy.clone(), LIMIT),
    );
    let merchant_a = Address::generate(&env);
    let merchant_b = Address::generate(&env);
    DemoTokenClient::new(&env, &token).mint(&account, &MINT);
    Fixture {
        env,
        owner_sk,
        agent_sk,
        owner,
        agent,
        token,
        policy,
        account,
        merchant_a,
        merchant_b,
    }
}

fn account_client(fix: &Fixture) -> SpendGuardAccountClient<'_> {
    SpendGuardAccountClient::new(&fix.env, &fix.account)
}

fn sign(env: &Env, sk: &SigningKey, payload: &BytesN<32>) -> SignerSig {
    let signature = sk.sign(&payload.to_array());
    SignerSig {
        public_key: BytesN::from_array(env, &sk.verifying_key().to_bytes()),
        signature: BytesN::from_array(env, &signature.to_bytes()),
    }
}

fn call_context(env: &Env, contract: &Address, fn_name: &str) -> Context {
    Context::Contract(ContractContext {
        contract: contract.clone(),
        fn_name: Symbol::new(env, fn_name),
        args: Vec::new(env),
    })
}

fn check_auth(
    fix: &Fixture,
    signer: &SigningKey,
    contexts: Vec<Context>,
) -> Result<(), Result<SpendGuardError, soroban_sdk::InvokeError>> {
    let payload = BytesN::from_array(&fix.env, &[9_u8; 32]);
    let signatures = Vec::from_array(&fix.env, [sign(&fix.env, signer, &payload)]);
    // 第三个参数是主机要交给 `__check_auth` 的签名值，不是引用。
    fix.env
        .try_invoke_contract_check_auth::<SpendGuardError>(
            &fix.account,
            &payload,
            signatures.into_val(&fix.env),
            &contexts,
        )
}

fn decisions(env: &Env) -> std::vec::Vec<AuditBody> {
    use soroban_sdk::xdr::{ContractEventBody, FromXdr, Limits, WriteXdr};
    use soroban_sdk::Bytes;
    let mut out = std::vec::Vec::new();
    for event in env.events().all().events() {
        let ContractEventBody::V0(body) = &event.body;
        let raw = WriteXdr::to_xdr(&body.data, Limits::none()).unwrap();
        let bytes = Bytes::from_slice(env, &raw);
        if let Ok(parsed) = AuditBody::from_xdr(env, &bytes) {
            out.push(parsed);
        }
    }
    out
}

#[test]
fn agent_can_authorize_attempt_but_not_recover() {
    let fix = setup();
    let account = account_client(&fix);
    assert_eq!(account.owner(), fix.owner);
    assert_eq!(account.agent(), fix.agent);
    let attempt = Vec::from_array(&fix.env, [call_context(&fix.env, &fix.account, "attempt")]);
    check_auth(&fix, &fix.agent_sk, attempt).unwrap();
    account_client(&fix).allow_merchant(&fix.merchant_a);

    let recover = Vec::from_array(&fix.env, [call_context(&fix.env, &fix.account, "recover")]);
    assert_eq!(
        check_auth(&fix, &fix.agent_sk, recover).unwrap_err().unwrap(),
        SpendGuardError::WrongSigner
    );

    let budget = Vec::from_array(
        &fix.env,
        [call_context(&fix.env, &fix.account, "set_daily_budget")],
    );
    assert_eq!(
        check_auth(&fix, &fix.agent_sk, budget).unwrap_err().unwrap(),
        SpendGuardError::WrongSigner
    );
    let allow = Vec::from_array(
        &fix.env,
        [call_context(&fix.env, &fix.account, "allow_merchant")],
    );
    assert_eq!(
        check_auth(&fix, &fix.agent_sk, allow).unwrap_err().unwrap(),
        SpendGuardError::WrongSigner
    );
    let revoke = Vec::from_array(
        &fix.env,
        [call_context(&fix.env, &fix.account, "revoke_merchant")],
    );
    assert_eq!(
        check_auth(&fix, &fix.agent_sk, revoke).unwrap_err().unwrap(),
        SpendGuardError::WrongSigner
    );
    let rotate = Vec::from_array(
        &fix.env,
        [call_context(&fix.env, &fix.account, "set_agent")],
    );
    assert_eq!(
        check_auth(&fix, &fix.agent_sk, rotate).unwrap_err().unwrap(),
        SpendGuardError::WrongSigner
    );
    assert_eq!(account_client(&fix).agent(), fix.agent);

    // 授权被拒绝时，预算、白名单和审计序号都停在原处。
    let policy = spendguard_policy::SpendGuardPolicyClient::new(&fix.env, &fix.policy);
    assert_eq!(policy.get_config(&fix.account).daily_limit, LIMIT);
    assert!(policy.is_merchant_allowed(&fix.account, &fix.merchant_a));
    assert!(!policy.is_merchant_allowed(&fix.account, &fix.merchant_b));
    assert_eq!(policy.audit_head(&fix.account).seq, 0);
}

#[test]
fn owner_can_authorize_recover_and_attempt() {
    let fix = setup();
    let recover = Vec::from_array(&fix.env, [call_context(&fix.env, &fix.account, "recover")]);
    check_auth(&fix, &fix.owner_sk, recover).unwrap();
    let attempt = Vec::from_array(&fix.env, [call_context(&fix.env, &fix.account, "attempt")]);
    check_auth(&fix, &fix.owner_sk, attempt).unwrap();
    let budget = Vec::from_array(
        &fix.env,
        [call_context(&fix.env, &fix.account, "set_daily_budget")],
    );
    check_auth(&fix, &fix.owner_sk, budget).unwrap();
    let allow = Vec::from_array(
        &fix.env,
        [call_context(&fix.env, &fix.account, "allow_merchant")],
    );
    check_auth(&fix, &fix.owner_sk, allow).unwrap();
    let revoke = Vec::from_array(
        &fix.env,
        [call_context(&fix.env, &fix.account, "revoke_merchant")],
    );
    check_auth(&fix, &fix.owner_sk, revoke).unwrap();
    let rotate = Vec::from_array(
        &fix.env,
        [call_context(&fix.env, &fix.account, "set_agent")],
    );
    check_auth(&fix, &fix.owner_sk, rotate).unwrap();
}

#[test]
fn owner_can_rotate_the_agent_key() {
    let fix = setup();
    let before = account_client(&fix).agent();
    let (_sk, bytes) = keypair(9);
    let next = BytesN::from_array(&fix.env, &bytes);
    account_client(&fix).set_agent(&next);
    assert_eq!(account_client(&fix).agent(), next);
    assert_ne!(account_client(&fix).agent(), before);
    assert_eq!(account_client(&fix).owner(), fix.owner);
}

#[test]
fn owner_changes_budget_and_allowlist() {
    let fix = setup();
    let account = account_client(&fix);
    let policy = spendguard_policy::SpendGuardPolicyClient::new(&fix.env, &fix.policy);
    account.set_daily_budget(&9_000_000);
    assert_eq!(policy.get_config(&fix.account).daily_limit, 9_000_000);
    assert_eq!(policy.get_config(&fix.account).spent, 0);
    account.allow_merchant(&fix.merchant_b);
    assert!(policy.is_merchant_allowed(&fix.account, &fix.merchant_b));
    account.revoke_merchant(&fix.merchant_b);
    assert!(!policy.is_merchant_allowed(&fix.account, &fix.merchant_b));
    assert_eq!(policy.audit_head(&fix.account).seq, 0);
}

#[test]
fn unknown_key_and_empty_signers_are_rejected() {
    let fix = setup();
    let (other, _) = keypair(9);
    let attempt = Vec::from_array(&fix.env, [call_context(&fix.env, &fix.account, "attempt")]);
    assert_eq!(
        check_auth(&fix, &other, attempt).unwrap_err().unwrap(),
        SpendGuardError::BadSignature
    );

    let payload = BytesN::from_array(&fix.env, &[9_u8; 32]);
    let empty: Vec<SignerSig> = Vec::new(&fix.env);
    let contexts = Vec::from_array(&fix.env, [call_context(&fix.env, &fix.account, "attempt")]);
    assert_eq!(
        fix.env
            .try_invoke_contract_check_auth::<SpendGuardError>(
                &fix.account,
                &payload,
                empty.into_val(&fix.env),
                &contexts,
            )
            .unwrap_err()
            .unwrap(),
        SpendGuardError::EmptySigners
    );
}

#[test]
fn agent_cannot_authorize_a_direct_token_transfer() {
    let fix = setup();
    let transfer = Vec::from_array(&fix.env, [call_context(&fix.env, &fix.token, "transfer")]);
    assert_eq!(
        check_auth(&fix, &fix.agent_sk, transfer)
            .unwrap_err()
            .unwrap(),
        SpendGuardError::WrongSigner
    );
    // 所有者也不能把本账户的授权用在别的合约上。转账必须走 attempt 或 recover。
    let transfer = Vec::from_array(&fix.env, [call_context(&fix.env, &fix.token, "transfer")]);
    assert_eq!(
        check_auth(&fix, &fix.owner_sk, transfer)
            .unwrap_err()
            .unwrap(),
        SpendGuardError::WrongSigner
    );
}

#[test]
fn attempt_auth_tree_contains_only_attempt() {
    let fix = setup();
    account_client(&fix).allow_merchant(&fix.merchant_a);
    let decision = account_client(&fix).attempt(&fix.merchant_a, &4_000_000);
    assert_eq!(decision, DECISION_ALLOW);
    // auths() 只返回刚刚这次调用记录下来的授权。
    let auths = fix.env.auths();
    assert!(!auths.is_empty(), "attempt 没有记录授权");
    let (address, invocation) = auths.last().unwrap();
    assert_eq!(address, &fix.account);
    match &invocation.function {
        AuthorizedFunction::Contract((contract, fn_name, _args)) => {
            assert_eq!(contract, &fix.account);
            assert_eq!(fn_name, &Symbol::new(&fix.env, "attempt"));
        }
        other => panic!("意外的授权函数: {other:?}"),
    }
    assert!(
        invocation.sub_invocations.is_empty(),
        "attempt 的授权树里出现了子调用，需要收紧设计: {:?}",
        invocation.sub_invocations
    );
}

#[test]
fn s1_s2_s3_balances_and_reasons() {
    let fix = setup();
    let account = account_client(&fix);
    let token = DemoTokenClient::new(&fix.env, &fix.token);
    account.allow_merchant(&fix.merchant_a);

    let mut bodies = std::vec::Vec::new();
    assert_eq!(account.attempt(&fix.merchant_a, &4_000_000), DECISION_ALLOW);
    bodies.extend(decisions(&fix.env));
    assert_eq!(token.balance(&fix.account), MINT - 4_000_000);
    assert_eq!(token.balance(&fix.merchant_a), 4_000_000);

    assert_eq!(account.attempt(&fix.merchant_a, &7_000_000), DECISION_DENY);
    bodies.extend(decisions(&fix.env));
    assert_eq!(token.balance(&fix.account), MINT - 4_000_000);
    assert_eq!(token.balance(&fix.merchant_a), 4_000_000);

    assert_eq!(account.attempt(&fix.merchant_b, &1_000_000), DECISION_DENY);
    bodies.extend(decisions(&fix.env));
    assert_eq!(token.balance(&fix.account), MINT - 4_000_000);
    assert_eq!(token.balance(&fix.merchant_b), 0);

    assert_eq!(bodies.len(), 3);
    assert_eq!(bodies[0].decision, DECISION_ALLOW);
    assert_eq!(bodies[0].spent_after, 4_000_000);
    assert_eq!(bodies[1].decision, DECISION_DENY);
    assert_eq!(bodies[1].reason, REASON_DAILY_BUDGET_EXCEEDED);
    assert_eq!(bodies[1].spent_after, 4_000_000);
    assert_eq!(bodies[2].reason, REASON_MERCHANT_NOT_ALLOWLISTED);
    assert_eq!(bodies[2].spent_after, 4_000_000);
    assert_eq!(bodies[0].reason, 0);
    assert_eq!(bodies[0].seq, 1);
    assert_eq!(
        bodies[0].prev_hash,
        BytesN::from_array(&fix.env, &[0_u8; 32])
    );
    assert_eq!(bodies[1].prev_hash, recompute(&fix.env, &bodies[0]));
    assert_eq!(bodies[2].prev_hash, recompute(&fix.env, &bodies[1]));
    let policy = spendguard_policy::SpendGuardPolicyClient::new(&fix.env, &fix.policy);
    let head = policy.audit_head(&fix.account);
    assert_eq!(head.seq, 3);
    assert_eq!(head.head, recompute(&fix.env, &bodies[2]));
    assert_eq!(policy.get_config(&fix.account).spent, 4_000_000);
}

fn recompute(env: &Env, body: &AuditBody) -> BytesN<32> {
    env.crypto().sha256(&body.clone().to_xdr(env)).into()
}

#[test]
fn owner_recover_moves_tokens_without_spending_budget() {
    let fix = setup();
    let account = account_client(&fix);
    let token = DemoTokenClient::new(&fix.env, &fix.token);
    account.allow_merchant(&fix.merchant_a);
    account.attempt(&fix.merchant_a, &4_000_000);
    // 收回到不在白名单的地址，金额也不看剩余预算。
    account.recover(&fix.merchant_b, &1_000_000);
    // 余额读取会变成“上一次调用”，所以先把事件摘下来。
    let bodies = decisions(&fix.env);
    assert!(
        !bodies.is_empty(),
        "收回没有解析出 Decision 事件: {:?}",
        fix.env.events().all()
    );
    assert_eq!(bodies.last().unwrap().decision, DECISION_RECOVER);
    assert_eq!(bodies.last().unwrap().spent_after, 4_000_000);
    assert_eq!(bodies.last().unwrap().reason, 0);
    assert_eq!(token.balance(&fix.account), MINT - 4_000_000 - 1_000_000);
    assert_eq!(token.balance(&fix.merchant_b), 1_000_000);
    let policy = spendguard_policy::SpendGuardPolicyClient::new(&fix.env, &fix.policy);
    assert_eq!(policy.get_config(&fix.account).spent, 4_000_000);
}

#[test]
fn reentered_attempt_rolls_back() {
    let env = Env::default();
    env.mock_all_auths();
    let (_owner_sk, owner_bytes) = keypair(3);
    let (_agent_sk, agent_bytes) = keypair(4);
    let owner = BytesN::from_array(&env, &owner_bytes);
    let agent = BytesN::from_array(&env, &agent_bytes);
    let policy = env.register(SpendGuardPolicy, ());
    let evil = env.register(EvilToken, ());
    let account = env.register(
        SpendGuardAccount,
        (
            owner,
            agent,
            evil.clone(),
            policy.clone(),
            LIMIT,
        ),
    );
    let merchant = Address::generate(&env);
    SpendGuardAccountClient::new(&env, &account).allow_merchant(&merchant);
    let result = SpendGuardAccountClient::new(&env, &account).try_attempt(&merchant, &1_000_000);
    // 协议 30 的合约默认禁止被别的合约重入。主机在进入内层 attempt 之前就拒绝，
    // 所以这里看不到我们自己的 Reentered(11)。整笔必须回滚。
    assert!(result.is_err(), "重入的转账不应该成功: {result:?}");
    let policy_client = spendguard_policy::SpendGuardPolicyClient::new(&env, &policy);
    let head = policy_client.audit_head(&account);
    let config = policy_client.get_config(&account);
    assert_eq!(head.seq, 0);
    assert_eq!(head.head, BytesN::from_array(&env, &[0_u8; 32]));
    assert_eq!(config.spent, 0);
    assert_eq!(config.daily_limit, LIMIT);
    let _ = evil;
}

/// 转账时回调 attempt。主机会先拦住这次重入。
#[soroban_sdk::contract]
struct EvilToken;

#[soroban_sdk::contractimpl]
impl EvilToken {
    /// 和正常代币一样先要求授权，然后回调账户。
    pub fn transfer(env: Env, from: Address, to: Address, amount: i128) {
        from.require_auth();
        SpendGuardAccountClient::new(&env, &from).attempt(&to, &amount);
    }
}
