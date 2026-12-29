// @ts-check
// Changes on their way to the server, kept on the device until it has them. Both the page and the service worker load
// this, so changes can also go out after the app is closed.

(() => {
  /** @type {Promise<IDBDatabase> | undefined} */
  let opening;
  const open = () =>
    (opening ??= new Promise((done, fail) => {
      const req = indexedDB.open("getitdone", 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore("ops", { keyPath: "seq", autoIncrement: true });
        req.result.createObjectStore("kv");
      };
      req.onsuccess = () => done(req.result);
      req.onerror = () => fail(req.error);
    }));

  /** Run one transaction. `work` gets the two stores, and may return a request whose result is wanted. */
  async function tx(mode, work) {
    const db = await open();
    return new Promise((done, fail) => {
      const t = db.transaction(["ops", "kv"], mode);
      const req = work(t.objectStore("ops"), t.objectStore("kv"));
      t.oncomplete = () => done(req?.result);
      t.onerror = t.onabort = () => fail(t.error);
    });
  }

  const get = (key) => tx("readonly", (_, kv) => kv.get(key));
  const set = (key, value) => tx("readwrite", (_, kv) => kv.put(value, key));
  /** The changes still to send, oldest first. */
  const all = () => tx("readonly", (ops) => ops.getAll());
  const add = (op) => tx("readwrite", (ops) => ops.add(op));

  /** How long to wait for an answer. Without a limit, a server that can't be reached can leave a request hanging. */
  const ANSWER_MS = 8_000;
  const PHOTO_MS = 120_000;

  /** Fails, soon, when the server can't be reached: sending a photo has to be given much longer. */
  async function reach() {
    try {
      await fetch("/api/tasks", { signal: AbortSignal.timeout(ANSWER_MS) });
    } catch {
      throw Object.assign(new Error("The server can't be reached."), { offline: true });
    }
  }

  async function send(op) {
    const isBlob = op.body instanceof Blob;
    const res = await fetch(`/api/${op.path}`, {
      method: op.method,
      headers: {
        "x-getitdone": "1",
        "x-op": op.id,
        "x-me": op.me,
        "x-at": String(op.at),
        ...op.headers,
        ...(op.body ? { "content-type": isBlob ? op.body.type : "application/json" } : {}),
      },
      body: op.body ? (isBlob ? op.body : JSON.stringify(op.body)) : undefined,
      signal: AbortSignal.timeout(isBlob ? PHOTO_MS : ANSWER_MS),
    });
    // Anything else, such as an error page from a proxy, isn't an answer from the app
    const data = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
    return { status: data ? res.status : 503, data };
  }

  /**
   * Send what's waiting, in order. Stops at the first change that can't be delivered now. A change the server refuses
   * is dropped and noted under "problems", so it can't hold up the rest. Resolves to whether everything went,
   * and fails with `offline` set when the server can't be reached at all.
   */
  async function flush() {
    // Only one page or worker sends at a time, or changes could arrive out of order
    return navigator.locks.request("getitdone-outbox", async () => {
      const me = (await get("state"))?.me;
      // Changes left by someone else who used this device go when they're back
      const mine = (await all()).filter((op) => op.me === me);
      if (mine.length) await reach();
      for (const op of mine) {
        let answer;
        try {
          answer = await send(op);
        } catch {
          return false;
        }
        const { status, data } = answer;
        if (status === 401 || status === 408 || status === 429 || status >= 500) return false;
        const problems = (await get("problems")) ?? [];
        await tx("readwrite", (ops, kv) => {
          ops.delete(op.seq);
          if (status < 300) kv.put(data, "state");
          // Once one change to a task is refused, those after it usually are too: the first says why
          else if (!problems.some((p) => p.taskId === op.taskId)) kv.put([...problems, { taskId: op.taskId, title: op.title, message: data.error }], "problems");
        });
      }
      return true;
    });
  }

  self.Outbox = { get, set, all, add, flush, ANSWER_MS };
})();
