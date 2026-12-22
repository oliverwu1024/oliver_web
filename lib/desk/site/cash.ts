"use server";

import { randomUUID } from "node:crypto";
import { revalidatePath } from "next/cache";
import { isOwner } from "@/lib/portfolio/access";
import { loadAccounts, saveAccounts } from "@/lib/portfolio/cash-store";
import {
  ACCOUNT_TYPES,
  CURRENCIES,
  type AccountType,
  type ActionState,
  type CashAccount,
} from "@/lib/portfolio/cash-shared";

/** Server actions are public POST endpoints — every one re-checks the owner. */
const DENIED: ActionState = { ok: false, message: "Not found." };

function str(fd: FormData, key: string, max: number) {
  const v = String(fd.get(key) ?? "").trim();
  return v.length > max ? v.slice(0, max) : v;
}

function parseForm(fd: FormData): Omit<CashAccount, "id" | "updatedAt"> | string {
  const bank = str(fd, "bank", 60);
  const name = str(fd, "name", 60);
  const note = str(fd, "note", 200);
  const type = str(fd, "type", 30) as AccountType;
  const currency = str(fd, "currency", 3).toUpperCase();
  const amount = Number(str(fd, "amount", 30).replace(/[,\s_]/g, ""));

  if (!bank) return "Bank is required.";
  if (!ACCOUNT_TYPES.includes(type)) return "Pick an account type.";
  if (!(CURRENCIES as readonly string[]).includes(currency)) return "Unsupported currency.";
  if (!Number.isFinite(amount) || Math.abs(amount) >= 1e12) return "Enter a valid amount.";
  return { bank, name, note, type, currency, amount: Math.round(amount * 100) / 100 };
}

function done(message: string): ActionState {
  revalidatePath("/portfolio", "layout");
  return { ok: true, message };
}

export async function addAccount(_: ActionState, fd: FormData): Promise<ActionState> {
  if (!(await isOwner())) return DENIED;
  const parsed = parseForm(fd);
  if (typeof parsed === "string") return { ok: false, message: parsed };
  const accounts = await loadAccounts();
  if (accounts.length >= 100) return { ok: false, message: "Too many accounts." };
  accounts.push({ ...parsed, id: randomUUID(), updatedAt: Date.now() });
  await saveAccounts(accounts);
  return done("Account added.");
}

export async function updateAccount(_: ActionState, fd: FormData): Promise<ActionState> {
  if (!(await isOwner())) return DENIED;
  const id = str(fd, "id", 64);
  const parsed = parseForm(fd);
  if (typeof parsed === "string") return { ok: false, message: parsed };
  const accounts = await loadAccounts();
  const i = accounts.findIndex((a) => a.id === id);
  if (i === -1) return { ok: false, message: "Account not found." };
  accounts[i] = { ...accounts[i], ...parsed, updatedAt: Date.now() };
  await saveAccounts(accounts);
  return done("Saved.");
}

export async function deleteAccount(id: string): Promise<ActionState> {
  if (!(await isOwner())) return DENIED;
  const accounts = await loadAccounts();
  const next = accounts.filter((a) => a.id !== String(id));
  if (next.length === accounts.length) return { ok: false, message: "Account not found." };
  await saveAccounts(next);
  return done("Deleted.");
}
