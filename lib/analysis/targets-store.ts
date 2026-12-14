import "server-only";
import { readEncrypted, writeEncrypted } from "@/lib/portfolio/secure-store";
import { validateTargets, type Targets } from "./allocation";

/** Target allocation, stored encrypted like cash and snapshots (secure-store.ts). */

export async function loadTargets(): Promise<Targets> {
  const raw = await readEncrypted<Record<string, unknown>>("targets");
  if (!raw || typeof raw !== "object") return {};
  const v = validateTargets(raw);
  return v.ok ? v.targets : {};
}

export async function saveTargets(targets: Targets): Promise<void> {
  await writeEncrypted("targets", targets);
}
