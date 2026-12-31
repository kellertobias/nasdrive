import { useEffect, useRef } from "react";
import cities from "../lib/cities.json";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { feature } from "topojson-client";
import type { Topology, GeometryCollection } from "topojson-specification";
import world from "world-atlas/countries-50m.json";
import { locationOf, title, type Photo } from "../lib/photos";

const topology = world as unknown as Topology;
const countries = feature(
  topology,
  topology.objects.countries as GeometryCollection,
);

export default function PictureMap({
  photos,
  open,
  small = false,
}: {
  photos: Photo[];
  open?: (photo: Photo) => void;
  small?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current) return;
    const map = L.map(ref.current, {
      attributionControl: false,
      scrollWheelZoom: false,
      zoomControl: !small,
      minZoom: 1,
      maxZoom: 14,
      preferCanvas: true,
      zoomAnimation: false,
    });
    map.setView([22, 0], 1);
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
    }).addTo(map);
    const coords: L.LatLngTuple[] = [];
    const locations = new Map<string, Photo[]>();
    for (const p of photos) {
      const ll = locationOf(p);
      if (!ll) continue;
      const key = ll.join(",");
      const list = locations.get(key) ?? [];
      list.push(p);
      locations.set(key, list);
    }
    for (const list of locations.values()) {
      const ll = locationOf(list[0])!;
      coords.push(ll);
      const dot = L.circleMarker(ll, {
        radius: small ? 6 : 9,
        color: "white",
        weight: 3,
        fillColor: "#236adc",
        fillOpacity: 1,
      }).addTo(map);
      const label = document.createElement("span");
      label.textContent =
        list.length === 1 ? title(list[0]) : list.length + " items";
      dot.bindTooltip(label);
      if (open) dot.on("click", () => open(list[0]));
    }
    if (coords.length)
      map.fitBounds(coords, { maxZoom: small ? 4 : 6, padding: [20, 20] });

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
            (p) =>
              Math.abs(p.x - pixel.x) < 105 && Math.abs(p.y - pixel.y) < 32,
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
    const observer = new ResizeObserver(() => map.invalidateSize());
    observer.observe(ref.current);
    return () => {
      observer.disconnect();
      map.remove();
    };
  }, [photos, open, small]);
  return (
    <div
      className={"picture-map" + (small ? " mini" : "")}
      ref={ref}
      aria-label="Photo locations"
    />
  );
}
