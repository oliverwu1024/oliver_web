import { respond } from "@/lib/desk/respond";
import type { DeskCash } from "@/lib/desk/types";
import { getCash } from "@/lib/portfolio/cash";
import { getDisplayFx } from "@/lib/portfolio/fx";

export const GET = (req: Request) =>
  respond(async () => {
    const [cash, { currency, perUsd }] = await Promise.all([getCash(), getDisplayFx()]);
    const problem = cash.storage === null ? "Storage isn't set up, so nothing can be saved" : (cash.error ?? null);
    return { currency, perUsd, accounts: cash.accounts, totalUsd: cash.totalUsd, problem } satisfies DeskCash;
  }, req);
