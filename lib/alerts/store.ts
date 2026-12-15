import "server-only";
import { readEncrypted, writeEncrypted } from "@/lib/portfolio/secure-store";
import { cleanSettings, EMPTY_STATE, type AlertSettings, type AlertState } from "./rules";

export const loadSettings = async (): Promise<AlertSettings> => cleanSettings(await readEncrypted("alerts"));
export const saveSettings = (s: AlertSettings) => writeEncrypted("alerts", s);
export const loadState = async (): Promise<AlertState> => ({ ...EMPTY_STATE, ...(await readEncrypted<AlertState>("alert-state")) });
export const saveState = (s: AlertState) => writeEncrypted("alert-state", s);
