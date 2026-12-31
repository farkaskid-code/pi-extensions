import { describe, expect, it } from "vitest";
import {
  canAcceptPairing,
  createPairingChallenge,
  generatePairingCode,
  isPairingValid,
  PAIRING_MAX_ATTEMPTS,
} from "../extensions/telegram/src/lib/pairing.ts";
import { PAIRING_TTL_MS } from "../extensions/telegram/src/lib/config.ts";

describe("pairing", () => {
  it("generates a zero-padded 6-digit code", () => {
    expect(generatePairingCode(() => 42)).toBe("000042");
    expect(generatePairingCode(() => 999_999)).toBe("999999");
  });

  it("expires after 3 minutes", () => {
    const challenge = createPairingChallenge(1_000, () => 7);
    expect(challenge).toEqual({ code: "000007", expiresAt: 1_000 + PAIRING_TTL_MS });
  });

  it("limits invalid attempts per challenge", () => {
    expect(PAIRING_MAX_ATTEMPTS).toBe(5);
  });

  it("allows pairing only while no owner is configured", () => {
    expect(canAcceptPairing(null)).toBe(true);
    expect(canAcceptPairing(123)).toBe(false);
  });

  it("accepts only the matching, unexpired code", () => {
    const challenge = createPairingChallenge(1_000, () => 7);
    expect(isPairingValid(challenge, "000007", 1_000)).toBe(true);
    expect(isPairingValid(challenge, "000007", 1_000 + PAIRING_TTL_MS)).toBe(false);
    expect(isPairingValid(challenge, "000008", 1_000)).toBe(false);
    expect(isPairingValid(null, "000007", 1_000)).toBe(false);
  });
});
