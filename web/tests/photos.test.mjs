import test from "node:test";
import assert from "node:assert/strict";
import { dayGroups, movie } from "../src/lib/photos.ts";

test("album membership is path-based, favorites and tag search combine with dates", () => {
  const first = {
    path: "2024/01/01/file.jpg",
    name: "Snow.jpg",
    favorite: false,
    tags: "Hike, Family",
    captured: "2024-01-01",
  };
  const second = {
    ...first,
    path: "2024/01/02/file.jpg",
    favorite: true,
    captured: "2024-01-02",
  };
  const photos = [first, second];
  assert.deepEqual(
    [...dayGroups(photos, { paths: [first.path] }, false, "").values()],
    [[first]],
  );
  assert.equal(dayGroups(photos, { paths: [] }, false, "").size, 0);
  assert.deepEqual(
    [
      ...dayGroups(
        photos,
        undefined,
        true,
        "HIKE family snow 2024/01",
      ).values(),
    ],
    [[second]],
  );
  assert.equal(dayGroups(photos, undefined, true, "01-01").size, 0);
  assert.equal(movie("IMG.MOV"), true);
  assert.equal(movie("IMG.mp4.jpg"), false);
});

import {
  duplicateGroups,
  locationOf,
  monthTitle,
  peopleIn,
  sections,
} from "../src/lib/photos.ts";
test("Pictures sidebar order and monthly headings", () => {
  assert.deepEqual(
    sections.map((s) => s[1]),
    ["Albums", "Map", "Favorites", "Duplicates", "Recently deleted", "People"],
  );
  assert.equal(monthTitle("2024/01/01"), monthTitle("2024/01/31"));
  assert.notEqual(monthTitle("2024/01/01"), monthTitle("2025/01/01"));
});
test("locations accept zero and reject out-of-range data", () => {
  assert.deepEqual(
    locationOf({ exif: { GPSLatitude: 0, GPSLongitude: 0 } }),
    [0, 0],
  );
  assert.equal(
    locationOf({ exif: { GPSLatitude: 91, GPSLongitude: 0 } }),
    null,
  );
  assert.equal(locationOf({ exif: {} }), null);
});
test("duplicate groups include pre-index matches and exclude singletons", () => {
  const a = { checksum: "x", visual: "same" },
    b = { checksum: "x" },
    c = { checksum: "y", visual: "same" };
  assert.deepEqual(duplicateGroups([a, b, c, { checksum: "z" }]), [[a, b, c]]);
});
test("merged faces in a single frame count as one picture", () => {
  const face = { id: "a", name: "Ada" };
  assert.equal(
    peopleIn([{ faces: [face, face] }, { faces: [face] }])[0].count,
    2,
  );
});
