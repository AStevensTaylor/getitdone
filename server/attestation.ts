// Whether a signing key really lives in a phone's secure hardware, and was made by our Android app. The hardware signs a
// statement about each key, vouched for by a chain of certificates that ends at Google. See
// https://developer.android.com/privacy-and-security/security-key-attestation

import { X509Certificate } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** From https://android.googleapis.com/attestation/root */
const ROOTS = (JSON.parse(readFileSync(join(import.meta.dirname, "android-roots.json"), "utf8")) as string[]).map((pem) => new X509Certificate(pem));
const EXTENSION = "1.3.6.1.4.1.11129.2.1.17";

export interface DeviceKey {
  /** The public key: a raw P-256 point, base64url. */
  point: string;
  level: "strongbox" | "tee";
}
export class NotAttested extends Error {}

interface Node {
  /** The tag number, without the class. */
  tag: number;
  constructed: boolean;
  body: Buffer;
}

/** Read DER, the format certificates are written in, one level deep. */
function read(der: Buffer): Node[] {
  const nodes: Node[] = [];
  let at = 0;
  const byte = () => {
    const b = der[at++];
    if (b === undefined) throw new NotAttested("The certificate is cut short.");
    return b;
  };
  while (at < der.length) {
    const first = byte();
    let tag = first & 0x1f;
    if (tag === 0x1f) {
      tag = 0;
      for (let b = 0x80; b & 0x80; ) tag = tag * 128 + ((b = byte()) & 0x7f);
    }
    let length = byte();
    if (length & 0x80) {
      const size = length & 0x7f;
      if (size === 0 || size > 4) throw new NotAttested("The certificate can't be read.");
      length = 0;
      for (let i = 0; i < size; i++) length = length * 256 + byte();
    }
    if (at + length > der.length) throw new NotAttested("The certificate is cut short.");
    nodes.push({ tag, constructed: (first & 0x20) !== 0, body: der.subarray(at, at + length) });
    at += length;
  }
  return nodes;
}
function part(nodes: Node[], index: number): Node {
  const n = nodes[index];
  if (!n) throw new NotAttested("The certificate is missing a part.");
  return n;
}
const number = (n: Node) => (n.body.length ? n.body.readIntBE(0, Math.min(6, n.body.length)) : 0);

function oid(body: Buffer): string {
  const parts: number[] = [];
  let value = 0;
  for (const b of body) {
    value = value * 128 + (b & 0x7f);
    if (b & 0x80) continue;
    if (parts.length === 0) parts.push(Math.min(2, Math.floor(value / 40)), value - Math.min(2, Math.floor(value / 40)) * 40);
    else parts.push(value);
    value = 0;
  }
  return parts.join(".");
}

/** The statement about the key, from its certificate. */
function statement(cert: X509Certificate): Node[] | null {
  const tbs = read(part(read(part(read(cert.raw), 0).body), 0).body);
  // Extensions are the last field, tagged 3
  const extensions = tbs.findLast((n) => n.tag === 3 && n.constructed);
  if (!extensions) return null;
  for (const e of read(part(read(extensions.body), 0).body)) {
    const fields = read(e.body);
    if (oid(part(fields, 0).body) === EXTENSION) return read(part(read(part(fields, fields.length - 1).body), 0).body);
  }
  return null;
}

/** Fields in a list of authorisations are tagged by number. */
const find = (list: Node, tag: number) => read(list.body).find((n) => n.tag === tag);
const ORIGIN = 702, ROOT_OF_TRUST = 704, APPLICATION = 709;

export interface Expected {
  challenge: Buffer;
  package: string;
  /** SHA-256 of the certificate the app was signed with, in hex. */
  appCert: string;
  now?: number;
  roots?: X509Certificate[];
}

/** Check a key's certificates, the key's own first. Throws NotAttested, saying why. */
export function verifyDevice(chain: Buffer[], { challenge, package: name, appCert, now = Date.now(), roots = ROOTS }: Expected): DeviceKey {
  let certs: X509Certificate[];
  try {
    certs = chain.map((c) => new X509Certificate(c));
  } catch {
    throw new NotAttested("The certificates can't be read.");
  }
  const [leaf] = certs;
  if (!leaf || certs.length < 2 || certs.length > 10) throw new NotAttested("The phone didn't send a full set of certificates.");
  for (const [i, cert] of certs.entries()) {
    const issuer = certs[i + 1];
    if (issuer ? !cert.checkIssued(issuer) || !cert.verify(issuer.publicKey) : !roots.some((r) => r.publicKey.equals(cert.publicKey) && cert.verify(r.publicKey))) {
      throw new NotAttested("The phone's certificates don't lead back to Google.");
    }
    // Older phones have certificates with odd dates, but one that has run out is no good
    if (Date.parse(cert.validTo) < now) throw new NotAttested("One of the phone's certificates has run out.");
  }
  // The statement counts only in the certificate the hardware issued last. One further up would vouch for a key that then signed anything.
  if (certs.slice(1).some((c) => statement(c))) throw new NotAttested("The phone's certificates are in the wrong place.");
  const s = statement(leaf);
  if (!s) throw new NotAttested("The phone's certificate says nothing about the key.");

  const level = number(part(s, 1));
  if ((level !== 1 && level !== 2) || number(part(s, 3)) < 1) throw new NotAttested("The key isn't kept in secure hardware.");
  if (!part(s, 4).body.equals(challenge)) throw new NotAttested("The phone answered an old question. Try again.");
  const software = part(s, 6), hardware = part(s, 7);

  const origin = find(hardware, ORIGIN);
  if (!origin || number(part(read(origin.body), 0)) !== 0) throw new NotAttested("The key wasn't made in the phone.");
  const root = find(hardware, ROOT_OF_TRUST);
  const boot = root && read(part(read(root.body), 0).body);
  if (!boot || part(boot, 1).body[0] === 0 || number(part(boot, 2)) !== 0) throw new NotAttested("The phone's system has been unlocked or changed.");

  const application = find(software, APPLICATION);
  const app = application && read(part(read(part(read(application.body), 0).body), 0).body);
  if (!app) throw new NotAttested("The phone didn't say which app made the key.");
  const packages = read(part(app, 0).body).map((p) => part(read(p.body), 0).body.toString());
  const certificates = read(part(app, 1).body).map((c) => c.body.toString("hex"));
  if (packages.length !== 1 || packages[0] !== name || certificates.length !== 1 || certificates[0] !== appCert) throw new NotAttested("The key was made by a different app.");

  const jwk = leaf.publicKey.asymmetricKeyType === "ec" ? leaf.publicKey.export({ format: "jwk" }) : {};
  if (jwk.crv !== "P-256") throw new NotAttested("The key is of the wrong kind.");
  const point = Buffer.concat([Buffer.of(4), Buffer.from(String(jwk.x), "base64url"), Buffer.from(String(jwk.y), "base64url")]);
  return { point: point.toString("base64url"), level: level === 2 ? "strongbox" : "tee" };
}
