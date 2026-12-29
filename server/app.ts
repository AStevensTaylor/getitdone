// The HTTP side: the API, the sign-in, and the app's own files.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { z } from "zod";
import type { Checker } from "./checker.ts";
import { isTimeZone, REPEATS } from "./schedule.ts";
import { PROOFS, type MediaType, type PhotoKind, type Store, type Task } from "./store.ts";
import { NoAnswer, VisionUnavailable, type Vision } from "./vision.ts";

const MB = 1024 * 1024;
const MAX_PHOTO = 12 * MB;
const COOKIE = "getitdone";
const YEAR = 365 * 24 * 3600;

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const TaskBody = z
  .object({
    title: z.string().trim().min(1, "What needs doing?").max(120),
    notes: z.string().trim().max(1000).default(""),
    due: z.iso.datetime({ offset: true }).transform((d) => new Date(d).toISOString()).nullable().default(null),
    proof: z.enum(PROOFS).default("none"),
    standard: z.string().trim().max(500).default(""),
    repeat: z.enum(REPEATS).nullable().default(null),
    timeZone: z.string().refine(isTimeZone, "Unknown time zone"),
    steps: z
      .array(z.object({ id: z.string().optional(), title: z.string().trim().min(1).max(200), needsPhoto: z.boolean().default(false) }))
      .max(50, "That's too many steps.")
      .optional(),
  })
  .refine((t) => !t.repeat || t.due, "A repeating task needs a due time");
const SuggestBody = z.object({ title: z.string().trim().min(1, "What needs doing?").max(120), notes: z.string().trim().max(1000).default("") });
const TickBody = z.object({ done: z.boolean() });
const LoginBody = z.object({ password: z.string().max(1000) });

const ROOT = join(import.meta.dirname, "..");
const FILES: Record<string, [path: string, type: string]> = {
  "/": ["public/index.html", "text/html; charset=utf-8"],
  "/app.js": ["public/app.js", "text/javascript; charset=utf-8"],
  "/style.css": ["public/style.css", "text/css; charset=utf-8"],
  "/manifest.webmanifest": ["public/manifest.webmanifest", "application/manifest+json"],
  "/icon.svg": ["assets/icon.svg", "image/svg+xml"],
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

async function readJson<T extends z.ZodType>(req: IncomingMessage, schema: T): Promise<z.infer<T>> {
  let data: unknown;
  try {
    data = JSON.parse((await readBody(req, 64 * 1024)).toString("utf8"));
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, "That isn't valid JSON.");
  }
  const r = schema.safeParse(data);
  if (!r.success) throw new HttpError(400, r.error.issues[0]?.message ?? "Invalid request.");
  return r.data;
}

/** The type a photo really is, from its first bytes. */
function sniff(b: Buffer): MediaType | null {
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  return null;
}

/** A sign-in cookie value that stops working when the password changes. */
function sessionToken(dataDir: string, password: string): string {
  const path = join(dataDir, "secret");
  if (!existsSync(path)) writeFileSync(path, randomBytes(32).toString("hex"), { mode: 0o600 });
  return createHmac("sha256", readFileSync(path, "utf8")).update(password).digest("hex");
}

const equal = (a: string, b: string) => {
  const hash = (s: string) => createHmac("sha256", "compare").update(s).digest();
  return timingSafeEqual(hash(a), hash(b));
};

const isLocalHost = (host: string | undefined) => /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host ?? "");

export interface AppOptions {
  store: Store;
  checker: Checker;
  vision: Vision;
  dataDir: string;
  /** Without one, only this machine can use the app. */
  password?: string;
}

export function createApp({ store, checker, vision, dataDir, password }: AppOptions): Server {
  const token = password ? sessionToken(dataDir, password) : null;
  let failures: number[] = [];

  const signedIn = (req: IncomingMessage) => {
    // With no password, the Host check stops other websites reaching the app through a rebound domain name
    if (!token) return isLocalHost(req.headers.host);
    const cookie = req.headers.cookie?.split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`));
    return cookie !== undefined && equal(cookie.slice(COOKIE.length + 1), token);
  };

  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
  };

  const list = () => ({ open: store.open(), closed: store.closed(50), problem: checker.problem });

  const openTask = (id: string): Task => {
    const task = store.get(id);
    if (!task) throw new HttpError(404, "That task is gone.");
    if (task.status !== "open") throw new HttpError(409, "That task is already closed.");
    return task;
  };
  /** A task that can be worked on now. A repeating one waits for the due time of the one before. */
  const startedTask = (id: string): Task => {
    const task = openTask(id);
    if (task.opensAt && Date.parse(task.opensAt) > Date.now()) throw new HttpError(409, "It's too early for the next one.");
    return task;
  };

  async function login(req: IncomingMessage, res: ServerResponse): Promise<void> {
    failures = failures.filter((t) => t > Date.now() - 15 * 60_000);
    if (failures.length >= 10) throw new HttpError(429, "Too many tries. Wait 15 minutes.");
    const body = await readJson(req, LoginBody);
    if (!password || !token || !equal(body.password, password)) {
      failures.push(Date.now());
      throw new HttpError(401, "Wrong password.");
    }
    const secure = req.headers["x-forwarded-proto"] === "https" ? "; Secure" : "";
    res.setHeader("set-cookie", `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${YEAR}${secure}`);
    json(res, 200, { ok: true });
  }

  async function addPhoto(req: IncomingMessage, id: string, kind: PhotoKind, stepId: string | null = null): Promise<void> {
    const allowed = () => {
      const task = startedTask(id);
      const { before, after, steps } = store.view(task);
      if (kind === "step") {
        const step = steps.find((s) => s.id === stepId);
        if (!step) throw new HttpError(404, "That step is gone.");
        if (!step.needsPhoto || step.done) throw new HttpError(409, "That step doesn't need a photo.");
        if (task.proof === "before_after" && !before) throw new HttpError(409, "Take the before photo first.");
        if (step.photo && !step.photo.check) throw new HttpError(409, "That step's photo is still being checked.");
        return;
      }
      if (task.proof === "none") throw new HttpError(409, "This task doesn't need a photo.");
      if (kind === "before") {
        if (task.proof !== "before_after") throw new HttpError(409, "This task doesn't need a before photo.");
        if (after) throw new HttpError(409, "You've already sent a finished photo.");
      } else {
        if (task.proof === "before_after" && !before) throw new HttpError(409, "Take the before photo first.");
        // A step's photo may still be waiting for the model, so that the model being off doesn't hold up the work
        if (steps.some((s) => s.needsPhoto && !s.done && (!s.photo || s.photo.check))) throw new HttpError(409, "Some steps still need a photo.");
        if (after && !after.check) throw new HttpError(409, "Your last photo is still being checked.");
      }
    };
    allowed();
    const bytes = await readBody(req, MAX_PHOTO);
    const type = sniff(bytes);
    if (!type) throw new HttpError(415, "That isn't a JPEG, PNG or WebP photo.");
    // Again: the task may have changed while the photo was uploading
    allowed();
    store.addPhoto(id, kind, type, bytes, stepId);
    void checker.run();
  }

  async function breakDown(id: string): Promise<void> {
    const task = openTask(id);
    const { before, after } = store.view(task);
    // The newest photo that shows work to do: a finished photo that failed, or else a usable before photo
    const shown = task.proof === "none" ? null : after?.check?.verdict === "fail" ? after : task.proof === "before_after" && before?.check?.verdict !== "fail" ? before : null;
    const photo = shown && store.photo(shown.id);
    const steps = await vision.breakDown(task, photo, task.steps.filter((s) => s.done).map((s) => s.title));
    if (!store.planSteps(id, steps, photo !== null)) throw new HttpError(409, "That task is already closed.");
  }

  async function api(req: IncomingMessage, res: ServerResponse, path: string): Promise<void> {
    const method = req.method ?? "GET";
    // Browsers won't let another site send this header, so a page elsewhere can't act on the app
    if (method !== "GET" && req.headers["x-getitdone"] !== "1") throw new HttpError(403, "Missing the app's header.");
    if (path === "/api/login" && method === "POST") return login(req, res);
    if (!signedIn(req)) throw new HttpError(401, "Sign in first.");

    const [, , first, id, action, sub, last] = path.split("/");
    const route = `${method} ${first}${id ? "/:id" : ""}${action ? `/${action}` : ""}`;

    if (first === "photos" && id && !action && method === "GET") {
      const photo = store.photo(id);
      if (!photo) throw new HttpError(404, "That photo is gone.");
      res.writeHead(200, { "content-type": photo.mediaType, "cache-control": "private, max-age=31536000, immutable" }).end(photo.bytes);
      return;
    }

    switch (route) {
      case "GET tasks":
        store.sweep();
        break;
      case "POST tasks":
        store.add(await readJson(req, TaskBody));
        break;
      case "PUT tasks/:id": {
        const input = await readJson(req, TaskBody);
        const before = openTask(id!);
        const task = store.edit(id!, input);
        if (!task) throw new HttpError(409, "That task is already closed.");
        // Judge a rejected photo again by what the task says now
        const { after } = store.view(task);
        if (after?.check && (before.title !== task.title || before.notes !== task.notes || before.standard !== task.standard || before.proof !== task.proof)) store.clearChecks(after.id);
        void checker.run();
        break;
      }
      case "DELETE tasks/:id":
        if (!store.remove(id!)) throw new HttpError(404, "That task is gone.");
        break;
      case "POST tasks/:id/done":
        if (startedTask(id!).proof !== "none") throw new HttpError(409, "This one needs a photo.");
        if (store.get(id!)!.steps.some((s) => s.needsPhoto && !s.done)) throw new HttpError(409, "Some steps still need a photo.");
        store.finish(id!, "done");
        break;
      case "POST tasks/:id/skip":
        if (!openTask(id!).repeat) throw new HttpError(409, "Only a repeating task can be skipped.");
        store.finish(id!, "skipped");
        break;
      case "POST tasks/:id/recheck": {
        const { after } = store.view(openTask(id!));
        if (!after) throw new HttpError(409, "There's no photo to check.");
        if (after.check) store.clearChecks(after.id);
        void checker.run();
        break;
      }
      case "POST tasks/:id/photos":
        if (sub !== "before" && sub !== "after") throw new HttpError(404, "Not found.");
        await addPhoto(req, id!, sub);
        break;
      case "POST tasks/:id/breakdown":
        await breakDown(id!);
        break;
      case "POST tasks/:id/steps": {
        if (last === "photo") {
          await addPhoto(req, id!, "step", sub ?? "");
          break;
        }
        const { done } = await readJson(req, TickBody);
        if (openTask(id!).steps.some((s) => s.id === sub && s.needsPhoto)) throw new HttpError(409, "That step needs a photo.");
        if (!store.tickStep(id!, sub ?? "", done)) throw new HttpError(404, "That step is gone.");
        break;
      }
      case "POST suggest":
        return json(res, 200, await vision.suggest(await readJson(req, SuggestBody)));
      default:
        throw new HttpError(404, "Not found.");
    }
    json(res, 200, list());
  }

  return createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0]!;
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("referrer-policy", "no-referrer");
    res.setHeader("content-security-policy", "default-src 'self'; img-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");

    if (path.startsWith("/api/")) {
      api(req, res, path).catch((e: unknown) => {
        const status = e instanceof HttpError ? e.status : e instanceof VisionUnavailable || e instanceof NoAnswer ? 503 : 500;
        if (status === 500) console.error(e);
        if (res.headersSent) return void res.destroy();
        // The rest of a refused upload is never read, so this connection can't be reused
        if (status === 413) res.setHeader("connection", "close");
        json(res, status, { error: status === 500 ? "Something went wrong on the server." : (e as Error).message });
      });
      return;
    }
    const file = FILES[path];
    if (!file || req.method !== "GET") return void res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
    res.writeHead(200, { "content-type": file[1], "cache-control": "no-cache" }).end(readFileSync(join(ROOT, file[0])));
  });
}
