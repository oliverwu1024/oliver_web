import { respond } from "@/lib/desk/respond";

export const maxDuration = 60;

/** The Stocks page's chart: what the shares were worth each day against what they cost. Only the Rust server has it. */
export const GET = (req: Request) =>
  respond(async () => {
    throw new Error("The chart needs the Rust server");
  }, req);
