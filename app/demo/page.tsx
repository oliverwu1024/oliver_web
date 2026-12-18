import type { Metadata } from "next";
import { Instrument_Sans } from "next/font/google";
import "@/desk/desk.css";
import Demo from "./Demo";

const font = Instrument_Sans({ subsets: ["latin"], variable: "--font-desk" });

export const metadata: Metadata = {
  title: "Portfolio dashboard demo",
  description: "A live demo of the investment dashboard I built for myself: a made-up portfolio, with real market prices and headlines.",
  alternates: { canonical: "/demo" },
};

/** The desk's own screens on a sample portfolio. Public, so it must never import anything that reads the real portfolio. */
export default function DemoPage() {
  return <div className={font.variable}><Demo /></div>;
}
