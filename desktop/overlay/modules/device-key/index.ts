// Signs photos with a key that's kept with the app's other files. A phone keeps it in secure hardware and can prove
// that; this can't, so the server never labels these as verified.

import { p256 } from "@noble/curves/nist.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { fromBase64, toBase64, toBase64Url, utf8 } from "../../bytes";
import { files, randomBytes, store } from "../../host";

function key(): Uint8Array {
  const kept = store.get("deviceKey");
  if (kept) return fromBase64(kept);
  const made = p256.keygen(randomBytes(48)).secretKey;
  store.set("deviceKey", toBase64(made));
  return made;
}
function sign(lines: string[]): { device: string; signature: string } {
  const secret = key();
  return { device: toBase64Url(p256.getPublicKey(secret, false)), signature: toBase64Url(p256.sign(utf8.encode(lines.join("\n")), secret, { lowS: false })) };
}

export default {
  attest: (_challenge: string): Promise<string[]> => Promise.reject(new Error("Only phones can be verified.")),
  /** See server/signature.ts, which checks these. */
  signPhoto: async (uri: string, source: string, at: string, path: string) => sign(["getitdone-photo-v1", source, at, path, bytesToHex(sha256(fromBase64(await files.read(uri))))]),
  signProof: async (kind: string, value: string, at: string, path: string) => sign(["getitdone-proof-v1", kind, value, at, path]),
};
