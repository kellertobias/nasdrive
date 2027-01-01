import test from "node:test";
import assert from "node:assert/strict";
import {
  anchorTop,
  captureTime,
  layoutTimeline,
  oldestFirst,
  timelineAnchor,
  timelineWindow,
} from "../src/lib/pictureTimeline.ts";
import { monthTitle } from "../src/lib/photos.ts";

const group = (label, length) => ({
  label,
  items: Array.from({ length }, (_, i) => ({ path: label + "/" + i })),
});

test("the continuous map grid uses the whole first row and stays virtualized", () => {
  const layout = layoutTimeline([group("", 100_001)], 968, false);
  assert.equal(layout.sections[0].grid, 0);
  const { ranges: [range] } = timelineWindow(layout, 0, 640);
  assert.equal(range.y, 0);
  assert.ok(range.end <= 6 * layout.columns);
});

test("capture time, not the hash in the filename, decides order within a day", () => {
  const personal = { path: "Pictures/2023/12/31/x.jpg", captured: "" };
  const morning = { path: "2024/01/01/z.jpg", captured: "2024-01-01T10:00:00" };
  const evening = { path: "2024/01/01/a.jpg", captured: "2024-01-01T22:00:00" };
  assert.equal(captureTime(personal), "2023-12-31");
  assert.equal(monthTitle(personal.path), monthTitle(captureTime(personal)));
  assert.deepEqual([evening, personal, morning].sort(oldestFirst), [
    personal,
    morning,
    evening,
  ]);
});

test("scrubbing a single huge month mounts only a viewport plus a row on either side", () => {
  const layout = layoutTimeline([group("Jan", 100_001)], 968, false);
  assert.equal(layout.columns, 6);
  for (const fraction of [0, 0.1, 0.5, 0.99, 1]) {
    const top = (layout.height - 640) * fraction;
    const {
      ranges: [range],
    } = timelineWindow(layout, top, top + 640);
    assert.ok(range.end - range.start <= 7 * layout.columns);
    assert.ok(range.y <= Math.max(32, top));
    assert.ok(
      range.y +
        Math.ceil((range.end - range.start) / layout.columns) * layout.pitch >=
        top + 640,
    );
    if (!fraction) assert.equal(range.start, 0);
    if (fraction === 1) assert.equal(range.end, 100_001);
  }
});

test("a heading in overscan is not the toolbar month until it enters view", () => {
  const layout = layoutTimeline(
    [group("Jan", 18), group("Feb", 13), group("Mar", 8)],
    374,
    true,
  );
  const boundary = layout.sections[1].top;
  assert.equal(timelineWindow(layout, 100, boundary - 1).active, 0);
  assert.equal(timelineWindow(layout, 100, boundary + 30).active, 1);
  assert.equal(
    timelineWindow(layout, layout.height - 500, layout.height).active,
    2,
  );
});

test("an older picture stays anchored across a change of columns and new arrivals", () => {
  const groups = [group("Jan", 200), group("Feb", 250)];
  const layout = layoutTimeline(groups, 968, false);
  const y = layout.sections[1].grid + layout.pitch * 7 + 20;
  const anchor = timelineAnchor(layout, y);
  const narrow = layoutTimeline([...groups, group("Mar", 80)], 374, true);
  assert.deepEqual(timelineAnchor(narrow, anchorTop(narrow, anchor)), anchor);
  assert.equal(anchorTop(narrow, { ...anchor, path: "removed" }), undefined);
});
