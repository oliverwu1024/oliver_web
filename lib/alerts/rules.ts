import type { Market } from "@/lib/market/types";

/** The owner's alert settings, as the Alerts page shows them. The Rust server checks them and sends the alerts. */

export interface PriceLevel {
  id: string;
  market: Market;
  symbol: string;
  direction: "below" | "above";
  price: number;
  /** ms when it fired; a level fires once. */
  firedAt?: number;
}

export interface AlertSettings {
  buyZone: boolean;
  bigDip: boolean;
  /** 7-day fall that counts as a big dip, %. */
  majorsDipPct: number;
  othersDipPct: number;
  loan: boolean;
  loanLtvPct: number;
  depeg: boolean;
  depegBelow: number;
  housekeeping: boolean;
  /** Trading bot: loss over 24 hours, and distance to liquidation, both %. */
  botLoss: boolean;
  botLossPct: number;
  botLiquidation: boolean;
  botLiquidationPct: number;
  levels: PriceLevel[];
}

export const DEFAULT_SETTINGS: AlertSettings = {
  buyZone: true,
  bigDip: true,
  majorsDipPct: 10,
  othersDipPct: 20,
  loan: true,
  loanLtvPct: 65,
  depeg: true,
  depegBelow: 0.99,
  housekeeping: true,
  botLoss: true,
  botLossPct: 10,
  botLiquidation: true,
  botLiquidationPct: 10,
  levels: [],
};
