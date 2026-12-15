import type { NextConfig } from "next";

const privateHeaders = [
  // Private dashboard: never index, never cache in a shared/CDN cache.
  { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
  { key: "Cache-Control", value: "private, no-store, max-age=0" },
  { key: "Referrer-Policy", value: "no-referrer" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  experimental: {
    // Going back to a tab within 30 seconds shows it from the browser's memory.
    // Saving anything or "Refresh now" clears this, and buying is always checked live on the server.
    staleTimes: { dynamic: 30 },
  },
  async headers() {
    return [
      {
        // Baseline hardening for the whole site.
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
        ],
      },
      { source: "/portfolio", headers: privateHeaders },
      { source: "/portfolio/:path*", headers: privateHeaders },
      { source: "/desk/:path*", headers: privateHeaders },
    ];
  },
};

export default nextConfig;
