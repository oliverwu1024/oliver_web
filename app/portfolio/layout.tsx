import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { signOut } from "@/auth";
import { endSession } from "@/lib/desk/session";
import { isOwner } from "@/lib/portfolio/access";
import PortfolioNav from "./_components/PortfolioNav";
import RefreshButton from "./_components/RefreshButton";
import CurrencySwitcher from "./_components/CurrencySwitcher";
import { readDisplayCurrency } from "@/lib/portfolio/fx";

export const metadata: Metadata = {
  title: "Portfolio",
  robots: { index: false, follow: false, nocache: true },
};

export default async function PortfolioLayout({ children }: { children: React.ReactNode }) {
  // Checked here (so even the shell never renders for others) AND in each page,
  // since layouts don't re-run on every client navigation.
  await connection(); // always per request, never prerendered
  if (!(await isOwner())) notFound();
  const currency = await readDisplayCurrency();

  return (
    <div data-dashboard className="pt-28 pb-24 px-6">
      <div className="max-w-6xl mx-auto space-y-6">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <span className="text-sm font-mono text-accent tracking-wider uppercase block mb-2">Private</span>
            <h1 className="text-3xl sm:text-4xl font-bold tracking-tight">Portfolio</h1>
          </div>
          <div className="flex items-center gap-3">
            <a href="/portfolio?old=0" className="text-xs font-mono text-accent hover:underline">Back to the new design</a>
            <CurrencySwitcher value={currency} />
            <RefreshButton />
            <form
              action={async () => {
                "use server";
                await endSession();
                await signOut({ redirectTo: "/" });
              }}
            >
              <button className="text-xs font-mono px-3 py-1.5 rounded-md border border-foreground/10 text-muted hover:text-foreground hover:border-foreground/30 transition-colors">
                Sign out
              </button>
            </form>
          </div>
        </header>
        <PortfolioNav />
        {children}
      </div>
    </div>
  );
}
