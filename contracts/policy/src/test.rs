//! 策略合约的允许、拒绝、日切和哈希链测试。
#![cfg(test)]
extern crate std;

use soroban_sdk::auth::Context;
use soroban_sdk::testutils::{Address as _, Events as _, Ledger as _};
use soroban_sdk::{xdr::ToXdr, Address, BytesN, Env, Symbol, Vec};
use spendguard_common::{
    AuditBody, ContextRule, SpendGuardError, SpendGuardParams, DECISION_ALLOW, DECISION_DENY,
    DECISION_RECOVER, REASON_DAILY_BUDGET_EXCEEDED, REASON_MERCHANT_NOT_ALLOWLISTED, REASON_NONE,
};

use crate::{SpendGuardPolicy, SpendGuardPolicyClient};

const LIMIT: i128 = 10_000_000;

struct Fixture {
    env: Env,
    policy: Address,
    account: Address,
    merchant_a: Address,
    merchant_b: Address,
}

fn setup() -> Fixture {
    let env = Env::default();
    env.mock_all_auths();
    // 固定在同一个 UTC 日，避免默认时间戳刚好卡在午夜。
    env.ledger().set_timestamp(1_700_000_000);
    let account = Address::generate(&env);
    let policy = env.register(SpendGuardPolicy, ());
    let client = SpendGuardPolicyClient::new(&env, &policy);
    client.install(
        &SpendGuardParams {
            daily_limit: LIMIT,
        },
        &ContextRule { id: 0 },
        &account,
    );
    let merchant_a = Address::generate(&env);
    let merchant_b = Address::generate(&env);
    Fixture {
        env,
        policy,
        account,
        merchant_a,
        merchant_b,
    }
}

fn client(fix: &Fixture) -> SpendGuardPolicyClient<'_> {
    SpendGuardPolicyClient::new(&fix.env, &fix.policy)
}

fn decisions(env: &Env) -> std::vec::Vec<AuditBody> {
    use soroban_sdk::xdr::{ContractEventBody, FromXdr, Limits, WriteXdr};
    use soroban_sdk::Bytes;
    let mut out = std::vec::Vec::new();
    // events().all() 只包含刚刚这次成功调用发出的事件。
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

fn zero_hash(env: &Env) -> BytesN<32> {
    BytesN::from_array(env, &[0_u8; 32])
}

#[test]
fn unknown_merchant_is_not_allowlisted() {
    let fix = setup();
    let client = client(&fix);
    assert!(!client.is_merchant_allowed(&fix.account, &fix.merchant_a));
    client.allow_merchant(&fix.account, &fix.merchant_a);
    assert!(client.is_merchant_allowed(&fix.account, &fix.merchant_a));
    client.revoke_merchant(&fix.account, &fix.merchant_a);
    assert!(!client.is_merchant_allowed(&fix.account, &fix.merchant_a));
    // 撤销一个本来就不在名单里的地址，不 panic。
    client.revoke_merchant(&fix.account, &fix.merchant_b);
}

#[test]
fn non_allowlisted_does_not_spend_but_advances_audit() {
    let fix = setup();
    let client = client(&fix);
    let decision = client.evaluate_and_record(&fix.account, &fix.merchant_b, &1_000_000);
    // 下一次合约调用会换成新的事件列表，所以立刻摘下来。
    let bodies = decisions(&fix.env);
    assert_eq!(decision, DECISION_DENY);
    let config = client.get_config(&fix.account);
    assert_eq!(config.spent, 0);
    assert_eq!(config.audit_seq, 1);
    let body = &bodies[0];
    assert_eq!(body.decision, DECISION_DENY);
    assert_eq!(body.reason, REASON_MERCHANT_NOT_ALLOWLISTED);
    assert_eq!(body.spent_after, 0);
    assert_eq!(body.prev_hash, zero_hash(&fix.env));
    assert_eq!(body.seq, 1);
}

#[test]
fn allow_then_budget_then_unknown_merchant_match_s1_s2_s3() {
    let fix = setup();
    let client = client(&fix);
    client.allow_merchant(&fix.account, &fix.merchant_a);

    let mut bodies = std::vec::Vec::new();
    let allow = client.evaluate_and_record(&fix.account, &fix.merchant_a, &4_000_000);
    bodies.extend(decisions(&fix.env));
    assert_eq!(allow, DECISION_ALLOW);
    assert_eq!(client.get_config(&fix.account).spent, 4_000_000);
    assert_eq!(client.remaining_budget(&fix.account), 6_000_000);

    let over = client.evaluate_and_record(&fix.account, &fix.merchant_a, &7_000_000);
    bodies.extend(decisions(&fix.env));
    assert_eq!(over, DECISION_DENY);
    assert_eq!(client.get_config(&fix.account).spent, 4_000_000);

    let unknown = client.evaluate_and_record(&fix.account, &fix.merchant_b, &1_000_000);
    bodies.extend(decisions(&fix.env));
    assert_eq!(unknown, DECISION_DENY);
    assert_eq!(client.get_config(&fix.account).spent, 4_000_000);
    assert_eq!(client.audit_head(&fix.account).seq, 3);

    assert_eq!(bodies.len(), 3);
    assert_eq!(bodies[0].reason, REASON_NONE);
    assert_eq!(bodies[0].spent_after, 4_000_000);
    assert_eq!(bodies[0].prev_hash, zero_hash(&fix.env));
    assert_eq!(bodies[1].reason, REASON_DAILY_BUDGET_EXCEEDED);
    assert_eq!(bodies[1].prev_hash, recompute(&fix.env, &bodies[0]));
    assert_eq!(bodies[2].reason, REASON_MERCHANT_NOT_ALLOWLISTED);
    assert_eq!(bodies[2].spent_after, 4_000_000);
    assert_eq!(
        client.audit_head(&fix.account).head,
        recompute(&fix.env, &bodies[2])
    );
    // 三条链是接上的。
    assert_eq!(bodies[1].prev_hash, recompute(&fix.env, &bodies[0]));
    assert_eq!(bodies[2].prev_hash, recompute(&fix.env, &bodies[1]));
}

fn recompute(env: &Env, body: &AuditBody) -> BytesN<32> {
    let preimage = body.clone().to_xdr(env);
    env.crypto().sha256(&preimage).into()
}

#[test]
fn known_preimage_hash_is_stable() {
    let fix = setup();
    let client = client(&fix);
    client.allow_merchant(&fix.account, &fix.merchant_a);
    client.evaluate_and_record(&fix.account, &fix.merchant_a, &4_000_000);
    let body = decisions(&fix.env).remove(0);
    let head = recompute(&fix.env, &body);
    assert_eq!(client.audit_head(&fix.account).head, head);
    // 字段顺序或 XDR 编码一变，这个十六进制就会对不上。
    let bytes = head.to_array();
    let mut hex = std::string::String::new();
    for byte in bytes {
        hex.push_str(&std::format!("{byte:02x}"));
    }
    assert_eq!(
        hex,
        "9fee859a3cade19e25ab8b838f296a270bd9d7ee91947366d292dac13f3ffb89"
    );
}

#[test]
fn exact_remaining_allows_and_one_more_denies() {
    let fix = setup();
    let client = client(&fix);
    client.allow_merchant(&fix.account, &fix.merchant_a);
    assert_eq!(
        client.evaluate_and_record(&fix.account, &fix.merchant_a, &LIMIT),
        DECISION_ALLOW
    );
    assert_eq!(client.remaining_budget(&fix.account), 0);
    assert_eq!(
        client.evaluate_and_record(&fix.account, &fix.merchant_a, &1),
        DECISION_DENY
    );
    let denied = decisions(&fix.env);
    assert_eq!(client.get_config(&fix.account).spent, LIMIT);
    assert_eq!(denied[0].reason, REASON_DAILY_BUDGET_EXCEEDED);
}

#[test]
fn lowering_limit_below_spent_denies_without_resetting_spent() {
    let fix = setup();
    let client = client(&fix);
    client.allow_merchant(&fix.account, &fix.merchant_a);
    client.evaluate_and_record(&fix.account, &fix.merchant_a, &4_000_000);
    client.set_daily_budget(&fix.account, &1_000_000);
    assert_eq!(
        client.evaluate_and_record(&fix.account, &fix.merchant_a, &1),
        DECISION_DENY
    );
    assert_eq!(client.get_config(&fix.account).spent, 4_000_000);
}

#[test]
fn negative_limit_panics() {
    let fix = setup();
    let client = client(&fix);
    let err = client
        .try_set_daily_budget(&fix.account, &-1)
        .unwrap_err();
    assert_eq!(err.unwrap(), SpendGuardError::NegativeLimit.into());
    let fresh = Env::default();
    fresh.mock_all_auths();
    let account = Address::generate(&fresh);
    let policy = fresh.register(SpendGuardPolicy, ());
    let fresh_client = SpendGuardPolicyClient::new(&fresh, &policy);
    let err = fresh_client
        .try_install(
            &SpendGuardParams { daily_limit: -5 },
            &ContextRule { id: 0 },
            &account,
        )
        .unwrap_err();
    assert_eq!(err.unwrap(), SpendGuardError::NegativeLimit.into());
}

#[test]
fn zero_and_negative_amount_do_not_write_audit() {
    let fix = setup();
    let client = client(&fix);
    client.allow_merchant(&fix.account, &fix.merchant_a);
    assert_eq!(
        client
            .try_evaluate_and_record(&fix.account, &fix.merchant_a, &0)
            .unwrap_err()
            .unwrap(),
        SpendGuardError::InvalidAmount.into()
    );
    assert_eq!(
        client
            .try_evaluate_and_record(&fix.account, &fix.merchant_a, &-1)
            .unwrap_err()
            .unwrap(),
        SpendGuardError::InvalidAmount.into()
    );
    assert_eq!(client.audit_head(&fix.account).seq, 0);
    assert!(decisions(&fix.env).is_empty());
}

#[test]
fn overflow_is_rejected_before_adding() {
    let fix = setup();
    let client = client(&fix);
    client.allow_merchant(&fix.account, &fix.merchant_a);
    client.set_daily_budget(&fix.account, &i128::MAX);
    assert_eq!(
        client.evaluate_and_record(&fix.account, &fix.merchant_a, &i128::MAX),
        DECISION_ALLOW
    );
    let err = client
        .try_evaluate_and_record(&fix.account, &fix.merchant_a, &1)
        .unwrap_err();
    assert_eq!(err.unwrap(), SpendGuardError::Overflow.into());
    // panic 回滚，序号停在第一笔允许。
    assert_eq!(client.audit_head(&fix.account).seq, 1);
    assert_eq!(client.get_config(&fix.account).spent, i128::MAX);
}

#[test]
fn recovery_across_utc_day_records_rolled_spent() {
    let fix = setup();
    let client = client(&fix);
    let start = 1_700_000_000_u64 / 86_400 * 86_400;
    fix.env.ledger().set_timestamp(start);
    client.allow_merchant(&fix.account, &fix.merchant_a);
    client.evaluate_and_record(&fix.account, &fix.merchant_a, &4_000_000);
    assert_eq!(client.get_config(&fix.account).spent, 4_000_000);

    let next_day = start + 86_400;
    fix.env.ledger().set_timestamp(next_day);
    client.record_recovery(&fix.account, &fix.merchant_b, &1_000_000);
    let body = decisions(&fix.env).remove(0);
    assert_eq!(body.decision, DECISION_RECOVER);
    assert_eq!(body.day_index, (next_day / 86_400) as u32);
    assert_eq!(body.spent_after, 0);
    assert_eq!(body.amount, 1_000_000);
    let config = client.get_config(&fix.account);
    assert_eq!(config.spent, 0);
    assert_eq!(config.day_index, (next_day / 86_400) as u32);
}

#[test]
fn spec_clock_samples_cross_midnight_so_tests_use_day_start() {
    // 测试计划把 1_700_000_000 和再加 86399 秒写成同一天。
    // 日序号是时间戳整除 86400，这两个数已经跨过 UTC 午夜。
    let first = 1_700_000_000_u64 / 86_400;
    let plus = (1_700_000_000_u64 + 86_399) / 86_400;
    assert_ne!(first, plus);
    let start = 1_700_000_000_u64 / 86_400 * 86_400;
    assert_eq!(start / 86_400, (start + 86_399) / 86_400);
    assert_ne!(start / 86_400, (start + 86_400) / 86_400);
}

#[test]
fn day_window_rolls_forward_only() {
    let fix = setup();
    let client = client(&fix);
    client.allow_merchant(&fix.account, &fix.merchant_a);
    // 1_700_000_000 已经是那天的第 80000 秒，再加 86399 会跨过 UTC 午夜。
    // 日序号按整秒除以 86400，所以这里改用该日的起点。
    let start = 1_700_000_000_u64 / 86_400 * 86_400;
    fix.env.ledger().set_timestamp(start);
    client.evaluate_and_record(&fix.account, &fix.merchant_a, &4_000_000);
    // 同一天的最后一秒，仍然累加。
    fix.env.ledger().set_timestamp(start + 86_399);
    client.evaluate_and_record(&fix.account, &fix.merchant_a, &4_000_000);
    assert_eq!(client.get_config(&fix.account).spent, 8_000_000);

    // 下一天的第一秒，计数器先归零再加。
    fix.env.ledger().set_timestamp(start + 86_400);
    assert_eq!(client.remaining_budget(&fix.account), LIMIT);
    // 只读剩余额度不能改存储里的 spent。
    assert_eq!(client.get_config(&fix.account).spent, 8_000_000);
    client.evaluate_and_record(&fix.account, &fix.merchant_a, &LIMIT);
    assert_eq!(client.get_config(&fix.account).spent, LIMIT);

    // 时钟拨回前一天，不重置。当天已经花满，再付 1 被拒绝。
    fix.env.ledger().set_timestamp(start);
    assert_eq!(
        client.evaluate_and_record(&fix.account, &fix.merchant_a, &1_000_000),
        DECISION_DENY
    );
    assert_eq!(client.get_config(&fix.account).spent, LIMIT);
}

#[test]
fn same_timestamp_new_ledger_does_not_reset() {
    let fix = setup();
    let client = client(&fix);
    client.allow_merchant(&fix.account, &fix.merchant_a);
    fix.env.ledger().set_timestamp(1_700_000_000);
    client.evaluate_and_record(&fix.account, &fix.merchant_a, &4_000_000);
    let sequence = fix.env.ledger().sequence();
    fix.env.ledger().set_sequence_number(sequence + 1);
    client.evaluate_and_record(&fix.account, &fix.merchant_a, &4_000_000);
    fix.env.ledger().set_sequence_number(sequence + 2);
    assert_eq!(client.get_config(&fix.account).spent, 8_000_000);
}

#[test]
fn cross_day_deny_resets_spent_before_later_allow() {
    let fix = setup();
    let client = client(&fix);
    client.allow_merchant(&fix.account, &fix.merchant_a);
    let start = 1_700_000_000_u64;
    fix.env.ledger().set_timestamp(start);
    client.evaluate_and_record(&fix.account, &fix.merchant_a, &4_000_000);
    // 下一天的第一笔是拒绝：商户不在名单里。日序号要前进，spent 变为 0。
    fix.env.ledger().set_timestamp(start + 86_400);
    assert_eq!(
        client.evaluate_and_record(&fix.account, &fix.merchant_b, &1_000_000),
        DECISION_DENY
    );
    let config = client.get_config(&fix.account);
    assert_eq!(config.spent, 0);
    assert_eq!(config.day_index, ((start + 86_400) / 86_400) as u32);
    assert_eq!(
        client.evaluate_and_record(&fix.account, &fix.merchant_a, &4_000_000),
        DECISION_ALLOW
    );
    assert_eq!(client.get_config(&fix.account).spent, 4_000_000);
}

#[test]
fn enforce_panics_without_advancing_audit() {
    let fix = setup();
    let client = client(&fix);
    let context = Context::Contract(soroban_sdk::auth::ContractContext {
        contract: fix.account.clone(),
        fn_name: Symbol::new(&fix.env, "transfer"),
        args: Vec::new(&fix.env),
    });
    let err = client
        .try_enforce(
            &context,
            &Vec::new(&fix.env),
            &ContextRule { id: 0 },
            &fix.account,
        )
        .unwrap_err();
    assert_eq!(err.unwrap(), SpendGuardError::NotOnJudgePath.into());
    assert_eq!(client.audit_head(&fix.account).seq, 0);
}

#[test]
fn direct_call_without_auth_fails() {
    let env = Env::default();
    let account = Address::generate(&env);
    let policy = env.register(SpendGuardPolicy, ());
    let client = SpendGuardPolicyClient::new(&env, &policy);
    // 不模拟授权。随机地址没有签名，调用必须失败，并且不能写出配置。
    assert!(client
        .try_install(
            &SpendGuardParams {
                daily_limit: LIMIT,
            },
            &ContextRule { id: 0 },
            &account,
        )
        .is_err());
}

#[test]
fn anchors_keep_the_latest_thirty_two_hashes() {
    let fix = setup();
    let client = client(&fix);
    client.allow_merchant(&fix.account, &fix.merchant_a);
    client.set_daily_budget(&fix.account, &100);
    let mut bodies = std::vec::Vec::new();
    for _amount_nonce in 0..33_u32 {
        assert_eq!(
            client.evaluate_and_record(&fix.account, &fix.merchant_a, &1),
            DECISION_ALLOW
        );
        bodies.extend(decisions(&fix.env));
    }
    assert_eq!(bodies.len(), 33);
    let head = client.audit_head(&fix.account);
    assert_eq!(head.seq, 33);
    assert_eq!(head.head, recompute(&fix.env, &bodies[32]));
    // 第 33 笔覆盖槽位 1（33 % 32 = 1），槽位 0 仍是第 32 笔。
    assert_eq!(client.audit_anchor(&fix.account, &1), head.head);
    assert_eq!(
        client.audit_anchor(&fix.account, &0),
        recompute(&fix.env, &bodies[31])
    );
}

#[test]
fn revoke_then_attempt_is_reason_four() {
    let fix = setup();
    let client = client(&fix);
    client.allow_merchant(&fix.account, &fix.merchant_a);
    client.revoke_merchant(&fix.account, &fix.merchant_a);
    assert_eq!(
        client.evaluate_and_record(&fix.account, &fix.merchant_a, &1),
        DECISION_DENY
    );
    let denied = decisions(&fix.env);
    assert_eq!(client.get_config(&fix.account).spent, 0);
    assert_eq!(denied[0].reason, REASON_MERCHANT_NOT_ALLOWLISTED);
}

#[test]
fn config_event_is_not_an_audit_body() {
    let fix = setup();
    // install 已经发过配置事件。白名单再发一条，两条都不是 Decision。
    client(&fix).allow_merchant(&fix.account, &fix.merchant_a);
    // 只保留上一次调用的事件，所以这里看到的是 allow_merchant，不是 install。
    assert!(!fix.env.events().all().events().is_empty());
    assert!(decisions(&fix.env).is_empty());
}
