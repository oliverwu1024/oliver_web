"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { cleanSettings, MAX_LEVELS, MAX_STOCK_LEVELS, parseLevel } from "@/lib/alerts/rules";
import { loadSettings, saveSettings } from "@/lib/alerts/store";
import { isOwner } from "@/lib/portfolio/access";
import type { ActionState } from "@/lib/portfolio/cash-shared";
import { sendToOwner, telegramConfigured } from "@/lib/telegram/api";

/** Server actions are public POST endpoints — every one re-checks the owner. */
const DENIED: ActionState = { ok: false, message: "Not found." };
const field = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim().slice(0, 30);

export async function updateAlerts(_: ActionState, fd: FormData): Promise<ActionState> {
  if (!(await isOwner())) return DENIED;
  const on = (k: string) => fd.get(k) === "on";
  const { levels } = await loadSettings();
  await saveSettings(
    cleanSettings({
      buyZone: on("buyZone"),
      bigDip: on("bigDip"),
      majorsDipPct: field(fd, "majorsDipPct"),
      othersDipPct: field(fd, "othersDipPct"),
      loan: on("loan"),
      loanLtvPct: field(fd, "loanLtvPct"),
      depeg: on("depeg"),
      depegBelow: field(fd, "depegBelow"),
      housekeeping: on("housekeeping"),
      botLoss: on("botLoss"),
      botLossPct: field(fd, "botLossPct"),
      botLiquidation: on("botLiquidation"),
      botLiquidationPct: field(fd, "botLiquidationPct"),
      levels,
    }),
  );
  revalidatePath("/portfolio/alerts");
  return { ok: true, message: "Alerts saved." };
}

export async function addLevel(_: ActionState, fd: FormData): Promise<ActionState> {
  if (!(await isOwner())) return DENIED;
  const level = parseLevel(
    { symbol: field(fd, "symbol"), market: field(fd, "market"), direction: field(fd, "direction"), price: field(fd, "price") },
    randomUUID(),
  );
  if (!level) return { ok: false, message: "Enter a ticker and a price above 0." };
  const s = await loadSettings();
  const active = s.levels.filter((l) => !l.firedAt);
  if (active.length >= MAX_LEVELS) return { ok: false, message: `You can have up to ${MAX_LEVELS} price alerts.` };
  if (level.market === "stock" && active.filter((l) => l.market === "stock").length >= MAX_STOCK_LEVELS) {
    return { ok: false, message: `The free stock data plan allows up to ${MAX_STOCK_LEVELS} stock price alerts.` };
  }
  // Newest first; already-fired ones drop off the end once the list is full.
  await saveSettings({ ...s, levels: [level, ...active, ...s.levels.filter((l) => l.firedAt)].slice(0, MAX_LEVELS) });
  revalidatePath("/portfolio/alerts");
  return { ok: true, message: `Added ${level.symbol}.` };
}

export async function removeLevel(id: string): Promise<void> {
  if (!(await isOwner())) return;
  const s = await loadSettings();
  await saveSettings({ ...s, levels: s.levels.filter((l) => l.id !== id) });
  revalidatePath("/portfolio/alerts");
}

export async function sendTest(): Promise<ActionState> {
  if (!(await isOwner())) return DENIED;
  if (!telegramConfigured()) return { ok: false, message: "Telegram isn't set up yet." };
  try {
    await sendToOwner("✅ Your portfolio can reach you here.", { link: { text: "Open alerts", path: "/portfolio/alerts" } });
    return { ok: true, message: "Sent. Check Telegram." };
  } catch (e) {
    console.error("[alerts]", e instanceof Error ? e.message : e);
    return { ok: false, message: "Telegram refused the message. Open your bot, press Start, then try again." };
  }
}
