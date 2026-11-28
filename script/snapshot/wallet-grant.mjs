import sodium from "libsodium-wrappers";

const CREDITS_PER_DASH = 100_000_000_000n;

export function parseAllowance(value) {
  if (typeof value !== "string" || !/^(?:0|[1-9]\d{0,5})(?:\.\d{1,8})?$/.test(value)) {
    throw new Error("Use a positive DASH allowance with at most eight decimals");
  }
  const [whole, fraction = ""] = value.split(".");
  const credits = BigInt(whole) * CREDITS_PER_DASH + BigInt(fraction.padEnd(11, "0"));
  if (credits <= 0n) throw new Error("Allowance must be positive");
  return credits;
}

export function validateWalletGrant(grant, expected) {
  if (grant.identityId !== expected.identityId) throw new Error("Wallet identity does not own dashstats2");
  if (!Number.isInteger(grant.keyId) || grant.keyId < 0) throw new Error("Invalid key identifier");
  if (!(grant.privateKey instanceof Uint8Array) || grant.privateKey.length !== 32) throw new Error("Invalid signing key");
  if (typeof grant.totalBudget !== "bigint" || typeof grant.remainingBudget !== "bigint" ||
      grant.totalBudget <= 0n || grant.remainingBudget <= 0n ||
      grant.remainingBudget > grant.totalBudget || grant.totalBudget > expected.maxBudget) {
    throw new Error("Wallet allowance is missing, exhausted, or above the approved request");
  }
  if (!Number.isSafeInteger(grant.expiresAt) || grant.expiresAt <= expected.now + 5 * 60_000 ||
      grant.expiresAt > expected.maxExpiry) {
    throw new Error("Wallet expiry is missing, too soon, or above the approved request");
  }
}

// GitHub accepts libsodium sealed boxes. Only ciphertext leaves this function.
// The caller must never log the WIF or a raw SDK error containing it.
export async function sealSigningKey(wif, repositoryKey) {
  await sodium.ready;
  if (!repositoryKey || typeof repositoryKey.key_id !== "string" || !repositoryKey.key_id ||
      typeof repositoryKey.key !== "string") throw new Error("Invalid GitHub public encryption key");
  const publicKey = sodium.from_base64(repositoryKey.key, sodium.base64_variants.ORIGINAL);
  if (publicKey.length !== sodium.crypto_box_PUBLICKEYBYTES) throw new Error("Invalid GitHub encryption key length");
  if (typeof wif !== "string" || !/^[1-9A-HJ-NP-Za-km-z]{51,52}$/.test(wif)) throw new Error("Invalid WIF encoding");
  const plaintext = sodium.from_string(wif);
  try {
    return {
      key_id: repositoryKey.key_id,
      encrypted_value: sodium.to_base64(sodium.crypto_box_seal(plaintext, publicKey), sodium.base64_variants.ORIGINAL),
    };
  } finally {
    sodium.memzero(plaintext);
  }
}
