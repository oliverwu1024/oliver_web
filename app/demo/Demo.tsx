"use client";

import dynamic from "next/dynamic";

// Only in the browser: the desk reads its address to know it is the demo, and the server has no address to read.
const App = dynamic(() => import("@/desk/App"), {
  ssr: false,
  loading: () => <div className="desk" data-desk><p className="dk-main dk-soft">Loading the demo…</p></div>,
});

export default function Demo() {
  return <App currency="USD" signOut={async () => {}} />;
}
