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
  assert.equal(movie("IMG.M4V"), true);
  assert.equal(movie("IMG.mp4.jpg"), false);
});

import {
  duplicateGroups,
  locationOf,
  monthTitle,
  peopleIn,
  sections,
  availableSections,
  visualDistance,
} from "../src/lib/photos.ts";
test("Pictures sidebar order and monthly headings", () => {
  assert.deepEqual(
    sections.map((s) => s[1]),
    ["Albums", "Map", "Favorites", "Hidden pictures", "Duplicates", "Recently deleted", "People"],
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
import { rankCities } from "../src/lib/pictureCities.ts";
test("top cities weight every visible capture by 95% per completed month", () => {
  const now = new Date("2026-03-03T14:00:00Z");
  const berlin = Array.from({length: 200}, (_, i) => ({path: "a" + i, captured: "2016-03-03"}));
  const frankfurt = Array.from({length: 10}, (_, i) => ({path: "b" + i, captured: "2026-02-24"}));
  const groups = [
    {id: "a", label: "Berlin", paths: new Set(berlin.map(p => p.path))},
    {id: "b", label: "Frankfurt", paths: new Set(frankfurt.map(p => p.path))},
    {id: "other", label: "Other locations", paths: new Set(["remote"])},
  ];
  const ranked = rankCities(groups, [...berlin, ...frankfurt, {path: "remote", captured: "2026-03-03"}], now);
  assert.deepEqual(ranked.map(c => [c.label, c.count]), [["Frankfurt", 10], ["Berlin", 200]]);
  assert.ok(Math.abs(ranked[1].score - 200 * 0.95 ** 120) < 1e-10);
  assert.equal(ranked[0].score, 10);
  assert.equal(rankCities(groups, [berlin[0]], now).length, 1);
});
test("city scores combine ages, use the library date, and never boost future items", () => {
  const photos = [
    {path: "Pictures/2026/01/31/a.png", captured: ""},
    {path: "b.mp4", captured: "2026-02-12"},
    {path: "c.jpg", captured: "2030-01-15"},
  ];
  const groups = [{id: "one", label: "One", paths: new Set(photos.map(p => p.path))}];
  const [city] = rankCities(groups, photos, new Date("2026-02-28T00:00:00Z"));
  assert.equal(city.score, 2.95);
  assert.equal(city.cover, "c.jpg");
});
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

test("map stacks split by zoom and include every located item once", async () => {
  const { clusterPhotos } = await import("../src/lib/pictureClusters.ts");
  const items = Array.from({ length: 12 }, (_, i) => ({
    path: "Pictures/" + i + ".jpg",
    exif: { GPSLatitude: "51.2", GPSLongitude: i < 6 ? "7.1" : "7.1005" },
  }));
  const overview = clusterPhotos([...items, { path: "no-location" }], 15);
  assert.equal(overview.length, 1);
  assert.deepEqual(overview[0].items, items);
  const close = clusterPhotos(items, 18);
  assert.deepEqual(close.map((s) => s.items.length), [6, 6]);
  assert.deepEqual(close.flatMap((s) => s.items), items);
  assert.notEqual(close[0].id, close[1].id);
});

test("key face wins over size and search combines predictions and names", () => {
  const face = { id:"one", name:"Alex", bounds:[0,0,.7,.7] };
  const photos = [
    {path:"2022/09/01/a.jpg", faces:[face], tags:"holiday"},
    {path:"2023/10/02/b.jpg", faces:[{...face,key:true,bounds:[0,0,.2,.2]}], labels:"soccer ball"},
  ];
  assert.equal(peopleIn(photos)[0].photo.path,photos[1].path);
  assert.deepEqual([...dayGroups(photos,undefined,false,"alex soccer").values()],[[photos[1]]]);
});

test("the shipped web and iOS city list distinguishes Darmstadt from Frankfurt", async () => {
  const { readFile } = await import("node:fs/promises");
  const cities = JSON.parse(await readFile(new URL("../src/lib/cities.json", import.meta.url), "utf8"));
  const at = (path,GPSLatitude,GPSLongitude) => ({path,exif:{GPSLatitude,GPSLongitude}});
  const groups = groupLocations([
    at("centre",49.872,8.65), at("east",49.876,8.668), at("south",49.82,8.65),
    at("frankfurt",50.11,8.68), at("airport",50.04,8.56)
  ],cities);
  assert.deepEqual(groups.map(g => [g.label,[...g.paths]]), [
    ["Darmstadt",["centre","east","south"]],["Frankfurt",["frankfurt","airport"]]
  ]);
});

import { exifMatch, matchesExif } from "../src/lib/photos.ts";
test("EXIF match uses exact values and camera make with model", () => {
  const source = {exif:{Make:"Alpha",Model:"X1",ISO:200}};
  const camera = exifMatch(source,"Model");
  assert.equal(matchesExif({exif:{Make:" alpha ",Model:"X1"}},camera),true);
  assert.equal(matchesExif({exif:{Make:"Beta",Model:"X1"}},camera),false);
  assert.equal(matchesExif({exif:{Make:"Alpha",Model:"X10"}},camera),false);
  assert.equal(matchesExif({exif:{ISO:"200"}},exifMatch(source,"ISO")),true);
  assert.equal(matchesExif({exif:{}},exifMatch(source,"ISO")),false);
});


test("conditional navigation and near matches are distinct from byte matches", () => {
  const a = { path: "a", checksum: "one", visual: "1234567890abcdef" };
  const b = { path: "b", checksum: "two", visual: "1234567890abcdee", hidden: true };
  const c = { path: "c", checksum: "three", visual: "fedcba0987654321", favorite: true };
  assert.equal(visualDistance(a,b), 1);
  assert.deepEqual(duplicateGroups([a,b,c]), [[a,b]]);
  assert.deepEqual(availableSections([a]).map(s=>s[0]), ["albums","map","deleted","people"]);
  assert.deepEqual(availableSections([a,b,c]), sections);
});
