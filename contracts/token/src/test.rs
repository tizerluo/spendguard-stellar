//! 演示代币的转账测试。
#![cfg(test)]
extern crate std;

use soroban_sdk::{testutils::Address as _, Address, Env, String};
use spendguard_common::SpendGuardError;

use crate::{Token, TokenClient};

struct Fixture {
    env: Env,
    token: Address,
    from: Address,
    to: Address,
}

fn setup() -> Fixture {
    let env = Env::default();
    // 单测里用模拟授权，避免为铸造再签一把经典密钥。
    env.mock_all_auths();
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
    let from = Address::generate(&env);
    let to = Address::generate(&env);
    Fixture { env, token, from, to }
}

#[test]
fn transfer_moves_balance() {
    let fix = setup();
    let client = TokenClient::new(&fix.env, &fix.token);
    client.mint(&fix.from, &10_000_000);
    client.transfer(&fix.from, &fix.to, &4_000_000);
    assert_eq!(client.balance(&fix.from), 6_000_000);
    assert_eq!(client.balance(&fix.to), 4_000_000);
    assert_eq!(client.decimals(), 7);
}

#[test]
fn self_transfer_does_not_mint() {
    let fix = setup();
    let client = TokenClient::new(&fix.env, &fix.token);
    client.mint(&fix.from, &10_000_000);
    // 金额大于余额也不增发，余额保持原样。
    client.transfer(&fix.from, &fix.from, &50_000_000);
    assert_eq!(client.balance(&fix.from), 10_000_000);
    assert_eq!(client.balance(&fix.to), 0);
    let err = client.try_transfer(&fix.from, &fix.from, &0).unwrap_err();
    assert_eq!(err.unwrap(), SpendGuardError::InvalidAmount.into());
    assert_eq!(client.balance(&fix.from), 10_000_000);
}

#[test]
fn zero_amount_is_rejected() {
    let fix = setup();
    let client = TokenClient::new(&fix.env, &fix.token);
    client.mint(&fix.from, &10);
    let err = client.try_transfer(&fix.from, &fix.to, &0).unwrap_err();
    assert_eq!(err.unwrap(), SpendGuardError::InvalidAmount.into());
    assert_eq!(client.balance(&fix.from), 10);
}
