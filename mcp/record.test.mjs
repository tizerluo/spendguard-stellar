// 记录脚本跟着当前环境走，不拿已提交的旧账户去拒绝新的演示。
import assert from "node:assert/strict";
import test from "node:test";

import { chooseEnvPath, hintForAccount } from "./record.mjs";

test("有 .env.mcp 时优先用它，不读已提交记录里的账户", () => {
  const exists = (path) => path.endsWith(".env.mcp") || path.endsWith(".env.agent-demo");
  assert.equal(chooseEnvPath("/repo", {}, exists), "/repo/.env.mcp");
  assert.equal(
    chooseEnvPath("/repo", { SPENDGUARD_ENV: "/tmp/custom.env" }, exists),
    "/tmp/custom.env",
  );
  assert.equal(
    chooseEnvPath("/repo", {}, (path) => path.endsWith(".env.agent-demo")),
    "/repo/.env.agent-demo",
  );
});

test("部署哈希只取账户相同的记录，实时文件优先", () => {
  const live = {
    account: "CNEW",
    transactions: { deployAccount: "aa".repeat(32) },
  };
  const committed = {
    account: "COLD",
    transactions: { deployAccount: "bb".repeat(32) },
  };
  assert.equal(hintForAccount("CNEW", [live, committed]), "aa".repeat(32));
  assert.equal(hintForAccount("COLD", [live, committed]), "bb".repeat(32));
  assert.equal(hintForAccount("CMISSING", [live, committed]), "");
});
