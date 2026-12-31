import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test, type TestContext } from "node:test";
import { LocalVision, NoAnswer, VisionUnavailable } from "../server/vision.ts";
import { JPEG } from "./helpers.ts";

const job = { title: "Clean the kitchen", notes: "", standard: "The sink is empty" };
const photo = { mediaType: "image/jpeg" as const, bytes: JPEG };
const good = { description: "A sink", changes: "Pans gone", usable: true, same_subject: true, missing: [], meets_standard: true, reason: "The sink is empty." };

/** A model server that gives these replies in turn, and records what it was asked. */
async function model(t: TestContext, replies: Array<string | number>) {
  const requests: any[] = [];
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    requests.push({ path: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
    const reply = replies[Math.min(requests.length, replies.length) - 1]!;
    if (typeof reply === "number") return void res.writeHead(reply).end("{}");
    res.end(JSON.stringify({ choices: [{ message: { content: reply } }] }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/`;
  return { requests, vision: new LocalVision({ url, model: "m", effort: "low", apiKey: "k" }) };
}

test("sends both photos in order, and reads the verdict", async (t) => {
  const { requests, vision } = await model(t, [JSON.stringify(good)]);
  assert.deepEqual(await vision.checkAfter(job, photo, { mediaType: "image/png", bytes: JPEG }), { pass: true, reason: "The sink is empty.", missing: [] });
  assert.equal(requests[0].path, "/v1/chat/completions");
  assert.equal(requests[0].auth, "Bearer k");
  const urls = requests[0].body.messages[1].content.filter((p: any) => p.type === "image_url").map((p: any) => p.image_url.url.split(";")[0]);
  assert.deepEqual(urls, ["data:image/png", "data:image/jpeg"]);
});
test("a different place fails, even if it's clean", async (t) => {
  const { vision } = await model(t, [JSON.stringify({ ...good, same_subject: false })]);
  assert.equal((await vision.checkAfter(job, photo, photo)).pass, false);
});
test("copes with leftover thinking and a code fence", async (t) => {
  const { vision } = await model(t, ["<think>{hmm}</think>\n```json\n" + JSON.stringify(good) + "\n```"]);
  assert.equal((await vision.checkAfter(job, photo, null)).pass, true);
});
test("asks again after a bad answer, then gives up", async (t) => {
  const once = await model(t, ["sorry", JSON.stringify(good)]);
  assert.equal((await once.vision.checkAfter(job, photo, null)).pass, true);
  const never = await model(t, ["sorry"]);
  await assert.rejects(never.vision.checkAfter(job, photo, null), NoAnswer);
  assert.equal(never.requests.length, 3);
});
test("server errors mean unavailable, not a verdict", async (t) => {
  for (const status of [401, 404, 500]) {
    const { vision } = await model(t, [status]);
    await assert.rejects(vision.checkBefore(job, photo), VisionUnavailable);
  }
  await assert.rejects(new LocalVision({ url: "http://127.0.0.1:1/v1", model: "m" }).checkBefore(job, photo), /isn't running/);
});

test("a description becomes a whole task, with the model's day and time in the person's zone", async (t) => {
  const answer = { seen: "", title: "Deep clean the kitchen", notes: "", repeat: "weekly", due_date: "2026-07-05", due_time: "19:00", start_time: "17:00", start_date: "", time_given: true, place: "", size: "large", proof: "before_after", standard: "The oven is clean", steps: [{ title: "Soak the racks", needs_photo: true }, { title: " ", needs_photo: false }] };
  const { requests, vision } = await model(t, [JSON.stringify(answer)]);
  const plan = await vision.plan("clean the kitchen on sundays at 7", "Europe/London", { detail: "normal", photos: "normal" }, [], null, [], Date.parse("2026-07-01T10:00:00Z"));
  assert.deepEqual(plan, { title: "Deep clean the kitchen", notes: "", repeat: "weekly", due: "2026-07-05T18:00:00.000Z", startTime: "17:00", startDays: 0, proof: "before_after", standard: "The oven is clean", size: "large", steps: [{ title: "Soak the racks", needsPhoto: true, fromPhoto: false }], placeId: null });
  assert.match(requests[0].body.messages[1].content[0].text, /Wednesday 2026-07-01 \(today\)[^]*Sunday 2026-07-05[^]*<time_now>11:00</);
});
test("what to do now is asked once, and can only be answered from the list", async (t) => {
  const question = { refs: ["1", "2"] as [string, ...string[]], text: "Which one?" };
  const answer = { situation: "", task: "2", why: "It's quick.", first_step: "Stand up" };
  const good = await model(t, [JSON.stringify(answer)]);
  assert.deepEqual(await good.vision.chooseNow(question), { ref: "2", why: "It's quick.", first: "Stand up" });
  assert.deepEqual(good.requests[0].body.response_format.json_schema.schema.properties.task.enum, ["1", "2"]);
  const bad = await model(t, [JSON.stringify({ ...answer, task: "3" })]);
  await assert.rejects(bad.vision.chooseNow(question), NoAnswer);
  assert.equal(bad.requests.length, 1);
});
test("a time they didn't give is moved out of a busy stretch, and one they did give isn't", async (t) => {
  const answer = { seen: "", title: "Call the dentist", notes: "", repeat: "no", due_date: "2026-07-02", due_time: "", start_time: "", start_date: "", time_given: false, place: "", size: "tiny", proof: "none", standard: "", steps: [] };
  const { vision } = await model(t, [JSON.stringify(answer), JSON.stringify({ ...answer, due_time: "18:00", time_given: true }), JSON.stringify({ ...answer, due_time: "18:00" })]);
  const busy = [{ start: Date.parse("2026-07-02T17:00:00Z"), end: Date.parse("2026-07-02T19:00:00Z") }];
  const plan = (words: string) => vision.plan(words, "UTC", { detail: "normal", photos: "normal" }, [], null, busy, Date.parse("2026-07-01T10:00:00Z"));
  const moved = await plan("call the dentist tomorrow");
  assert.deepEqual([moved.due, moved.movedFrom], ["2026-07-02T19:30:00.000Z", "2026-07-02T18:00:00.000Z"]);
  const given = await plan("call the dentist tomorrow after work");
  assert.deepEqual([given.due, "movedFrom" in given], ["2026-07-02T18:00:00.000Z", false]);
  // The model got that wrong, but the words are plain
  assert.equal((await plan("call the dentist tomorrow at 6pm")).due, "2026-07-02T18:00:00.000Z");
});

test("a plan can use a timer, a health goal or a saved tag, but only for an app that knows them", async (t) => {
  const answer = { seen: "", title: "Job", notes: "", repeat: "no", due_date: "", due_time: "", start_time: "", start_date: "", time_given: false, place: "", size: "small", proof: "none", standard: "", steps: [], tag: "", goal: "none", goal_amount: 0, timer_minutes: 0 };
  const plan = async (over: object, proofs: Array<"tag" | "health" | "timer"> = ["tag", "health", "timer"]) => {
    const { requests, vision } = await model(t, [JSON.stringify({ ...answer, ...over })]);
    const made = await vision.plan("job", "UTC", { detail: "normal", photos: "normal" }, [{ id: "p", name: "Gym", lat: 1, lon: 2 }], null, undefined, undefined, { proofs, tags: [{ id: "t", name: "Pill box" }] });
    return { asked: JSON.stringify(requests[0].body), got: [made.proof, made.tagId, made.goal, made.minutes, made.placeId] };
  };
  const timer = await plan({ timer_minutes: 25, proof: "photo", standard: "A desk" });
  assert.deepEqual(timer.got, ["timer", null, null, 25, null]);
  assert.match(timer.asked, /<saved_tags>Pill box</);
  assert.deepEqual((await plan({ goal: "steps", goal_amount: 8000 })).got, ["health", null, { what: "steps", amount: 8000 }, null, null]);
  assert.deepEqual((await plan({ tag: "pill box" })).got, ["tag", "t", null, null, null]);
  assert.deepEqual((await plan({ place: "Gym", timer_minutes: 45 })).got, ["place", null, null, null, "p"]);
  assert.deepEqual((await plan({ tag: "Bin", goal: "steps", timer_minutes: 5000 })).got, ["none", null, null, null, null]);
  const older = await plan({ timer_minutes: 25 }, []);
  assert.deepEqual(older.got, ["none", undefined, undefined, undefined, null]);
  assert.doesNotMatch(older.asked, /timer|Pill box/);
});

test("a start time alone makes it due by the end of the day", async (t) => {
  const answer = { seen: "", title: "Call Mum", notes: "", repeat: "no", due_date: "2026-07-02", due_time: "", start_time: "19:00", start_date: "", time_given: true, place: "", size: "tiny", proof: "none", standard: "", steps: [] };
  const { vision } = await model(t, [JSON.stringify(answer), JSON.stringify({ ...answer, start_time: "10:00" })]);
  const plan = async () => { const p = await vision.plan("call mum tomorrow", "UTC", { detail: "normal", photos: "normal" }, [], null, [], Date.parse("2026-07-01T10:00:00Z")); return [p.startTime, p.due]; };
  assert.deepEqual(await plan(), ["19:00", "2026-07-02T23:59:00.000Z"]);
  assert.deepEqual(await plan(), ["10:00", "2026-07-02T18:00:00.000Z"]);
});

test("a day to start on is kept as days before it's due", async (t) => {
  const answer = { seen: "", title: "Write the report", notes: "", repeat: "no", due_date: "2026-07-10", due_time: "", start_time: "", start_date: "2026-07-06", time_given: false, place: "", size: "large", proof: "none", standard: "", steps: [] };
  const plan = async (over: object) => {
    const { vision } = await model(t, [JSON.stringify({ ...answer, ...over })]);
    const p = await vision.plan("write the report", "UTC", { detail: "normal", photos: "normal" }, [], null, [], Date.parse("2026-07-01T10:00:00Z"));
    return [p.startTime, p.startDays, p.due];
  };
  assert.deepEqual(await plan({}), ["00:00", 4, "2026-07-10T18:00:00.000Z"]);
  // On another day, a start later in the day than the due time is fine
  assert.deepEqual(await plan({ start_time: "19:00" }), ["19:00", 4, "2026-07-10T18:00:00.000Z"]);
  for (const start_date of ["2026-07-10", "2026-07-12", "2026-02-31", "Monday"]) assert.deepEqual(await plan({ start_date }), [null, 0, "2026-07-10T18:00:00.000Z"]);
  assert.deepEqual(await plan({ due_date: "" }), [null, 0, null]);
});
