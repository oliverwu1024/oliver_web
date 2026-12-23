import { connection } from "next/server";
import { isOwner } from "@/lib/portfolio/access";

/**
 * Token-icon proxy, so third-party icon hosts never see the owner's IP.
 *
 * Hardening (this fetches URLs server-side, so it must not become an SSRF
 * or XSS vector):
 * - owner-only (404 otherwise)
 * - https only, exact/suffix host allowlist, no redirects followed
 * - image content types only, max 512 KB
 * - served with a sandboxing CSP + nosniff, so even an SVG opened directly
 *   can't run script on this origin
 */

const ALLOWED_HOSTS = [
  // Zerion
  "cdn.zerion.io",
  "token-icons.s3.amazonaws.com",
  // Jupiter / Solana token lists
  "static.datapi.jup.ag",
  "static.jup.ag",
  // Solana Tracker
  "image.solanatracker.io",
  "raw.githubusercontent.com",
  "arweave.net",
  "ipfs.io",
  "gateway.irys.xyz",
  "nftstorage.link",
  "cf-ipfs.com",
  "img.fotofolio.xyz",
  "shdw-drive.genesysgo.net",
  // CoinGecko
  "assets.coingecko.com",
  "coin-images.coingecko.com",
];

const MAX_BYTES = 512 * 1024;
const TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif", "image/svg+xml", "image/x-icon", "image/vnd.microsoft.icon"];

function hostAllowed(host: string) {
  return ALLOWED_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

const notFound = () => new Response("Not Found", { status: 404 });

export async function GET(req: Request) {
  await connection();
  if (!(await isOwner())) return notFound();

  const raw = new URL(req.url).searchParams.get("u");
  let target: URL;
  try {
    target = new URL(raw ?? "");
  } catch {
    return notFound();
  }
  if (target.protocol !== "https:" || target.port !== "" || target.username || target.password) {
    return notFound();
  }
  if (!hostAllowed(target.hostname)) {
    console.warn(`[icon] host not allowlisted: ${target.hostname}`);
    return notFound();
  }

  let upstream: Response;
  try {
    upstream = await fetch(target, {
      redirect: "manual",
      headers: { accept: "image/*" },
      next: { revalidate: 60 * 60 * 24 * 7 },
    });
  } catch {
    return notFound();
  }
  if (upstream.status !== 200) return notFound();

  const type = (upstream.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!TYPES.includes(type)) return notFound();
  const declared = Number(upstream.headers.get("content-length") ?? 0);
  if (declared > MAX_BYTES) return notFound();
  const body = await upstream.arrayBuffer();
  if (body.byteLength > MAX_BYTES) return notFound();

  return new Response(body, {
    headers: {
      "content-type": type,
      "cache-control": "private, max-age=604800",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      "x-content-type-options": "nosniff",
    },
  });
}
