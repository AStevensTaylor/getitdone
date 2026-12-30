// Where a photo came from, signed by the device that sent it. Each device has a key pair whose private half can't be
// read out of the browser. It signs the photo together with its source, its time and the task it's for, at the moment
// it's taken or picked. So a photo can't be swapped, relabelled or moved to another task afterwards, even one that sat
// on an offline phone for a day. It proves what the app on that device recorded, not that nobody tampered with the app.

import { createHash, createPublicKey, verify } from "node:crypto";

/** "camera": taken in the app. "screenshot" and "existing": picked from the device. */
export const SOURCES = ["camera", "screenshot", "existing"] as const;
export type Source = (typeof SOURCES)[number];

export interface Signature {
  source: Source;
  /** When it was taken or picked, in ms, as the device's clock had it. */
  at: string;
  /** The API path it was sent to, which names the task and what the photo is for. */
  path: string;
  /** The device's public key: a raw P-256 point, base64url. */
  device: string;
  /** Raw r and s, base64url. */
  signature: string;
}

export function isSigned(s: Signature, photo: Uint8Array): boolean {
  const hash = createHash("sha256").update(photo).digest("hex");
  return fits(["getitdone-photo-v1", s.source, s.at, s.path, hash], s);
}

/** The same for proof that isn't a photo: what kind it is and its value (see proof.ts), when, and the path that names the task. */
export function isSignedProof(p: { kind: string; value: string } & Omit<Signature, "source">): boolean {
  return fits(["getitdone-proof-v1", p.kind, p.value, p.at, p.path], p);
}

function fits(lines: string[], s: { device: string; signature: string }): boolean {
  const point = Buffer.from(s.device, "base64url");
  if (point.length !== 65 || point[0] !== 4) return false;
  const message = lines.join("\n");
  try {
    const x = point.subarray(1, 33).toString("base64url");
    const y = point.subarray(33).toString("base64url");
    const key = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x, y } });
    return verify("sha256", Buffer.from(message), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(s.signature, "base64url"));
  } catch {
    return false;
  }
}
