// Ed25519 verification of Discord interaction requests (ADR 0014 D2). Discord signs every webhook
// delivery — signature over `timestamp + raw body` against the application's public key — and an
// endpoint MUST reject bad signatures or Discord refuses to register it. node:crypto has Ed25519
// built in, so verification needs no third-party dependency. Deterministic (no I/O), so it lives in
// the coverage gate; the host feeds it the exact raw bytes it read off the wire.

import { createPublicKey, verify as cryptoVerify, type KeyObject } from 'node:crypto';

// SPKI/DER wrapper for a raw Ed25519 public key (RFC 8410): node:crypto cannot ingest the raw 32
// bytes Discord publishes, but raw-key-prefixed-with-this IS a valid DER document.
const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');
const RAW_PUBLIC_KEY_BYTES = 32;
const SIGNATURE_BYTES = 64;

// Build the verification key once at boot from the hex string in the Developer Portal. Throws on a
// malformed key: that is a configuration error and the host must fail its boot, not serve unverified.
export function publicKeyFromHex(publicKeyHex: string): KeyObject {
  const raw = Buffer.from(publicKeyHex, 'hex');
  if (raw.length !== RAW_PUBLIC_KEY_BYTES) {
    throw new Error(`comms-discord: Discord public key must be ${RAW_PUBLIC_KEY_BYTES} bytes of hex`);
  }
  return createPublicKey({ key: Buffer.concat([SPKI_ED25519_PREFIX, raw]), format: 'der', type: 'spki' });
}

export interface SignedRequest {
  readonly signatureHex: string; // the X-Signature-Ed25519 header
  readonly timestamp: string; // the X-Signature-Timestamp header
  readonly rawBody: Buffer; // the EXACT bytes read off the wire (re-serialized JSON breaks the signature)
}

export function verifyInteraction(key: KeyObject, req: SignedRequest): boolean {
  const signature = Buffer.from(req.signatureHex, 'hex');
  // A wrong-length signature (absent, truncated, or non-hex garbage) can never verify; reject it
  // before crypto so malformed headers are a clean `false`, not an exception.
  if (signature.length !== SIGNATURE_BYTES) return false;
  const signed = Buffer.concat([Buffer.from(req.timestamp), req.rawBody]);
  return cryptoVerify(null, signed, key, signature);
}
