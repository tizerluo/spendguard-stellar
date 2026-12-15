// 错误网络必须在部署之前被拒绝。
import assert from "node:assert/strict";
import test from "node:test";

import { assertTestnet } from "./network.mjs";

test("testnet 可以通过", () => {
  assert.equal(
    assertTestnet({
      networkName: "testnet",
      rpcUrl: "https://soroban-testnet.stellar.org",
    }),
    "",
  );
  assert.equal(assertTestnet({}), "");
});

test("主网名字和主网 RPC 都拒绝", () => {
  const byName = assertTestnet({ networkName: "public", rpcUrl: "https://soroban-testnet.stellar.org" });
  assert.match(byName, /拒绝启动/);
  const byFile = assertTestnet({
    networkName: "testnet",
    rpcUrl: "https://soroban.stellar.org",
  });
  assert.match(byFile, /不是测试网/);
  const mainnet = assertTestnet({
    networkName: "mainnet",
    rpcUrl: "https://mainnet.stellar.org",
  });
  assert.match(mainnet, /拒绝启动/);
});
