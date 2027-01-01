// The HTTP side: the API and the app's own files.

import { createHash, randomBytes } from "node:crypto";
import { createReadStream, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import { Busy } from "./busy.ts";
import { AGENT_LOGIN, AgentBody } from "./agents.ts";
import type { Checker } from "./checker.ts";
import { ExtraInput, type Tag } from "./extras.ts";
import { identify, type AuthMode } from "./identity.ts";
import { isPushEndpoint, type Notifier, type Push } from "./notify.ts";
import { isSigned, isSignedProof, SOURCES, type Signature, type Source } from "./signature.ts";
import { NotAttested, verifyDevice } from "./attestation.ts";
import { MapUnavailable, type Maps } from "./map.ts";
import { CheckInBody, metresBetween, notThere, PlaceBody, type Place } from "./place.ts";
import { partnerChange, trustedView } from "./partners.ts";
import { forPartner, forTurn, nextTurn, peopleFor, PeopleProblem } from "./people.ts";
import { NowBody, whatNow } from "./now.ts";
import { ReasonField } from "./review.ts";
import { APP_PROOFS, evidenceOf, isAppProof, judge, lacks, NEEDS_PHONE, ProveBody, TagBody, TimerBody } from "./proof.ts";
import { isTimeZone, REPEATS } from "./schedule.ts";
import { SIZES } from "./stats.ts";
import { Settings } from "./settings.ts";
import { BuyBody, HideBody, ReturnBody, RewardBody, SAVER, type Purchase, type Reward } from "./shop.ts";
import { isPhotoProof, PROOFS, type MediaType, type PhotoKind, type Store, type Task, type TaskInput, type TaskView, type User } from "./store.ts";
import { NoAnswer, VisionUnavailable, type Vision } from "./vision.ts";

const MB = 1024 * 1024;
const MAX_PHOTO = 12 * MB;

/** How long unlocking takes. Long enough that putting a task off can't be a spur-of-the-moment thing. */
const UNLOCK_MS = 24 * 3_600_000;

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const TaskBody = z
  .object({
    /** Chosen by the device, so work done offline can refer to a task the server hasn't seen. */
    id: z.uuid().optional(),
    title: z.string().trim().min(1, "What needs doing?").max(120),
    notes: z.string().trim().max(1000).default(""),
    due: z.iso.datetime({ offset: true }).transform((d) => new Date(d).toISOString()).nullable().default(null),
    proof: z.enum(PROOFS).default("none"),
    standard: z.string().trim().max(500).default(""),
    repeat: z.enum(REPEATS).nullable().default(null),
    size: z.enum(SIZES).optional(),
    timeZone: z.string().refine(isTimeZone, "Unknown time zone"),
    ownerId: z.string().optional(),
    /** One of the person's saved places, or the one the task has. */
    placeId: z.string().nullable().default(null),
    /** The same for a tag. Left out by an app that doesn't know them: the one the task has. */
    tagId: z.string().nullable().optional(),
    ...ExtraInput.shape,
    steps: z
      .array(z.object({ id: z.uuid().optional(), title: z.string().trim().min(1).max(200), needsPhoto: z.boolean().default(false), fromPhoto: z.boolean().default(false) }))
      .max(50, "That's too many steps.")
      .optional(),
  })
  .refine((t) => t.proof !== "place" || t.placeId, "Pick where to be.")
  .refine((t) => !t.repeat || t.due, "A repeating task needs a due time");
const SuggestBody = z.object({ title: z.string().trim().min(1, "What needs doing?").max(120), notes: z.string().trim().max(1000).default("") });
const PlanBody = z
  .object({
    description: z.string().trim().max(2000),
    timeZone: z.string().refine(isTimeZone, "Unknown time zone"),
    /** How it looks now, in base64. Only used for planning: the device sends it again as the task's before photo. */
    photo: z.base64().nullable().default(null),
    /** When they're busy, from their phone's calendar. */
    busy: Busy,
    /** The newer kinds of proof this app can show. */
    proofs: z.array(z.enum(APP_PROOFS)).default([]),
  })
  .refine((p) => p.description || p.photo, "What needs doing?");
const SnoozeBody = z.object({ until: z.iso.datetime({ offset: true }).transform((d) => new Date(d).toISOString()), reason: ReasonField });
/** Names the request it answers, as that may have been withdrawn and made anew while the partner was offline. */
const AnswerBody = z.object({ asked: z.string() });
const TickBody = z.object({ done: z.boolean() });
const SubscribeBody = z.object({
  endpoint: z.string().max(2000).refine(isPushEndpoint, "This browser's push service isn't supported."),
  keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }),
});
const UnsubscribeBody = z.object({ endpoint: z.string().max(2000) });

const ROOT = join(import.meta.dirname, "..");
const FILES: Record<string, [path: string, type: string]> = {
  "/": ["public/index.html", "text/html; charset=utf-8"],
  "/app.js": ["public/app.js", "text/javascript; charset=utf-8"],
  "/snooze.js": ["public/snooze.js", "text/javascript; charset=utf-8"],
  "/review.js": ["public/review.js", "text/javascript; charset=utf-8"],
  "/links.js": ["public/links.js", "text/javascript; charset=utf-8"],
  "/style.css": ["public/style.css", "text/css; charset=utf-8"],
  "/manifest.webmanifest": ["public/manifest.webmanifest", "application/manifest+json"],
  "/choose.js": ["public/choose.js", "text/javascript; charset=utf-8"],
  "/now.js": ["public/now.js", "text/javascript; charset=utf-8"],
  "/calendar.js": ["public/calendar.js", "text/javascript; charset=utf-8"],
  "/outbox.js": ["public/outbox.js", "text/javascript; charset=utf-8"],
  "/rewards.js": ["public/rewards.js", "text/javascript; charset=utf-8"],
  "/people.js": ["public/people.js", "text/javascript; charset=utf-8"],
  "/proofs.js": ["public/proofs.js", "text/javascript; charset=utf-8"],
  "/sw.js": ["public/sw.js", "text/javascript; charset=utf-8"],
  "/map.html": ["public/map.html", "text/html; charset=utf-8"],
  "/map.css": ["public/map.css", "text/css; charset=utf-8"],
  "/map.js": ["public/map.js", "text/javascript; charset=utf-8"],
  "/leaflet.js": ["node_modules/leaflet/dist/leaflet.js", "text/javascript; charset=utf-8"],
  "/leaflet.css": ["node_modules/leaflet/dist/leaflet.css", "text/css; charset=utf-8"],
  "/icon.svg": ["assets/icon.svg", "image/svg+xml"],
  "/icon-192.png": ["assets/icon-192.png", "image/png"],
  "/icon-512.png": ["assets/icon-512.png", "image/png"],
  "/icon-notification.png": ["assets/icon-notification.png", "image/png"],
};

async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, "That's too big.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson<T extends z.ZodType>(req: IncomingMessage, schema: T, limit = 64 * 1024): Promise<z.infer<T>> {
  let data: unknown;
  try {
    data = JSON.parse((await readBody(req, limit)).toString("utf8"));
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, "That isn't valid JSON.");
  }
  const r = schema.safeParse(data);
  if (!r.success) throw new HttpError(400, r.error.issues[0]?.message ?? "Invalid request.");
  return r.data;
}

/** When the person did this. A device that was offline sends it along later. */
function actionTime(req: IncomingMessage): number {
  const at = Number(req.headers["x-at"]);
  const now = Date.now();
  return at > now - 60 * 24 * 3_600_000 && at < now ? at : now;
}

/** The signature a photo came with. None is allowed, and leaves its source unknown. A wrong one isn't. */
function readSignature(req: IncomingMessage, path: string, photo: Buffer): Signature | null {
  const header = (name: string) => String(req.headers[name] ?? "");
  const source = header("x-source") as Source;
  if (!source) return null;
  const s: Signature = { source, at: header("x-at"), path, device: header("x-device"), signature: header("x-signature") };
  if (!SOURCES.includes(source) || !isSigned(s, photo)) throw new HttpError(400, "This photo's signature doesn't match it.");
  return s;
}

/** The hash of a file, worked out again only when it changes. */
const hashes = new Map<string, { of: string; hash: Promise<string> }>();
function hashOf(path: string, { mtimeMs, size }: { mtimeMs: number; size: number }): Promise<string> {
  const of = `${mtimeMs} ${size}`;
  const known = hashes.get(path);
  if (known?.of === of) return known.hash;
  const sha = createHash("sha256");
  const hash = pipeline(createReadStream(path), sha).then(() => sha.digest("hex"));
  hashes.set(path, { of, hash });
  hash.catch(() => hashes.delete(path));
  return hash;
}

/** The type a photo really is, from its first bytes. */
function sniff(b: Buffer): MediaType | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

export interface AppOptions {
  store: Store;
  checker: Checker;
  vision: Vision;
  notifier: Notifier;
  push: Push;
  maps: Maps;
  auth: AuthMode;
  /** SHA-256 of the certificate the Android app is signed with, in hex. Without it, no phone counts as verified. */
  appCert?: string | undefined;
  /** Where the Android app's APK is, for people to install from the settings. It needn't be there. */
  apk?: string | undefined;
}
const ANDROID_PACKAGE = "app.getitdone";
const DeviceBody = z.object({ chain: z.array(z.base64().max(10_000)).max(10) });

export function createApp({ store, checker, vision, notifier, push, maps, auth, appCert, apk }: AppOptions): Server {
  /** What each person's phone was last asked to put in its proof, so that an old one can't be used again. */
  const challenges = new Map<string, { value: Buffer; until: number }>();

  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
  };

  /** Its id is what a tap proves, so whoever else is to do that doesn't get to know it beforehand. */
  const hideTag = (me: User, t: TaskView): Tag | null => t.tag && (t.creatorId === me.id ? t.tag : { id: "", name: t.tag.name });

  const list = (me: User) => {
    // Whoever gets a task learns the name of the place, but not where someone else's home is
    const withLimit = (t: TaskView) => ({ ...t, latestDue: store.latestDue(t), upcoming: store.upcoming(t), points: t.status === "done" ? store.pointsOf(t.id) : 0, run: t.seriesId ? store.runOf(t.seriesId, t.ownerId) : 0, place: t.place && (t.creatorId === me.id ? t.place : { id: t.place.id, name: t.place.name }), tag: hideTag(me, t) });
    return { me: me.id, ...store.names(), settings: store.settings(me.id), places: store.places(me.id), tags: store.tags(me.id), open: store.open(me.id).map(withLimit), given: store.given(me.id).map(withLimit), counting: store.partnered(me.id).map(forPartner), trustedBy: store.partners.trustedBy(me.id), partnerAsks: store.partners.waiting(me.id), partnerAsked: store.partners.asked(me.id), turns: store.othersTurns(me.id).map(forTurn), closed: store.closed(me.id, 50).map(withLimit), problem: checker.problem, balance: store.shop.balance(me.id), toGive: store.shop.toGive(me.id).length, news: store.news(me.id) };
  };

  /** Whether this person sets up someone else's shop with them. */
  const managesShop = (me: User, ownerId: string) => {
    const { partnerId, partnerShop } = store.settings(ownerId);
    return partnerShop && partnerId === me.id;
  };
  /** Someone's own reward, which their partner may change. One they offer to another is between those two. */
  const isManaged = (me: User, r: Reward) => r.ownerId === r.buyerId && managesShop(me, r.ownerId);
  /** A reward this person offers, can buy or helps to set up. To anyone else it doesn't exist. */
  const anyReward = (me: User, id: string): Reward => {
    const reward = store.shop.reward(id);
    if (!reward || (reward.ownerId !== me.id && reward.buyerId !== me.id && !isManaged(me, reward))) throw new HttpError(404, "That reward is gone.");
    return reward;
  };
  const ownReward = (me: User, id: string): Reward => {
    const reward = anyReward(me, id);
    if (reward.ownerId !== me.id && !isManaged(me, reward)) throw new HttpError(403, "Only the person who offers this can change it.");
    return reward;
  };
  const anyPurchase = (me: User, id: string): Purchase => {
    const purchase = store.shop.purchase(id);
    if (!purchase || (purchase.userId !== me.id && purchase.giverId !== me.id)) throw new HttpError(404, "That purchase is gone.");
    return purchase;
  };

  /** A task this person has a part in. To anyone else it doesn't exist. */
  const anyTask = (me: User, id: string): Task => {
    const task = store.get(id);
    if (!task || (task.ownerId !== me.id && task.creatorId !== me.id)) throw new HttpError(404, "That task is gone.");
    return task;
  };
  /**
   * The task that a change made at that time is about. When a repeating one has run out since, on a device that was
   * offline, that's the run that took its place: the change was meant for the ones to come too.
   */
  const currentRun = (me: User, id: string, at: number): Task => {
    const task = anyTask(me, id);
    const next = task.status === "missed" && task.seriesId && store.wasOpen(task, at) ? store.openRun(task.seriesId) : null;
    return next ? anyTask(me, next.id) : task;
  };
  const openTask = (me: User, id: string, at = Date.now()): Task => {
    const task = currentRun(me, id, at);
    if (task.status !== "open") throw new HttpError(409, "That task is already closed.");
    return task;
  };
  /** A task that is this person's to do and was open then: it may have run out before their device was back online. */
  const myTask = (me: User, id: string, at = Date.now()): Task => {
    const task = anyTask(me, id);
    if (!store.wasOpen(task, at)) throw new HttpError(409, "That task is already closed.");
    if (task.ownerId !== me.id) throw new HttpError(403, "This is someone else's to do.");
    return task;
  };
  /** One that can be worked on now. A repeating one waits for the due time of the one before. */
  const startedTask = (me: User, id: string, at: number): Task => {
    const task = myTask(me, id, at);
    if (task.opensAt && Date.parse(task.opensAt) > at) throw new HttpError(409, "It's too early for this one.");
    return task;
  };

  const checkUnlocked = (task: Task) => {
    if (task.locked) throw new HttpError(409, "This task is locked.");
  };

  /** A task can only be put off so far. Taking its due time away would be putting it off for good. */
  const checkDue = (task: Task, due: string | null) => {
    if (due === task.due || !task.firstDue || task.maxSnooze === null) return;
    if (due === null || Date.parse(due) > Math.max(Date.parse(task.firstDue) + task.maxSnooze * 3_600_000, Date.parse(task.due ?? task.firstDue))) {
      throw new HttpError(409, task.maxSnooze ? "This task can't be put off that long." : "This task can't be put off.");
    }
  };

  /** The place a request means. A task keeps the one it has, even if that was removed from the list since. */
  const findPlace = (me: User, { proof, placeId }: { proof: string; placeId: string | null }, task?: Task): Place | null => {
    if (proof !== "place") return null;
    const place = task?.place?.id === placeId ? task.place : store.places(me.id).find((p) => p.id === placeId);
    if (!place) throw new HttpError(409, "That place is gone. Pick another.");
    return place;
  };

  /** The tag a request means, as for places. */
  const findTag = (me: User, input: { proof: string; tagId?: string | null | undefined }, task?: Task): Tag | null => {
    if (input.proof !== "tag") return null;
    const id = input.tagId === undefined ? task?.tag?.id : input.tagId;
    if (!id) throw new HttpError(400, "Pick a tag to tap.");
    const tag = task?.tag?.id === id ? task.tag : store.tags(me.id).find((t) => t.id === id);
    if (!tag) throw new HttpError(409, "That tag is gone. Pick another.");
    return tag;
  };
  /** A goal or length that was left out is the one the task has. */
  const checkComplete = (input: Pick<TaskInput, "proof" | "goal" | "minutes">, task?: Task) => {
    const problem = lacks({ proof: input.proof, goal: input.goal === undefined ? task?.goal : input.goal, minutes: input.minutes === undefined ? task?.minutes : input.minutes });
    if (problem) throw new HttpError(400, problem);
  };

  const checkPerson = (id: string | undefined) => {
    if (id === undefined) return;
    if (!store.user(id)) throw new HttpError(400, "That person hasn't used the app yet.");
    if (store.names().former.some((p) => p.id === id)) throw new HttpError(400, "That agent has been disconnected. Pick someone else.");
  };

  const checkPeople = (input: TaskInput) => [input.ownerId, input.partnerId ?? undefined, ...(input.rotation ?? [])].forEach(checkPerson);

  /** Save someone's settings, and tell their partner what those let them do that they couldn't before. */
  const setPartner = (userId: string, settings: Settings) => {
    const before = store.settings(userId), { partnerId } = settings;
    store.saveSettings(userId, settings);
    const newly = (what: "partnerTrusted" | "partnerShop") => partnerId && settings[what] && !(before[what] && before.partnerId === partnerId);
    if (newly("partnerTrusted")) void notifier.trusted(partnerId!, userId);
    if (newly("partnerShop")) void notifier.sharedShop(partnerId!, userId);
  };

  /** A task this person is the partner for, or its open run if that one has closed since. */
  const partnerTask = (me: User, id: string): Task => {
    const found = store.get(id);
    const task = found && found.status !== "open" && found.seriesId ? store.openRun(found.seriesId) : found;
    if (task?.partnerId !== me.id) throw new HttpError(404, "That task is gone.");
    if (task.status !== "open") throw new HttpError(409, "That task is already closed.");
    return task;
  };

  type Commit = (fn: () => void) => void;

  async function addPhoto(req: IncomingMessage, me: User, commit: Commit, id: string, kind: PhotoKind, stepId: string | null = null): Promise<void> {
    const at = actionTime(req);
    const allowed = () => {
      const task = startedTask(me, id, at);
      const { before, after, steps } = store.view(task);
      if (kind === "step") {
        const step = steps.find((s) => s.id === stepId);
        if (!step) throw new HttpError(404, "That step is gone.");
        if (!step.needsPhoto || step.done) throw new HttpError(409, "That step doesn't need a photo.");
        if (task.proof === "before_after" && !before) throw new HttpError(409, "Take the before photo first.");
        if (step.photo && !step.photo.check) throw new HttpError(409, "That step's photo is still being checked.");
        return;
      }
      if (!isPhotoProof(task.proof)) throw new HttpError(409, "This task doesn't need a photo.");
      if (kind === "before") {
        if (task.proof !== "before_after") throw new HttpError(409, "This task doesn't need a before photo.");
        if (after) throw new HttpError(409, "You've already sent a finished photo.");
      } else {
        if (task.proof === "before_after" && !before) throw new HttpError(409, "Take the before photo first.");
        // A step's photo needn't have passed yet: the model may be off, or it may have failed while this one was on its
        // way from a device that was offline. The task isn't finished until it has.
        if (steps.some((s) => s.needsPhoto && !s.done && !s.photo)) throw new HttpError(409, "Some steps still need a photo.");
        if (after && !after.check) throw new HttpError(409, "Your last photo is still being checked.");
      }
    };
    allowed();
    const bytes = await readBody(req, MAX_PHOTO);
    const type = sniff(bytes);
    if (!type) throw new HttpError(415, "That isn't a JPEG, PNG or WebP photo.");
    const path = `tasks/${id}/${stepId ? `steps/${stepId}/photo` : `photos/${kind}`}`;
    const signature = readSignature(req, path, bytes);
    if (anyTask(me, id).cameraOnly && signature?.source !== "camera") throw new HttpError(409, "This task only takes photos taken in the app.");
    commit(() => {
      // Again: the task may have changed while the photo was uploading
      allowed();
      store.addPhoto(id, kind, type, bytes, stepId, at, signature, signature !== null && store.hasDevice(me.id, signature.device));
    });
    void checker.run();
  }

  /**
   * An edit made to a run that has since been missed, as an edit of the next one: that has its own due time, and its own
   * copies of the steps.
   */
  const forRun = (input: TaskInput, was: Task, run: Task): TaskInput => {
    if (was.id === run.id) return input;
    const steps = input.steps?.flatMap((s) => {
      const old = was.steps.find((o) => o.id === s.id);
      if (!old) return [s];
      return old.fromPhoto ? [] : [{ ...s, id: run.steps.find((r) => r.title === old.title)?.id }];
    });
    return { ...input, due: input.due === was.due ? run.due : input.due, ...(steps ? { steps } : {}) };
  };

  async function breakDown(me: User, commit: Commit, id: string): Promise<void> {
    const task = myTask(me, id);
    // Replacing the steps would be a way round what was asked for
    const fixed = task.locked || task.creatorId !== me.id;
    if (fixed && task.steps.some((s) => !s.done)) throw new HttpError(409, "These steps can't be replaced. Finish them first.");
    const { before, after } = store.view(task);
    // The newest photo that shows work to do: a finished photo that failed, or else a usable before photo
    const shown = !isPhotoProof(task.proof) ? null : after?.check?.verdict === "fail" ? after : task.proof === "before_after" && before?.check?.verdict !== "fail" ? before : null;
    const photo = shown && store.photo(shown.id);
    let steps = await vision.breakDown(task, photo, task.steps.filter((s) => s.done).map((s) => s.title), store.settings(me.id));
    // They can't edit the task, so a photo step that doesn't work out would leave them stuck
    if (fixed) steps = steps.map((s) => ({ ...s, needsPhoto: false }));
    commit(() => {
      if (!store.planSteps(id, steps, photo !== null)) throw new HttpError(409, "That task is already closed.");
    });
  }

  async function api(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const method = req.method ?? "GET";
    // Whoever sends a token is who it says, whichever device it comes from. Pages elsewhere can't know one
    const token = /^Bearer\b(.*)$/i.exec(req.headers.authorization ?? "")?.[1];
    const agent = token === undefined ? null : store.agents.userOf(token.trim());
    if (token !== undefined && !agent) throw new HttpError(401, "This access token isn't valid. It may have been disconnected.");
    // Browsers won't let another site send this header, so a page elsewhere can't act on the app
    if (!agent && method !== "GET" && req.headers["x-getitdone"] !== "1") throw new HttpError(403, "Missing the app's header.");
    store.sweep();
    // Before anyone can delete a run that was just missed
    void notifier.news();
    const who = agent ? null : identify(req, auth);
    if (!who && !agent) throw new HttpError(401, auth === "tailscale" ? "Open the app at its Tailscale address, from a device signed in to Tailscale." : "Open the app at http://localhost.");
    const me = who ? store.signIn(who.login, who.name) : store.user(agent!)!;

    // Made by someone else, who used this device before
    const by = req.headers["x-me"];
    if (by !== undefined && by !== me.id) throw new HttpError(401, "This change is from someone else.");

    const zone = req.headers["x-time-zone"];
    // Where a script runs says nothing about where the person it acts for is
    const moves = !agent || me.login.startsWith(AGENT_LOGIN);
    if (moves && isTimeZone(zone)) store.setTimeZone(me.id, zone);

    // A device that never heard back sends the same change again
    const op = typeof req.headers["x-op"] === "string" && req.headers["x-op"].length <= 64 ? req.headers["x-op"] : null;
    if (op !== null && store.hasOp(op, me.id)) return json(res, 200, list(me));
    /** An agent may be disconnected, or get a new token, while its request is still coming in. */
    const checkAgent = () => {
      if (agent && store.agents.userOf(token!.trim()) !== agent) throw new HttpError(401, "This access token was disconnected.");
    };
    const commit: Commit = (fn) => store.once(op, me.id, () => {
      checkAgent();
      fn();
    });

    const at = actionTime(req);
    const [, , first, id, action, sub, last] = path.split("/");
    const route = `${method} ${first}${id ? "/:id" : ""}${action ? `/${action}` : ""}`;

    if (first === "photos" && id && !action && method === "GET") {
      const photo = store.photo(id);
      if (!photo) throw new HttpError(404, "That photo is gone.");
      anyTask(me, photo.taskId);
      res.writeHead(200, { "content-type": photo.mediaType, "cache-control": "private, max-age=3600" }).end(photo.bytes);
      return;
    }

    if (first === "tiles" && method === "GET") {
      const [z, x, y] = [id, action, sub].map((n) => (/^\d{1,6}$/.test(n ?? "") ? Number(n) : NaN)) as [number, number, number];
      if (!(z <= 19 && x < 2 ** z && y < 2 ** z)) throw new HttpError(404, "Not found.");
      const png = await maps.tile(z, x, y);
      res.writeHead(200, { "content-type": "image/png", "cache-control": "private, max-age=604800" }).end(png);
      return;
    }

    switch (route) {
      case "GET tasks":
        break;
      case "POST tasks": {
        const input = await readJson(req, TaskBody);
        checkPeople(input);
        checkComplete(input);
        // An app from before it sent this with everything
        if (moves && !zone) store.setTimeZone(me.id, input.timeZone);
        commit(() => {
          if (input.id && store.get(input.id)) throw new HttpError(409, "That task has been added already.");
          void notifier.given(store.add({ ...input, ...peopleFor(input, me.id, null, store.settings(me.id).partnerId), place: findPlace(me, input), tag: findTag(me, input) }, me.id));
        });
        break;
      }
      case "PUT tasks/:id": {
        const input = await readJson(req, TaskBody);
        checkPeople(input);
        commit(() => {
          const before = openTask(me, id!, at);
          if (before.creatorId !== me.id) throw new HttpError(403, "Only the person who gave this task can change it.");
          checkUnlocked(before);
          const people = peopleFor(input, me.id, before, null);
          const moved = people.ownerId !== before.ownerId;
          // Photos stay between the two people they were taken for
          if (moved && store.hasPhotos(before.id)) throw new HttpError(409, "This task has photos already, so it can't move to someone else.");
          const change = forRun({ ...input, ...people, place: findPlace(me, input, before), tag: findTag(me, input, before) }, anyTask(me, id!), before);
          checkDue(before, change.due);
          checkComplete(input, before);
          const task = store.edit(before.id, change);
          if (!task) throw new HttpError(409, "That task is already closed.");
          // Judge the finished photo again by what the task says now
          const { after } = store.view(task);
          if (after?.check && (before.title !== task.title || before.notes !== task.notes || before.standard !== task.standard || before.proof !== task.proof)) store.clearChecks(after.id);
          // The step that held it up may be gone
          checker.settle(task.id);
          if (moved) void notifier.given(task);
          notifier.timer(task);
        });
        void checker.run();
        break;
      }
      case "DELETE tasks/:id": {
        commit(() => {
          const task = currentRun(me, id!, at);
          if (task.creatorId !== me.id) throw new HttpError(403, "Only the person who gave this task can delete it.");
          if (task.status === "open") checkUnlocked(task);
          store.remove(task.id);
        });
        break;
      }
      case "POST tasks/:id/lock":
      case "POST tasks/:id/unlock": {
        commit(() => {
          const task = openTask(me, id!, at);
          if (task.creatorId !== me.id) throw new HttpError(403, "Only the person who gave this task can do that.");
          // Locking again takes back a request to unlock. Asking to unlock again doesn't start the wait over. The wait
          // runs from now, not from `at`, which a changed clock could put in the past.
          if (action === "lock") {
            store.lock(task.id);
            if (!task.locked && store.settings(me.id).persist === "locked") store.setExtras(task.id, { persistent: true });
          } else if (task.locked && task.partnerId) {
            // It's up to the partner, however long they take. Asking again doesn't send it again
            if (task.unlockAsked) return;
            store.askUnlock(task.id);
            void notifier.unlockAsked(task);
          }
          else if (task.locked && !task.unlockAt) store.lock(task.id, new Date(Date.now() + UNLOCK_MS).toISOString());
        });
        break;
      }
      case "POST tasks/:id/agree":
      case "POST tasks/:id/decline": {
        const { asked } = await readJson(req, AnswerBody);
        commit(() => {
          const task = partnerTask(me, id!);
          if (task.unlockAsked !== asked) throw new HttpError(409, "They're no longer asking for this.");
          if (action === "agree") store.unlock(task.id);
          else store.lock(task.id);
          void notifier.unlockAnswered(task, action === "agree");
        });
        break;
      }
      case "POST tasks/:id/stepdown": {
        commit(() => {
          const task = partnerTask(me, id!);
          store.setExtras(task.id, { partnerId: null });
          // The person has asked already, so their day starts now
          if (task.unlockAsked) store.lock(task.id, new Date(Date.now() + UNLOCK_MS).toISOString());
          void notifier.steppedDown(task);
        });
        break;
      }
      case "POST tasks/:id/snooze": {
        const { until, reason } = await readJson(req, SnoozeBody);
        commit(() => {
          const task = openTask(me, id!, at);
          // A lock keeps to the limit the task was added with. Without one, putting it off again and again would be a way out
          if (task.maxSnooze === null) checkUnlocked(task);
          if (task.creatorId !== me.id && task.maxSnooze === null) throw new HttpError(403, "Only the person who gave this task can put it off.");
          if (!task.due) throw new HttpError(409, "This task has no due time to put off.");
          if (Date.parse(until) <= Date.parse(task.due)) throw new HttpError(409, "It's already due later than that.");
          checkDue(task, until);
          const latest = store.latestDue(task);
          if (latest && until > latest) throw new HttpError(409, "That's past the next time it's due. Skip it instead.");
          store.snooze(task.id, until, me.id, reason, at);
        });
        break;
      }
      case "PUT settings": {
        // An app from before a setting existed leaves it out, which mustn't reset it
        const change = await readJson(req, z.record(z.string(), z.unknown()));
        const settings = Settings.safeParse({ ...store.settings(me.id), ...change });
        if (!settings.success) throw new HttpError(400, settings.error.issues[0]!.message);
        if (change.partnerId === me.id) throw new HttpError(400, "Your partner has to be someone else.");
        if (change.partnerId !== undefined) checkPerson(settings.data.partnerId ?? undefined);
        commit(() => {
          // The form was opened before the partner stepped down, or was changed somewhere else
          if (change.forPartner !== undefined && change.forPartner !== settings.data.partnerId) throw new HttpError(409, "Your partner has changed since you opened this. Open Settings again.");
          const { now, ask } = partnerChange(store.settings(me.id), settings.data, change.forPartner);
          setPartner(me.id, { ...settings.data, ...now });
          if (ask) {
            const partnerId = now.partnerId!;
            if (store.partners.ask({ userId: me.id, partnerId, toId: ask.partnerId, trusted: ask.partnerTrusted, shop: ask.partnerShop })) void notifier.partnerAsked(store.partners.asked(me.id)!);
          }
        });
        break;
      }
      case "GET partners/:id":
        if (!store.partners.trustedBy(me.id).includes(id!)) throw new HttpError(404, "They don't share their tasks with you.");
        return json(res, 200, trustedView(store, id!));
      case "POST partners/:id/agree":
      case "POST partners/:id/decline": {
        const { asked } = await readJson(req, AnswerBody);
        commit(() => {
          const ask = store.partners.asked(id!);
          if (ask?.partnerId !== me.id || ask.askedAt !== asked) throw new HttpError(409, "They're no longer asking for this.");
          store.partners.withdraw(id!);
          if (action === "agree") {
            const was = store.settings(id!);
            setPartner(id!, { ...was, partnerId: ask.toId, partnerTrusted: ask.trusted, partnerShop: ask.toId === me.id ? was.partnerShop : ask.shop });
          }
          void notifier.partnerAnswered(ask, action === "agree");
        });
        break;
      }
      case "POST partners/:id/withdraw":
        commit(() => {
          if (store.partners.asked(me.id)?.partnerId === id) store.partners.withdraw(me.id);
        });
        break;
      case "POST partners/:id/stepdown":
        commit(() => {
          if (!store.partners.trustedBy(me.id).includes(id!)) throw new HttpError(409, "You aren't their partner any more.");
          store.partners.withdraw(id!);
          setPartner(id!, { ...store.settings(id!), partnerId: null, partnerTrusted: false, partnerShop: false });
          void notifier.partnerLeft(id!, me.id);
        });
        break;
      case "POST tasks/:id/handback": {
        commit(() => {
          const task = myTask(me, openTask(me, id!, at).id);
          if (task.creatorId === me.id) throw new HttpError(409, "This is your own task.");
          if (task.rotation.length) {
            // There's no one to hand it back to, so they leave the turns instead
            if (store.hasPhotos(task.id) && nextTurn(task) !== task.creatorId) throw new HttpError(409, "This one has photos already, so it can't move to someone else. Finish it first.");
            store.leaveTurns(task.id, me.id);
            void notifier.leftTurns(task, me.id);
            return;
          }
          store.handBack(task.id);
          void notifier.handedBack(task, me.id);
        });
        break;
      }
      case "POST tasks/:id/done": {
        commit(() => {
          const task = startedTask(me, id!, at);
          if (task.proof !== "none") throw new HttpError(409, task.proof === "place" ? "Check in there to finish this one." : isAppProof(task.proof) ? "This one isn't finished with a tick." : "This one needs a photo.");
          if (task.steps.some((s) => s.needsPhoto && !s.done)) throw new HttpError(409, "Some steps still need a photo.");
          if (store.finish(id!, "done", at)) void notifier.done(task);
        });
        break;
      }
      case "POST tasks/:id/checkin": {
        const position = await readJson(req, CheckInBody);
        commit(() => {
          const task = startedTask(me, id!, at);
          if (task.proof !== "place" || !task.place) throw new HttpError(409, "This task isn't about being somewhere.");
          if (task.steps.some((s) => s.needsPhoto && !s.done)) throw new HttpError(409, "Some steps still need a photo.");
          const problem = notThere(task.place, position);
          if (problem) throw new HttpError(409, problem);
          store.setCheckIn(id!, { metres: Math.round(metresBetween(task.place, position)), accuracy: Math.round(position.accuracy), at: new Date(at).toISOString() });
          if (store.finish(id!, "done", at)) void notifier.done(task);
        });
        break;
      }
      case "POST tasks/:id/timer": {
        const { running } = await readJson(req, TimerBody);
        commit(() => {
          const task = startedTask(me, id!, at);
          if (task.proof !== "timer") throw new HttpError(409, "This task has no timer.");
          store.setTimer(task.id, running ? at : null);
          notifier.timer(store.get(task.id)!);
        });
        break;
      }
      case "POST tasks/:id/prove": {
        const { kind, value, device, signature } = await readJson(req, ProveBody);
        const signed = device !== undefined && signature !== undefined;
        if (signed && !isSignedProof({ kind, value, device, signature, at: String(req.headers["x-at"] ?? ""), path: `tasks/${id}/prove` })) throw new HttpError(400, "This proof's signature doesn't match it.");
        if (!signed && NEEDS_PHONE.includes(kind)) throw new HttpError(409, "Finish this one in the Android app.");
        commit(() => {
          const task = startedTask(me, id!, at);
          if (task.steps.some((s) => s.needsPhoto && !s.done)) throw new HttpError(409, "Some steps still need a photo.");
          const result = judge(task, kind, value, at);
          if ("problem" in result) throw new HttpError(409, result.problem);
          store.setExtras(id!, { evidence: evidenceOf(result.text, signed && store.hasDevice(me.id, device), at) });
          if (store.finish(id!, "done", at)) void notifier.done(task);
        });
        break;
      }
      case "POST tags": {
        const tag = await readJson(req, TagBody);
        commit(() => {
          const known = store.tags(me.id).find((t) => t.id === tag.id) ?? store.tags(me.id).find((t) => t.name.toLowerCase() === tag.name.toLowerCase());
          if (known) throw new HttpError(409, known.id === tag.id ? `You've saved that tag already, as ${known.name}.` : `You already have a tag called ${known.name}.`);
          store.addTag(me.id, tag);
        });
        break;
      }
      case "DELETE tags/:id":
        commit(() => store.removeTag(me.id, id!));
        break;
      case "POST places": {
        const place = await readJson(req, PlaceBody);
        commit(() => {
          if (store.places(me.id).some((p) => p.name.toLowerCase() === place.name.toLowerCase())) throw new HttpError(409, `You already have a place called ${place.name}.`);
          store.addPlace(me.id, place);
        });
        break;
      }
      case "DELETE places/:id":
        commit(() => store.removePlace(me.id, id!));
        break;
      case "POST tasks/:id/skip": {
        commit(() => {
          const task = anyTask(me, id!);
          if (!store.wasOpen(task, at)) throw new HttpError(409, "That task is already closed.");
          if (!task.repeat) throw new HttpError(409, "Only a repeating task can be skipped.");
          checkUnlocked(task);
          store.finish(id!, "skipped", at);
        });
        break;
      }
      case "POST tasks/:id/recheck": {
        commit(() => {
          const { after } = store.view(openTask(me, id!));
          if (!after) throw new HttpError(409, "There's no photo to check.");
          if (after.check) store.clearChecks(after.id);
        });
        void checker.run();
        break;
      }
      case "POST tasks/:id/photos":
        if (sub !== "before" && sub !== "after") throw new HttpError(404, "Not found.");
        await addPhoto(req, me, commit, id!, sub);
        break;
      case "POST tasks/:id/breakdown":
        await breakDown(me, commit, id!);
        break;
      case "POST tasks/:id/steps": {
        if (last === "photo") {
          await addPhoto(req, me, commit, id!, "step", sub ?? "");
          break;
        }
        const { done } = await readJson(req, TickBody);
        commit(() => {
          if (myTask(me, id!, at).steps.some((s) => s.id === sub && s.needsPhoto)) throw new HttpError(409, "That step needs a photo.");
          if (!store.tickStep(id!, sub ?? "", done)) throw new HttpError(404, "That step is gone.");
        });
        break;
      }
      case "POST suggest":
        return json(res, 200, await vision.suggest(await readJson(req, SuggestBody)));
      case "POST plan": {
        const { description, timeZone, photo, busy, proofs } = await readJson(req, PlanBody, (MAX_PHOTO * 4) / 3 + 64 * 1024);
        const bytes = photo === null ? null : Buffer.from(photo, "base64");
        const mediaType = bytes && sniff(bytes);
        if (bytes && !mediaType) throw new HttpError(415, "That isn't a JPEG, PNG or WebP photo.");
        return json(res, 200, await vision.plan(description || "Do what the photo shows needs doing", timeZone, store.settings(me.id), store.places(me.id), bytes && mediaType ? { bytes, mediaType } : null, busy, Date.now(), { proofs, tags: store.tags(me.id) }));
      }
      case "POST now":
        return json(res, 200, await whatNow(vision, store.open(me.id), await readJson(req, NowBody)));
      case "POST challenge": {
        const value = randomBytes(32);
        challenges.set(me.id, { value, until: Date.now() + 5 * 60_000 });
        return json(res, 200, { challenge: value.toString("base64url") });
      }
      case "POST device": {
        const { chain } = await readJson(req, DeviceBody, 128 * 1024);
        const asked = challenges.get(me.id);
        challenges.delete(me.id);
        if (!appCert) throw new HttpError(409, "This server isn't set up to verify phones.");
        if (!asked || asked.until < Date.now()) throw new HttpError(409, "That took too long. Try again.");
        try {
          checkAgent();
          const key = verifyDevice(chain.map((c) => Buffer.from(c, "base64")), { challenge: asked.value, package: ANDROID_PACKAGE, appCert });
          store.addDevice(me.id, key);
          return json(res, 200, { level: key.level });
        } catch (e) {
          throw e instanceof NotAttested ? new HttpError(409, e.message) : e;
        }
      }
      case "GET find": {
        const query = new URL(req.url!, "http://localhost").searchParams.get("q")?.trim() ?? "";
        if (!query || query.length > 200) throw new HttpError(400, "What should it look for?");
        return json(res, 200, { found: await maps.find(query) });
      }
      case "GET stats": {
        const timeZone = new URL(req.url!, "http://localhost").searchParams.get("timeZone");
        if (!isTimeZone(timeZone)) throw new HttpError(400, "Unknown time zone");
        return json(res, 200, store.stats(me.id, timeZone));
      }
      case "GET shop": {
        const timeZone = new URL(req.url!, "http://localhost").searchParams.get("timeZone");
        if (!isTimeZone(timeZone)) throw new HttpError(400, "Unknown time zone");
        return json(res, 200, store.shop.view(me.id, timeZone, store.users().map((u) => u.id).filter((u) => managesShop(me, u))));
      }
      case "POST rewards": {
        const input = await readJson(req, RewardBody);
        checkPerson(input.forId);
        commit(() => {
          if (store.shop.reward(input.id)) throw new HttpError(409, "That reward has been added already.");
          const own = input.own && input.forId !== undefined && input.forId !== me.id;
          if (own && !managesShop(me, input.forId!)) throw new HttpError(403, "You can't change this person's rewards.");
          const reward = store.shop.add(own ? input.forId! : me.id, input);
          void notifier.reward(reward.buyerId, me.id, reward, own ? `added this to your shop for ${reward.price} points.` : `offers you this for ${reward.price} points.`);
        });
        break;
      }
      case "PUT rewards/:id": {
        const input = await readJson(req, RewardBody);
        commit(() => {
          const reward = ownReward(me, id!);
          store.shop.edit(reward, input);
          if (reward.ownerId !== me.id) void notifier.reward(reward.ownerId, me.id, reward, "changed this in your shop.");
        });
        break;
      }
      case "DELETE rewards/:id":
        commit(() => {
          const reward = ownReward(me, id!);
          store.shop.remove(reward.id);
          if (reward.ownerId !== me.id) void notifier.reward(reward.ownerId, me.id, reward, "took this out of your shop.");
        });
        break;
      case "POST rewards/:id/hide": {
        const { hidden } = await readJson(req, HideBody);
        commit(() => {
          const reward = anyReward(me, id!);
          if (reward.buyerId !== me.id || reward.ownerId === me.id) throw new HttpError(403, "Only a reward someone offers you can be hidden.");
          store.shop.hide(reward.id, hidden);
        });
        break;
      }
      case "POST rewards/:id/buy": {
        const input = await readJson(req, BuyBody);
        // The purchase's id stands for the change, so asking again after a lost answer never pays twice
        store.once(input.id, me.id, () => {
          checkAgent();
          const item = id === SAVER.id ? { ...SAVER, ownerId: me.id, buyerId: me.id } : anyReward(me, id!);
          if (item.buyerId !== me.id) throw new HttpError(403, "This is for someone else to buy.");
          const why = store.shop.whyNot(me.id, item, input.price, input.timeZone);
          if (why) throw new HttpError(409, why);
          const bought = store.shop.buy(input.id, me.id, item);
          void notifier.reward(item.ownerId, me.id, bought, `bought this for ${bought.price} points. It's yours to give.`);
        });
        break;
      }
      case "POST purchases/:id/used":
      case "POST purchases/:id/given": {
        commit(() => {
          const p = anyPurchase(me, id!);
          if (action === "given" ? p.giverId !== me.id : p.giverId !== null) throw new HttpError(403, "Only the person who gives this can mark it.");
          if (p.rewardId === SAVER.id) throw new HttpError(409, "A streak saver is used by itself.");
          if (p.returnedAt) throw new HttpError(409, "This was returned.");
          if (p.usedAt) return;
          store.shop.use(p, at);
          void notifier.reward(p.userId, me.id, p, "has given you this.");
        });
        break;
      }
      case "POST purchases/:id/return": {
        const { timeZone } = await readJson(req, ReturnBody);
        commit(() => {
          const p = anyPurchase(me, id!);
          if (p.userId !== me.id) throw new HttpError(403, "Only the person who bought this can return it.");
          const why = store.shop.whyNoReturn(p, timeZone);
          if (why) throw new HttpError(409, why);
          store.shop.giveBack(p.id);
          if (p.giverId) void notifier.reward(p.giverId, me.id, p, "returned this, so there's nothing to give.");
        });
        break;
      }
      case "GET review": {
        const timeZone = new URL(req.url!, "http://localhost").searchParams.get("timeZone");
        if (!isTimeZone(timeZone)) throw new HttpError(400, "Unknown time zone");
        return json(res, 200, store.review(me.id, timeZone));
      }
      case "GET agents":
      case "POST agents":
      case "POST agents/:id/token":
      case "DELETE agents/:id": {
        // Or one that was let in could let in more, and stay after it's disconnected
        if (agent) throw new HttpError(403, "Only a person can connect and disconnect agents, in the app.");
        if (route === "POST agents") return json(res, 200, store.agents.add(await readJson(req, AgentBody), me.id));
        if (id) {
          const found = store.agents.get(id);
          if (found?.ownerId !== me.id) throw new HttpError(404, "That agent is gone.");
          if (method === "POST") return json(res, 200, store.agents.renew(id));
          const why = store.whyKeepAgent(found);
          if (why) throw new HttpError(409, why);
          void notifier.agentGone(found.name, store.removeAgent(found), me.id);
        }
        return json(res, 200, store.agents.list(me.id).map(({ id, name, userId, createdAt, usedAt }) => ({ id, name, as: userId === me.id ? "me" : "itself", createdAt, usedAt })));
      }
      case "GET push":
      case "POST push":
      case "DELETE push":
        // A subscription would outlast the token
        if (agent) throw new HttpError(403, "Only a browser can get notifications.");
        if (method === "POST") store.subscribe(me.id, await readJson(req, SubscribeBody));
        if (method === "DELETE") store.unsubscribe((await readJson(req, UnsubscribeBody)).endpoint);
        if (method !== "GET") return json(res, 200, {});
        return json(res, 200, { publicKey: push.publicKey });
      default:
        throw new HttpError(404, "Not found.");
    }
    if (method !== "GET") void notifier.news(me.id);
    json(res, 200, list(me));
  }

  return createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0]!;
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("content-security-policy", "default-src 'self'; img-src 'self' blob: data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");

    if (path.startsWith("/api/")) {
      api(req, res, path).catch((e: unknown) => {
        const status = e instanceof HttpError ? e.status : e instanceof PeopleProblem ? 400 : e instanceof VisionUnavailable || e instanceof NoAnswer || e instanceof MapUnavailable ? 503 : 500;
        if (status === 500) console.error(e);
        if (res.headersSent) return void res.destroy();
        // The rest of a refused upload is never read, so this connection can't be reused
        if (status === 413) res.setHeader("connection", "close");
        json(res, status, { error: status === 500 ? "Something went wrong on the server." : (e as Error).message });
      });
      return;
    }
    if (path === "/getitdone.apk" && apk && (req.method === "GET" || req.method === "HEAD")) {
      const found = statSync(apk, { throwIfNoEntry: false });
      if (found?.isFile()) {
        const headers = { "content-type": "application/vnd.android.package-archive", "content-length": found.size, "cache-control": "no-cache" };
        // Apps before 0.4.0 compare this with their own, to know when there's a new version. Later ones look on GitHub
        if (req.method === "HEAD") return void hashOf(apk, found).then((hash) => res.writeHead(200, { ...headers, etag: `"${hash}"` }).end(), () => res.destroy());
        res.writeHead(200, headers);
        return void createReadStream(apk).on("error", () => res.destroy()).pipe(res);
      }
    }
    const file = FILES[path];
    if (!file || req.method !== "GET") return void res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
    res.writeHead(200, { "content-type": file[1], "cache-control": "no-cache" }).end(readFileSync(join(ROOT, file[0])));
  });
}
