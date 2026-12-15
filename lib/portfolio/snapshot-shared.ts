// Client-safe snapshot types.

export interface Snapshot {
  /** Local date in Melbourne, YYYY-MM-DD — one snapshot per day. */
  date: string;
  t: number; // unix ms when taken
  crypto: number; // USD, net of debt
  cash: number; // USD
  stocks: number | null; // USD, whole brokerage account incl. its cash; null while not connected
  total: number; // USD
  /** True if any source failed, so the totals are incomplete. */
  partial: boolean;
  /** USD per 1 unit of each currency on that day, for historical conversion. */
  rates: Record<string, number>;
}
