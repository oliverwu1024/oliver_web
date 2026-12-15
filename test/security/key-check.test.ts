import { createHash, randomBytes } from "node:crypto";
import { expect, it, vi } from "vitest";

vi.mock("next/server", () => ({ connection: async () => {} }));
const { POST } = await import("@/app/api/jobs/[job]/route");

const key = randomBytes(32);
const print = (k: Buffer) => createHash("sha256").update("key-check:").update(k).digest("hex");
const check = async (fingerprint: unknown, auth = "Bearer job") => {
  vi.stubEnv("JOBS_SECRET", "job");
  vi.stubEnv("CASH_ENCRYPTION_KEY", key.toString("base64"));
  return POST(new Request("https://x.test/api/jobs/key-check", { method: "POST", headers: { authorization: auth }, body: JSON.stringify({ fingerprint }) }), { params: Promise.resolve({ job: "key-check" }) });
};

it("says only whether the key matches, and only with the secret", async () => {
  expect(await (await check(print(key))).json()).toEqual({ status: "same" });
  for (const wrong of [print(randomBytes(32)), "", null, "zz", key.toString("hex")]) expect(await (await check(wrong)).json()).toEqual({ status: "different" });
  expect((await check(print(key), "Bearer x")).status).toBe(404);
});
