import type { Metadata } from "next";
import { Instrument_Sans } from "next/font/google";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { signOut } from "@/auth";
import { endSession } from "@/lib/desk/session";
import App from "@/desk/App";
import { isOwner } from "@/lib/portfolio/access";
import { readDisplayCurrency } from "@/lib/portfolio/fx";
import "@/desk/desk.css";

const font = Instrument_Sans({ subsets: ["latin"], variable: "--font-desk" });

export const metadata: Metadata = { title: "Portfolio", robots: { index: false, follow: false, nocache: true } };

/** Only opens the door. The desk itself is a plain React app in /desk that loads its own data. */
export default async function DeskPage() {
  await connection();
  if (!(await isOwner())) notFound();
  const currency = await readDisplayCurrency();
  return (
    <div className={font.variable}>
      <App
        currency={currency}
        signOut={async () => {
          "use server";
          await endSession();
          await signOut({ redirectTo: "/" });
        }}
      />
    </div>
  );
}
