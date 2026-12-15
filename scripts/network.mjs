// 启动前的网络检查。主网、公开网和写错的 RPC 都要在部署之前停下来。

const TESTNET_RPC = "https://soroban-testnet.stellar.org";

/**
 * 返回拒绝原因。通过时返回空字符串。
 * 环境变量和 .env 里的值都要看，不能只看进程环境。
 */
export function assertTestnet({ networkName, rpcUrl }) {
  const name = networkName || "testnet";
  if (name !== "testnet") {
    return `拒绝启动：STELLAR_NETWORK=${name}。SpendGuard 只在 testnet 上跑。`;
  }
  const url = rpcUrl || TESTNET_RPC;
  const lowered = url.toLowerCase();
  const stellarHost = lowered.includes("stellar.org");
  const looksPublic =
    lowered.includes("mainnet") ||
    lowered.includes("pubnet") ||
    lowered.includes("futurenet") ||
    (stellarHost && !lowered.includes("testnet"));
  if (looksPublic) {
    return `拒绝启动：RPC ${url} 不是测试网。`;
  }
  return "";
}
