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
  assert.deepEqual(locationOf({ exif: { GPSLatitude: "51.25", GPSLongitude: "-0.05" } }), [51.25, -0.05]);
  assert.equal(locationOf({ exif: { GPSLatitude: "", GPSLongitude: "7" } }), null);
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

import { groupLocations, pictureUrl } from "../src/lib/photos.ts";
test("city navigation groups nearby coordinates, including across the date line", () => {
  const geo = (path, GPSLatitude, GPSLongitude) => ({path,exif:{GPSLatitude,GPSLongitude}});
  const groups = groupLocations(
    [geo("a",51.21,7.1), geo("b",51.2,7.11), geo("c",0,179.9),geo("d",30,10),{path:"no gps"}],
    [["West",51.2,7],["East",51.2,7.12],["Island",0,-179.9]],
  );
  assert.deepEqual(groups.map(g => [g.label,[...g.paths]]), [
    ["East",["a","b"]],["Island",["c"]],["Other locations",["d"]],
  ]);
});
test("Pictures links preserve nested selections and reserved characters", () => {
  assert.equal(pictureUrl("albums", "A & B #2"), "/photos?album=A+%26+B+%232#albums");
  assert.equal(pictureUrl("map", "51,7"), "/photos?city=51%2C7#map");
  assert.equal(pictureUrl("people","person/1"), "/photos?person=person%2F1#people");
  assert.equal(pictureUrl("pictures"),"/photos");
});
