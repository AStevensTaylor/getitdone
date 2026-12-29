import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign, X509Certificate, type KeyObject } from "node:crypto";
import { test } from "node:test";
import { NotAttested, verifyDevice } from "../server/attestation.ts";

// Just enough certificate writing to stand in for a phone
const tlv = (tag: number[], ...body: Buffer[]) => {
  const b = Buffer.concat(body);
  const length = b.length < 128 ? [b.length] : [0x82, b.length >> 8, b.length & 255];
  return Buffer.concat([Buffer.from([...tag, ...length]), b]);
};
const seq = (...b: Buffer[]) => tlv([0x30], ...b), set = (...b: Buffer[]) => tlv([0x31], ...b);
const octets = (b: Buffer | string) => tlv([4], Buffer.from(b as string)), int = (n: number) => tlv([2], Buffer.of(n)), en = (n: number) => tlv([10], Buffer.of(n));
const tagged = (n: number, body: Buffer) => tlv(n < 31 ? [0xa0 | n] : [0xbf, 0x80 | (n >> 7), n & 127], body);
const ECDSA = seq(tlv([6], Buffer.from("2a8648ce3d040302", "hex")));
const name = (s: string) => seq(set(seq(tlv([6], Buffer.from("550403", "hex")), tlv([12], Buffer.from(s)))));
const time = (year: number) => tlv([24], Buffer.from(`${year}0101000000Z`));

interface Key { publicKey: KeyObject; privateKey: KeyObject }
const newKey = (): Key => generateKeyPairSync("ec", { namedCurve: "P-256" });
function cert(subject: string, key: Key, issuer: string, issuerKey: Key, extension?: Buffer, until = 2040) {
  const oid = tlv([6], Buffer.from("2b06010401d679020111", "hex"));
  const tbs = seq(tagged(0, int(2)), int(1), ECDSA, name(issuer), seq(time(2020), time(until)), name(subject), key.publicKey.export({ format: "der", type: "spki" }), ...(extension ? [tagged(3, seq(seq(oid, octets(extension))))] : []));
  return seq(tbs, ECDSA, tlv([3], Buffer.of(0), sign("sha256", tbs, issuerKey.privateKey)));
}

const challenge = randomBytes(32), appCert = createHash("sha256").update("cert").digest();
const good = { level: 1, challenge, origin: 0, locked: true, boot: 0, app: "app.example", digest: appCert };
const describe = (o: typeof good) =>
  seq(int(4), en(o.level), int(4), en(o.level), octets(o.challenge), octets(""),
    seq(tagged(709, octets(seq(set(seq(octets(o.app), int(1))), set(octets(o.digest)))))),
    seq(tagged(702, int(o.origin)), tagged(704, seq(octets("k"), tlv([1], Buffer.of(o.locked ? 255 : 0)), en(o.boot), octets("h")))));

const root = newKey(), middle = newKey(), leaf = newKey();
const rootCert = cert("root", root, "root", root);
const roots = [new X509Certificate(rootCert)];
const check = (chain: Buffer[]) => verifyDevice(chain, { challenge, package: "app.example", appCert: appCert.toString("hex"), roots, now: Date.parse("2026-01-01") });
const chain = (over: Partial<typeof good> = {}) => [cert("leaf", leaf, "middle", middle, describe({ ...good, ...over })), cert("middle", middle, "root", root), rootCert];

test("a key made by our app in secure hardware is accepted", () => {
  const { point, level } = check(chain());
  const jwk = leaf.publicKey.export({ format: "jwk" });
  assert.equal(level, "tee");
  assert.equal(point, Buffer.concat([Buffer.of(4), Buffer.from(jwk.x!, "base64url"), Buffer.from(jwk.y!, "base64url")]).toString("base64url"));
  assert.equal(check(chain({ level: 2 })).level, "strongbox");
});

test("anything less is refused, saying why", () => {
  const refused = (c: Buffer[], why: RegExp) => assert.throws(() => check(c), (e) => e instanceof NotAttested && why.test(e.message), String(why));
  refused(chain({ level: 0 }), /secure hardware/);
  refused(chain({ challenge: randomBytes(32) }), /old question/);
  refused(chain({ origin: 2 }), /made in the phone/);
  refused(chain({ locked: false }), /unlocked/);
  refused(chain({ boot: 2 }), /unlocked/);
  refused(chain({ app: "app.other" }), /different app/);
  refused(chain({ digest: randomBytes(32) }), /different app/);
  const [l, m, r] = chain() as [Buffer, Buffer, Buffer];
  refused([l, r], /Google/);
  refused([l, m], /Google/);
  refused([l], /full set/);
  const fake = newKey();
  refused([l, m, cert("root", fake, "root", fake)], /Google/);
  refused([cert("leaf", leaf, "middle", fake, describe(good)), m, r], /Google/);
  refused([l, cert("middle", middle, "root", root, undefined, 2021), r], /run out/);
  refused([cert("leaf", leaf, "middle", middle), m, r], /says nothing/);
  // A real key in the phone can sign a certificate for a made-up one
  const madeUp = newKey();
  refused([cert("fake", madeUp, "leaf", leaf, describe(good)), l, m, r], /wrong place/);
  refused([Buffer.from("nonsense"), m, r], /can't be read/);
});
