import cities from "../lib/cities.json";
import L from "leaflet";
import { feature } from "topojson-client";
import type { Topology, GeometryCollection } from "topojson-specification";
import world from "world-atlas/countries-50m.json";

const topology = world as unknown as Topology;
const countries = feature(
  topology,
  topology.objects.countries as GeometryCollection,
);

export function addLocalMap(map: L.Map, coords: L.LatLngTuple[]) {
  L.geoJSON(countries, {
    style: {
      color: "#a4bcae",
      weight: 0.65,
      fillColor: "#e4edda",
      fillOpacity: 1,
    },
    onEachFeature: (f, layer) => {
      if (f.properties?.name)
        layer.bindTooltip(String(f.properties.name), { sticky: true });
    },
  })
    .addTo(map)
    .bringToBack();
  // Natural Earth populated places are ordered by population. Lay out only
  // visible labels and leave room for nearby photo pins.
  const labels = L.layerGroup().addTo(map);
  function drawLabels() {
    labels.clearLayers();
    const bounds = map.getBounds();
    const occupied = coords
      .filter((ll) => bounds.contains(ll))
      .map((ll) => map.latLngToContainerPoint(ll));
    for (const [name, lat, lon] of cities as [string, number, number][]) {
      const ll: L.LatLngTuple = [lat, lon];
      if (!bounds.contains(ll)) continue;
      const pixel = map.latLngToContainerPoint(ll);
      if (
        occupied.some(
          (p) => Math.abs(p.x - pixel.x) < 105 && Math.abs(p.y - pixel.y) < 32,
        )
      )
        continue;
      const label = document.createElement("span");
      label.textContent = name;
      const icon = L.divIcon({
        className: "city-label",
        html: label,
        iconSize: [106, 20],
        iconAnchor: [53, 10],
      });
      L.marker(ll, {
        icon,
        interactive: false,
        keyboard: false,
        zIndexOffset: -500,
      }).addTo(labels);
      occupied.push(pixel);
    }
  }
  drawLabels();
  map.on("moveend", drawLabels);
}
