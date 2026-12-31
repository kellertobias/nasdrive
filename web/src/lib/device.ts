const key = "nasdrive.device";
const valid = /^[a-f0-9]{64}$/;

// OIDC returns to / without the fragment. Keep only the proof challenge in
// this tab, never the verifier, credentials or one-use authorization code.
export function pairingChallenge(
  hash: string,
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem">,
  now: number,
) {
  try {
    if (hash.startsWith("#device=")) {
      const challenge = hash.slice(8);
      storage.removeItem(key);
      if (!valid.test(challenge)) return null;
      storage.setItem(key, JSON.stringify({ challenge, until: now + 600000 }));
      return challenge;
    }
    const saved = JSON.parse(storage.getItem(key) ?? "null");
    if (
      saved?.until > now &&
      typeof saved.challenge === "string" &&
      valid.test(saved.challenge)
    ) {
      return saved.challenge as string;
    }
  } catch {
    // Invalid tab data should never prevent ordinary browser login.
    return null;
  }
  return null;
}

export function forgetPairing() {
  sessionStorage.removeItem(key);
}
