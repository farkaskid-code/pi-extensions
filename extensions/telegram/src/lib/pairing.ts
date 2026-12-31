/**
 * Pairing: a short-lived numeric code generated locally (`/telegram pair`)
 * and sent by the user into Telegram chat. Only a matching, unexpired code
 * sets the ownerId.
 */

import { randomInt } from "node:crypto";
import { PAIRING_TTL_MS } from "./config.ts";

/** Maximum invalid 6-digit attempts against one live challenge before it is cleared. */
export const PAIRING_MAX_ATTEMPTS = 5;

export interface PairingChallenge {
  /** 6-digit code. */
  code: string;
  /** Epoch ms after which the code is invalid. */
  expiresAt: number;
}

/** Generate a 6-digit pairing code. `rand` is injectable for tests. */
export function generatePairingCode(rand: () => number = () => randomInt(0, 1_000_000)): string {
  return String(rand()).padStart(6, "0");
}

export function createPairingChallenge(now: number, rand?: () => number): PairingChallenge {
  return { code: generatePairingCode(rand), expiresAt: now + PAIRING_TTL_MS };
}

/** Pairing may only set the owner once: once an owner is configured, re-pairing is refused. */
export function canAcceptPairing(ownerId: number | null): boolean {
  return ownerId === null;
}

/** True when `code` matches a still-live challenge. */
export function isPairingValid(challenge: PairingChallenge | null, code: string, now: number): boolean {
  return challenge !== null && now < challenge.expiresAt && code === challenge.code;
}
