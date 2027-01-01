import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { PictureThumbnails } from "../src/lib/pictureThumbnails.ts";

test("visible tiles share work and release slots on cancellation", async (t) => {
  globalThis.window = globalThis;
  t.after(() => delete globalThis.window);
  const started = [];
  const finish = new Map();
  t.mock.method(globalThis, "fetch", (url, { signal }) => {
    started.push(url);
    return new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
      finish.set(url, () =>
        resolve(
          new Response("data", {
            headers: { "content-type": "image/jpeg" },
          }),
        ),
      );
    });
  });
  const queue = new PictureThumbnails();
  const results = [];
  const receive = (blob) => results.push(blob?.size);
  queue.watch("skipped", receive)();
  const remove = Array.from({ length: 7 }, (_, i) =>
    queue.watch(String(i), receive),
  );
  const other = queue.watch("0", (blob) => receive(blob));
  await delay(120);
  assert.deepEqual(started, ["0", "1", "2", "3", "4"]);
  remove[0]();
  remove[6]();
  remove[1]();
  await delay(10);
  assert.deepEqual(started, ["0", "1", "2", "3", "4", "5"]);
  for (const complete of finish.values()) complete();
  await delay(10);
  assert.deepEqual(results, [4, 4, 4, 4, 4]);
  other();
  queue.watch("0", receive)();
  assert.equal(results.length, 6);
  assert.equal(started.length, 6);
});
