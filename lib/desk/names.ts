import { POPULAR } from "@/lib/market/popular-names";
import type { Market } from "@/lib/market/types";

const known = new Map((["crypto", "stock"] as const).flatMap((m) => POPULAR[m].flatMap((g) => g.items.map((i) => [`${m}:${i.symbol}`, i.name] as const))));

/** A proper name for assets that are only watched, where all we have is the ticker. */
export const nameOf = (market: Market, symbol: string, name: string) => (name === symbol ? (known.get(`${market}:${symbol}`) ?? name) : name);
