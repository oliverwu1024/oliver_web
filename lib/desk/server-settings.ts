import "server-only";
import { readEncrypted, writeEncrypted } from "@/lib/portfolio/secure-store";

/**
 * Settings the Rust server needs and the owner can't copy by hand, because
 * Vercel never shows a sensitive value again. They travel through our own
 * encrypted storage. Only what reads wallets and prices, and whom to write to on
 * Telegram (an id, not a key), the monthly budget, and the public ids of the GitHub
 * app and of the only account that may sign in, the limits on orders, and the address Schwab
 * sends the owner back to: never the keys for Schwab, Telegram, Claude, sign-in or the encryption itself.
 */
export const SHARED = ["ZERION_API_KEY", "COINGECKO_API_KEY", "TWELVEDATA_API_KEY", "SOLANA_RPC_URL", "SOLANA_TRACKER_API_KEY", "JUPITER_API_KEY", "EVM_WALLETS", "SOLANA_WALLETS", "BTC_XPUB", "HYPERLIQUID_WALLET", "ALLOWED_TELEGRAM_USER_ID", "AI_MONTHLY_BUDGET_USD", "AUTH_GITHUB_ID", "ALLOWED_GITHUB_ID", "ORDER_MAX_USD", "ORDER_DAILY_MAX_USD", "SCHWAB_CALLBACK_URL"] as const;
const DOC = "server-settings";

export async function shareSettings(): Promise<void> {
  const now = Object.fromEntries(SHARED.flatMap((name) => (process.env[name]?.trim() ? [[name, process.env[name]!.trim()]] : [])));
  const saved = await readEncrypted<Record<string, string>>(DOC).catch(() => null);
  if (JSON.stringify(saved) !== JSON.stringify(now)) await writeEncrypted(DOC, now);
}
