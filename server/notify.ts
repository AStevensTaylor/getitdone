// Notifications on people's phones and computers, through the browser's push service. The text is encrypted for the
// device, so that service can't read it.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { generateVAPIDKeys, sendNotification, WebPushError } from "web-push";
import type { PartnerAsk } from "./partners.ts";
import type { Purchase } from "./shop.ts";
import type { Store, Subscription, Task } from "./store.ts";

export interface Message {
  title: string;
  body: string;
  /** A later message with the same tag replaces the one on screen. */
  tag: string;
}
export interface Push {
  /** What a browser needs to subscribe to this server. */
  publicKey: string;
  /** False when the device has unsubscribed for good. */
  send(to: Subscription, message: Message): Promise<boolean>;
}

/** The push services browsers use. The address comes from the client, so the server won't post to just anywhere. */
const PUSH_HOSTS = /^(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*notify\.windows\.com)$/;
export function isPushEndpoint(address: string): boolean {
  const url = URL.parse(address);
  return url?.protocol === "https:" && url.port === "" && PUSH_HOSTS.test(url.hostname);
}

export class WebPush implements Push {
  #keys: { publicKey: string; privateKey: string };
  #contact: string;

  constructor(dataDir: string, contact: string) {
    const path = join(dataDir, "push-keys.json");
    if (!existsSync(path)) writeFileSync(path, JSON.stringify(generateVAPIDKeys()), { mode: 0o600 });
    this.#keys = JSON.parse(readFileSync(path, "utf8"));
    this.#contact = contact;
  }

  get publicKey(): string {
    return this.#keys.publicKey;
  }

  async send(to: Subscription, message: Message): Promise<boolean> {
    try {
      await sendNotification(to, JSON.stringify(message), { vapidDetails: { subject: this.#contact, ...this.#keys }, TTL: 12 * 3600, urgency: "high", timeout: 15_000 });
      return true;
    } catch (e) {
      if (e instanceof WebPushError && (e.statusCode === 404 || e.statusCode === 410)) return false;
      console.error("Couldn't send a notification:", e instanceof WebPushError ? e.statusCode : e);
      return true;
    }
  }
}

export function dueIn(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  const hours = Math.round(minutes / 60);
  // To five minutes, as a reminder can go out a minute late
  const near = Math.round(minutes / 5) * 5, h = Math.floor(near / 60), m = near % 60;
  if (minutes <= -2) return minutes > -60 ? `It was due ${-minutes} minutes ago.` : hours === -1 ? "It was due an hour ago." : `It was due ${-hours} hours ago.`;
  if (minutes < 2) return "It's due now.";
  return minutes < 90 ? `It's due in ${minutes} minutes.` : `It's due in ${h} ${h === 1 ? "hour" : "hours"}${m ? ` ${m} minutes` : ""}.`;
}

export class Notifier {
  #store: Store;
  #push: Push;
  #timers = new Map<string, NodeJS.Timeout>();

  constructor(store: Store, push: Push) {
    this.#store = store;
    this.#push = push;
  }

  async #tell(userId: string, message: Message): Promise<void> {
    await Promise.all(
      this.#store.subscriptions(userId).map(async (s) => {
        if (!(await this.#push.send(s, message))) this.#store.unsubscribe(s.endpoint);
      }),
    );
  }

  /** Tell someone something their phone can't work out for itself. The Android app has no push, so it reads this later. */
  async #inform(userId: string, message: Message): Promise<void> {
    // An agent may have been disconnected meanwhile
    if (!this.#store.user(userId)) return;
    this.#store.addNews(userId, message.title, message.body);
    await this.#tell(userId, message);
  }

  /** Tell people about tasks that have just come due. */
  async due(): Promise<void> {
    await Promise.all([this.news(), ...this.#store.takeDue().map((t) => this.#tell(t.ownerId, { title: t.title, body: dueIn(Date.parse(t.due!) - Date.now()), tag: t.id }))]);
  }

  /** Tell people it's their turn, and partners what was missed. `by` just did something, so they know whose turn it is. */
  async news(by?: string): Promise<void> {
    const turns = this.#store.takeTurns().filter(({ task }) => task.ownerId !== by);
    await Promise.all([
      ...turns.map(({ task, news }) => this.#inform(task.ownerId, { title: task.title, body: news === "turn" ? "It's your turn next." : "The last one wasn't done, so it's still your turn.", tag: task.id })),
      ...this.#store.takeMissed().map((t) => this.#inform(t.partnerId!, { title: t.title, body: t.status === "missed" ? `${this.#name(t.ownerId)} missed this.` : `${this.#name(t.ownerId)} hasn't done this. It was due over a day ago.`, tag: `partner-${t.id}` })),
    ]);
  }

  async unlockAsked(task: Task): Promise<void> {
    await this.#inform(task.partnerId!, { title: task.title, body: `${this.#name(task.creatorId)} asks you to agree to unlock this.`, tag: `partner-${task.id}` });
  }

  async unlockAnswered(task: Task, agreed: boolean): Promise<void> {
    await this.#inform(task.creatorId, { title: task.title, body: agreed ? `${this.#name(task.partnerId!)} agreed, so it's unlocked.` : `${this.#name(task.partnerId!)} didn't agree, so it stays locked.`, tag: task.id });
  }

  async steppedDown(task: Task): Promise<void> {
    await this.#inform(task.creatorId, { title: task.title, body: `${this.#name(task.partnerId!)} is no longer your partner for this.${task.unlockAsked ? " It unlocks in 24 hours." : ""}`, tag: task.id });
  }

  async leftTurns(task: Task, by: string): Promise<void> {
    await this.#inform(task.creatorId, { title: task.title, body: `${this.#name(by)} has stopped taking turns.`, tag: `turns-${task.id}` });
  }

  /** Tell people on Sunday evening that their weekly review is there. */
  async review(): Promise<void> {
    await Promise.all(this.#store.takeReviews().map((id) => this.#tell(id, { title: "Weekly review", body: "See how your week went, and one thing to try.", tag: "review" })));
  }

  /** Tell someone when their timer is over. Called whenever a timer may have started, stopped or changed. */
  timer(task: Task): void {
    clearTimeout(this.#timers.get(task.id));
    this.#timers.delete(task.id);
    if (task.status !== "open" || !task.timerAt || !task.minutes) return;
    const left = Date.parse(task.timerAt) + task.minutes * 60_000 - Date.now();
    // Over already: started on a device that was offline
    if (left <= 0) return;
    const wait = setTimeout(() => {
      this.#timers.delete(task.id);
      // It may have been finished, handed back or deleted since
      const now = this.#store.get(task.id);
      if (now?.status === "open" && now.timerAt === task.timerAt) void this.#tell(now.ownerId, { title: now.title, body: "Time's up. Finish it in the app.", tag: now.id });
    }, left);
    wait.unref();
    this.#timers.set(task.id, wait);
  }

  async given(task: Task): Promise<void> {
    if (task.ownerId !== task.creatorId) await this.#inform(task.ownerId, { title: task.title, body: `${this.#name(task.creatorId)} gave you this task.`, tag: task.id });
  }

  async handedBack(task: Task, by: string): Promise<void> {
    await this.#inform(task.creatorId, { title: task.title, body: `${this.#name(by)} handed this back to you.`, tag: task.id });
  }

  async done(task: Task): Promise<void> {
    if (task.ownerId !== task.creatorId) await this.#inform(task.creatorId, { title: task.title, body: `${this.#name(task.ownerId)} has done this.`, tag: task.id });
  }

  /** News about a reward one person offers another: `what` they did with it. */
  async reward(to: string, by: string, reward: { id: string; name: string }, what: string): Promise<void> {
    if (to !== by) await this.#inform(to, { title: reward.name, body: `${this.#name(by)} ${what}`, tag: reward.id });
  }

  /** Someone lets their partner set up their shop. */
  async sharedShop(partnerId: string, by: string): Promise<void> {
    await this.#inform(partnerId, { title: "Rewards", body: `${this.#name(by)} lets you set up their rewards. They're on your Rewards page.`, tag: `shop-${by}` });
  }

  /** Someone trusts this person as their partner from now on. */
  async trusted(partnerId: string, by: string): Promise<void> {
    await this.#inform(partnerId, { title: "Accountability partner", body: `${this.#name(by)} trusts you as their partner. You can see their tasks and progress, and they can't change partners unless you agree.`, tag: `trust-${by}` });
  }

  async partnerAsked({ userId, partnerId, toId, trusted }: PartnerAsk): Promise<void> {
    await this.#inform(partnerId, { title: "Accountability partner", body: `${this.#name(userId)} asks ${toId === partnerId ? "to stop trusting you as their partner" : toId ? `to have ${this.#name(toId)} as their partner instead of you${trusted ? "" : ", without trusting them"}` : "to have no partner any more"}. Nothing changes unless you agree.`, tag: `trust-${userId}` });
  }

  async partnerAnswered({ userId, partnerId }: PartnerAsk, agreed: boolean): Promise<void> {
    await this.#inform(userId, { title: "Accountability partner", body: agreed ? `${this.#name(partnerId)} agreed to the change you asked for.` : `${this.#name(partnerId)} didn't agree, so they're still your partner.`, tag: "trust" });
  }

  async partnerLeft(userId: string, by: string): Promise<void> {
    await this.#inform(userId, { title: "Accountability partner", body: `${this.#name(by)} is no longer your partner for new tasks.`, tag: "trust" });
  }

  /** What disconnecting an agent changed for others. */
  async agentGone(name: string, { back, refunds }: { back: Task[]; refunds: Purchase[] }, by: string): Promise<void> {
    await Promise.all([
      ...back.filter((t) => t.ownerId !== by).map((t) => this.#inform(t.ownerId, { title: t.title, body: `${name} was disconnected, so this is yours again.`, tag: t.id })),
      ...refunds.map((p) => this.#inform(p.userId, { title: p.name, body: `${name} was disconnected, so you have your ${p.price} points back.`, tag: p.id })),
    ]);
  }

  /** A photo's result, for one that waited long enough that the person has probably put their phone away. */
  async checked(task: Task, passed: boolean, reason: string): Promise<void> {
    await this.#inform(task.ownerId, { title: task.title, body: `${passed ? "Photo passed." : "Not done yet."} ${reason}`.slice(0, 300), tag: task.id });
  }

  #name(userId: string): string {
    return this.#store.user(userId)?.name ?? "Someone";
  }
}
