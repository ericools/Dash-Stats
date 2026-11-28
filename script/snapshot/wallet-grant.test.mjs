import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import sodium from "libsodium-wrappers";
import { parseAllowance, validateWalletGrant, sealSigningKey } from "./wallet-grant.mjs";

test("allowances convert exactly to credits and refuse invalid or zero values", () => {
  assert.equal(parseAllowance("0.1"), 10_000_000_000n);
  assert.equal(parseAllowance("3.00000001"), 300_000_001_000n);
  for (const value of ["0", "-1", "Infinity", "1e3", "01", "0.000000001", undefined]) {
    assert.throws(() => parseAllowance(value));
  }
});

test("wallet grant must match the owner and approved allowance and expiry", () => {
  const now = Date.now();
  const grant = {
    identityId: "expected-owner", keyId: 8, privateKey: new Uint8Array(randomBytes(32)),
    totalBudget: 100n, remainingBudget: 99n, expiresAt: now + 86_400_000,
  };
  const expected = { identityId: "expected-owner", maxBudget: 100n, maxExpiry: grant.expiresAt, now };
  assert.doesNotThrow(() => validateWalletGrant(grant, expected));
  for (const patch of [
    { identityId: "wrong" }, { totalBudget: 101n }, { totalBudget: undefined },
    { remainingBudget: 0n }, { remainingBudget: 101n },
    { expiresAt: now }, { expiresAt: expected.maxExpiry + 1 },
    { keyId: -1 }, { privateKey: new Uint8Array(31) },
  ]) assert.throws(() => validateWalletGrant({ ...grant, ...patch }, expected));
  grant.privateKey.fill(0);
});

test("only GitHub's private counterpart can decrypt the sealed signing key", async () => {
  await sodium.ready;
  const pair = sodium.crypto_box_keypair();
  const pub = { key_id: "test-public-key", key: sodium.to_base64(pair.publicKey, sodium.base64_variants.ORIGINAL) };
  // A deliberately synthetic WIF-shaped fixture, never a funded signing key.
  const fixture = "1".repeat(51);
  const encrypted = await sealSigningKey(fixture, pub);
  assert.equal(encrypted.key_id, pub.key_id);
  assert.ok(!JSON.stringify(encrypted).includes(fixture));
  const plaintext = sodium.crypto_box_seal_open(
    sodium.from_base64(encrypted.encrypted_value, sodium.base64_variants.ORIGINAL),
    pair.publicKey, pair.privateKey,
  );
  assert.equal(sodium.to_string(plaintext), fixture);
  assert.notEqual((await sealSigningKey(fixture, pub)).encrypted_value, encrypted.encrypted_value);
  await assert.rejects(() => sealSigningKey(fixture, { key_id: "bad", key: "AAAA" }));
  sodium.memzero(plaintext);
  sodium.memzero(pair.privateKey);
});

test("connector script never uses plaintext session storage and keeps secrets outside site output", async () => {
  const source = await readFile("script/connect-dash-wallet.mjs", "utf8");
  assert.doesNotMatch(source, /saveSession|session\.mainnet|console\.(?:log|error)\([^)]*(?:toWIF|privateKey)/);
  assert.match(source, /grant\?\.privateKey\.fill\(0\)/);
  assert.match(source, /pending\.appEphemeralPriv\.fill\(0\)/);
  assert.match(source, /github-sealed-grant\.json/);
});
