import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { loadSettings } from "@/lib/alerts/store";
import { isOwner } from "@/lib/portfolio/access";
import { fmtPrice } from "@/lib/portfolio/format";
import { telegramConfigured } from "@/lib/telegram/api";
import { removeLevel } from "./actions";
import { LevelForm, SettingsForm, TestButton } from "./AlertForms";

export const metadata: Metadata = { title: "Alerts · Portfolio" };

const card = "p-6 rounded-2xl bg-surface border border-foreground/5";
const heading = "text-sm font-mono text-muted uppercase tracking-wider";

export default async function AlertsPage() {
  await connection();
  if (!(await isOwner())) notFound();
  const s = await loadSettings();
  const connected = telegramConfigured();

  return (
    <>
      <section className={card}>
        <h2 className={heading}>Telegram</h2>
        <p className="mt-2 mb-4 text-sm text-muted">
          {connected
            ? "Your bot is set up. Alerts are checked every hour (the trading bot every 5 minutes), and quiet ones arrive without a sound between 10pm and 7am Melbourne time."
            : "Add TELEGRAM_BOT_TOKEN and ALLOWED_TELEGRAM_USER_ID to connect your bot."}
        </p>
        <TestButton enabled={connected} />
      </section>

      <section className={card}>
        <h2 className={heading}>What to watch</h2>
        <SettingsForm s={s} />
      </section>

      <section className={card}>
        <h2 className={heading}>Price alerts</h2>
        <p className="mt-2 text-sm text-muted">Each one fires once.</p>
        <LevelForm />
        {s.levels.length > 0 && (
          <ul className="mt-4 divide-y divide-foreground/5">
            {s.levels.map((l) => (
              <li key={l.id} className="py-2 flex items-center justify-between gap-3 text-sm">
                <span className={l.firedAt ? "text-muted" : ""}>
                  <strong>{l.symbol}</strong> {l.direction === "below" ? "falls to" : "rises to"} {fmtPrice(l.price)}
                  {l.firedAt && " · sent"}
                </span>
                <form action={removeLevel.bind(null, l.id)}>
                  <button aria-label={`Remove ${l.symbol} alert`} className="text-xs text-muted hover:text-loss">Remove</button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
