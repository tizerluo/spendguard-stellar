//! 一次迭代里新建 Env，随机做 1 到 20 次支付或管理调用。
//! 代理模式只调用 attempt，预算和白名单必须保持不动。
#![no_main]

use arbitrary::Arbitrary;
use libfuzzer_sys::fuzz_target;
use soroban_sdk::testutils::{Address as _, Events as _, Ledger as _};
use soroban_sdk::xdr::{FromXdr, Limits, ToXdr, WriteXdr};
use soroban_sdk::{Address, Bytes, BytesN, Env, String};
use spendguard_account::{SpendGuardAccount, SpendGuardAccountClient};
use spendguard_common::{AuditBody, DECISION_ALLOW};
use spendguard_policy::{SpendGuardPolicy, SpendGuardPolicyClient};
use spendguard_token::{Token, TokenClient};

#[derive(Arbitrary, Debug, Clone)]
struct Call {
    amount: i128,
    merchant_pick: u8,
    timestamp: u64,
    limit: i128,
    kind: u8,
}

#[derive(Arbitrary, Debug)]
struct Input {
    amount: i128,
    merchant_pick: u8,
    timestamp: u64,
    limit: i128,
    is_agent: bool,
    extra: Vec<Call>,
}

fn recompute(env: &Env, body: &AuditBody) -> BytesN<32> {
    env.crypto().sha256(&body.clone().to_xdr(env)).into()
}

fn decisions(env: &Env) -> std::vec::Vec<AuditBody> {
    use soroban_sdk::xdr::ContractEventBody;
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

fn pick<'a>(which: u8, a: &'a Address, b: &'a Address, c: &'a Address) -> &'a Address {
    match which % 3 {
        0 => a,
        1 => b,
        _ => c,
    }
}

fn clamp_limit(limit: i128) -> i128 {
    if limit < 0 {
        return 0;
    }
    if limit > 1_000_000_000_000 {
        return limit % 1_000_000_000_000;
    }
    limit
}

fuzz_target!(|input: Input| {
    let mut calls = vec![Call {
        amount: input.amount,
        merchant_pick: input.merchant_pick,
        timestamp: input.timestamp,
        limit: input.limit,
        kind: 0,
    }];
    calls.extend(input.extra);
    if calls.len() > 20 {
        calls.truncate(20);
    }

    let env = Env::default();
    env.mock_all_auths();
    let owner = BytesN::from_array(&env, &[3_u8; 32]);
    let agent = BytesN::from_array(&env, &[4_u8; 32]);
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
    let install_limit = clamp_limit(input.limit);
    let account = env.register(
        SpendGuardAccount,
        (
            owner,
            agent,
            token.clone(),
            policy.clone(),
            install_limit,
        ),
    );
    let merchant_a = Address::generate(&env);
    let merchant_b = Address::generate(&env);
    let merchant_c = Address::generate(&env);
    let account_client = SpendGuardAccountClient::new(&env, &account);
    let policy_client = SpendGuardPolicyClient::new(&env, &policy);
    let token_client = TokenClient::new(&env, &token);
    let minted: i128 = 1_000_000_000_000;
    token_client.mint(&account, &minted);
    account_client.allow_merchant(&merchant_a);

    let initial_limit = policy_client.get_config(&account).daily_limit;
    assert_eq!(initial_limit, install_limit);

    for call in calls {
        env.ledger().set_timestamp(call.timestamp);
        let merchant = pick(call.merchant_pick, &merchant_a, &merchant_b, &merchant_c).clone();
        let before = policy_client.get_config(&account);
        let before_head = policy_client.audit_head(&account);
        let before_allowed = policy_client.is_merchant_allowed(&account, &merchant);
        let before_account = token_client.balance(&account);
        let before_a = token_client.balance(&merchant_a);
        let before_b = token_client.balance(&merchant_b);
        let before_c = token_client.balance(&merchant_c);
        let before_supply = before_account + before_a + before_b + before_c;
        let kind = if input.is_agent { 0 } else { call.kind % 5 };

        // try_* 的外层 Ok 里还包着合约错误。合约 panic 会回滚，不能当成成功。
        // 测试环境里 try_* 成功时，env.events() 经常是空的，所以审计以存储里的链头为准。
        let attempt_decision = if kind == 0 {
            match account_client.try_attempt(&merchant, &call.amount) {
                Ok(Ok(value)) => Some(value),
                _ => None,
            }
        } else {
            None
        };
        let failed = if kind == 0 {
            attempt_decision.is_none()
        } else {
            match kind {
                1 => !matches!(account_client.try_set_daily_budget(&call.limit), Ok(Ok(_))),
                2 => !matches!(account_client.try_allow_merchant(&merchant), Ok(Ok(_))),
                3 => !matches!(account_client.try_revoke_merchant(&merchant), Ok(Ok(_))),
                _ => !matches!(account_client.try_recover(&merchant, &call.amount), Ok(Ok(_))),
            }
        };

        let after = policy_client.get_config(&account);
        let after_head = policy_client.audit_head(&account);
        let after_account = token_client.balance(&account);
        let after_a = token_client.balance(&merchant_a);
        let after_b = token_client.balance(&merchant_b);
        let after_c = token_client.balance(&merchant_c);
        let after_supply = after_account + after_a + after_b + after_c;
        assert!(after.spent >= 0, "spent 不能为负");
        assert!(after.day_index >= before.day_index, "日序号不能倒退");
        assert_eq!(after_supply, before_supply, "代币总供给变了");

        if failed {
            assert_eq!(after.spent, before.spent, "panic 后 spent 变了");
            assert_eq!(after_head.seq, before_head.seq, "panic 后审计序号变了");
            assert_eq!(after_head.head, before_head.head);
            assert_eq!(after_account, before_account);
        } else if kind == 0 {
            assert_eq!(after_head.seq, before_head.seq + 1, "成功的 attempt 没有推进审计序号");
            let bodies = decisions(&env);
            if let Some(body) = bodies.last() {
                assert_eq!(body.prev_hash, before_head.head);
                assert_eq!(after_head.head, recompute(&env, body));
            }
            let decision = bodies
                .last()
                .map(|body| body.decision)
                .unwrap_or(attempt_decision.unwrap());
            assert!(after.spent <= before.spent || after.spent <= after.daily_limit);
            if after.spent > after.daily_limit {
                assert!(after.spent <= before.spent, "超上限之后 spent 又增加了");
            }
            let recipient_before = match call.merchant_pick % 3 {
                0 => before_a,
                1 => before_b,
                _ => before_c,
            };
            let recipient_after = match call.merchant_pick % 3 {
                0 => after_a,
                1 => after_b,
                _ => after_c,
            };
            if decision == DECISION_ALLOW {
                assert!(before_allowed, "允许时收款人不在白名单");
                assert_eq!(recipient_after - recipient_before, call.amount);
                assert_eq!(before_account - after_account, call.amount);
            } else {
                assert_eq!(recipient_after, recipient_before, "拒绝却转出了代币");
                assert_eq!(after_account, before_account);
                assert!(after.spent <= before.spent, "拒绝让 spent 增加了");
            }
        }

        if input.is_agent {
            assert_eq!(after.daily_limit, initial_limit, "代理改了预算");
            assert!(policy_client.is_merchant_allowed(&account, &merchant_a));
            assert!(!policy_client.is_merchant_allowed(&account, &merchant_b));
            assert!(!policy_client.is_merchant_allowed(&account, &merchant_c));
        }
    }
});
