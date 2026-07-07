// Real Ed25519 keypairs (node:crypto), no mocks: the signatures are cheap and deterministic.

import { generateKeyPairSync, sign as cryptoSign, type KeyObject } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { publicKeyFromHex, verifyInteraction } from './verify.js';

// Discord publishes the RAW 32-byte key as hex; extract it from node's SPKI export (last 32 bytes).
function toDiscordHex(publicKey: KeyObject): string {
  const spki = publicKey.export({ format: 'der', type: 'spki' });
  return spki.subarray(spki.length - 32).toString('hex');
}

function signedRequest(privateKey: KeyObject, timestamp: string, body: string): { signatureHex: string; timestamp: string; rawBody: Buffer } {
  const rawBody = Buffer.from(body);
  const signature = cryptoSign(null, Buffer.concat([Buffer.from(timestamp), rawBody]), privateKey);
  return { signatureHex: signature.toString('hex'), timestamp, rawBody };
}

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const key = publicKeyFromHex(toDiscordHex(publicKey));
const BODY = '{"type":1}';

describe('verifyInteraction', () => {
  it('accepts a request signed with the matching private key', () => {
    expect(verifyInteraction(key, signedRequest(privateKey, '1720000000', BODY))).toBe(true);
  });

  it('rejects a signature from a different key', () => {
    const intruder = generateKeyPairSync('ed25519').privateKey;
    expect(verifyInteraction(key, signedRequest(intruder, '1720000000', BODY))).toBe(false);
  });

  it('rejects when the body or timestamp was tampered with after signing', () => {
    const req = signedRequest(privateKey, '1720000000', BODY);
    expect(verifyInteraction(key, { ...req, rawBody: Buffer.from('{"type":2}') })).toBe(false);
    expect(verifyInteraction(key, { ...req, timestamp: '1720000001' })).toBe(false);
  });

  it('rejects malformed signature headers without throwing', () => {
    const req = signedRequest(privateKey, '1720000000', BODY);
    expect(verifyInteraction(key, { ...req, signatureHex: '' })).toBe(false);
    expect(verifyInteraction(key, { ...req, signatureHex: 'deadbeef' })).toBe(false);
    expect(verifyInteraction(key, { ...req, signatureHex: 'not-hex-at-all' })).toBe(false);
  });
});

describe('publicKeyFromHex', () => {
  it('rejects a key that is not 32 bytes of hex (a config error must fail the boot)', () => {
    expect(() => publicKeyFromHex('abcd')).toThrow(/32 bytes/);
    expect(() => publicKeyFromHex('zz'.repeat(32))).toThrow(/32 bytes/);
  });
});
