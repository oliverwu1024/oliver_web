// Shared by server and client: constants and types only, no data access.

export const ACCOUNT_TYPES = ["Everyday", "Savings", "Term deposit", "Offset", "Brokerage cash", "Other"] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export const CURRENCIES = ["USD", "AUD", "TWD", "EUR", "GBP", "CNY", "HKD", "SGD", "JPY", "NZD", "CAD"] as const;

export interface CashAccount {
  id: string;
  bank: string; // e.g. "CommBank"
  name: string; // e.g. "NetBank Saver" (may be "")
  type: AccountType;
  currency: string; // ISO 4217
  amount: number;
  note: string;
  updatedAt: number;
}

export interface CashRow extends CashAccount {
  valueUsd: number | null; // null if the FX rate is unavailable
}

export interface ActionState {
  ok: boolean;
  message?: string;
}
