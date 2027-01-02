import { PictureThumbnails } from "../lib/pictureThumbnails";
import { useViewStore } from "../state/view";
import {
  PersonInfo,
  PersonName,
  PictureDetails,
  PicturePicker,
  type Picker,
} from "../components/PictureInspector";
import { PictureTimeline } from "../components/PictureTimeline";
import {
  captureTime,
  oldestFirst,
  type PhotoGroup,
} from "../lib/pictureTimeline";
import { PictureImport } from "../components/PictureImport";
import { PictureTypeFilter } from "../components/PictureTypeFilter";
import { getExternalDropFiles, hasExternalFileDrag } from "../lib/fileDrag";
import { useGlobalDragCleanup } from "../lib/dragState";
import { ShareDialog } from "../components/ShareDialog";
import {
  browserDevice,
  usePictureSettings,
  useCityGroups,
  isMedia,
  saveSource,
} from "../lib/pictureSettings";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import {
  lazy,
  Suspense,
  useCallback,
  useEffectEvent,
  useState,
  useRef,
  useEffect,
  useMemo,
} from "react";
import api, { apiFetch } from "../api/client";
import { Icon } from "../components/Icon";
import { TopBar } from "../components/TopBar";
import {
  dayGroups,
  exifMatch,
  matchesExif,
  type ExifMatch,
  pictureUrl,
  type MediaKind,
  sections,
  type Section,
  duplicateGroups,
  visualDistance,
  availableSections,
  locationOf,
  monthTitle,
  peopleIn,
  movie,
  title,
  type Library,
  type Photo,
} from "../lib/photos";
import { PicturesNav } from "../components/PicturesNav";
import { rankCities } from "../lib/pictureCities";
import type { MapCamera } from "../components/PictureMap";
import { clusterPhotos } from "../lib/pictureClusters";
import { FolderTree } from "../components/FolderTree";
import { PictureViewer, Portrait } from "../components/PictureViewer";
import type { UserInfo } from "../api/client";
import "../styles/photos.css";
const PictureMap = lazy(() => import("../components/PictureMap"));
function Sidebar({
  user,
  children,
}: {
  user?: UserInfo | null;
  children: React.ReactNode;
}) {
  return (
    <aside className="folder-tree-scroll">
      <FolderTree
        roots={user?.roots ?? []}
        activeRoot=""
        activePath=""
        customLinks={user?.custom_links}
        onNavigate={(key, path) => {
          window.location.href =
            "/r/" +
            encodeURIComponent(key) +
            "/" +
            path.split("/").map(encodeURIComponent).join("/");
        }}
        pictures={children}
      />
    </aside>
  );
}
function initialSection(): Section {
  const hash = window.location.hash.slice(1);
  return (
    sections.find(([key]) => key === hash)?.[0] ??
    (hash === "new" ? "albums" : "pictures")
  );
}
function mapSelection(params: URLSearchParams) {
  const spot = params.get("spot");
  return spot ? "spot:" + spot : params.get("city") || "";
}
export const Route = createFileRoute("/photos")({ component: Photos });
const noExclusions: MediaKind[] = [];
function mediaKind(photo: Photo): MediaKind {
  return photo.kind ?? (movie(photo.path) ? "video" : "other");
}
const endpoint = (root: string) => "/api/photos/" + encodeURIComponent(root);
const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
function Photos() {
  const width = useViewStore((s) => s.sidebarWidth);
  const { data: user } = useQuery({
    queryKey: ["me"],
    queryFn: api.me,
    retry: false,
  });
  const settings = usePictureSettings();
  const root = settings.data?.root || "";
  const current = user?.roots.find((r) => r.key === root);
  const [busy, setBusy] = useState(false);
  return (
    <div
      className="photos-shell"
      style={{ "--pictures-nav-width": width + "px" } as React.CSSProperties}
    >
      {!current && <TopBar user={user ?? null} currentRoot={root} />}
      {settings.error && <p role="alert">{message(settings.error)}</p>}
      {current ? (
        <Gallery
          key={JSON.stringify([user?.user_id, root, settings.data?.mode])}
          user={user}
          root={root}
          writable={current.caps.write}
          busy={busy}
          setBusy={setBusy}
        />
      ) : (
        !settings.isPending && (
          <div className="photos-layout">
            <Sidebar user={user}>
              <PicturesNav section={initialSection()} />
            </Sidebar>
            <main className="photos-empty">
              <Icon name="image" size={48} />
              <h1>Pictures is not available</h1>
              {user?.is_admin ? (
                <a href="/profile#pictures">Configure Pictures in Settings</a>
              ) : (
                <p>Ask an administrator for access to the picture library.</p>
              )}
            </main>
          </div>
        )
      )}
    </div>
  );
}

function Thumb({
  queue,
  root,
  path,
  width = 480,
  checksum,
}: {
  queue: PictureThumbnails;
  root: string;
  path: string;
  width?: number;
  checksum?: string;
}) {
  const tile = useRef<HTMLDivElement>(null);
  const url =
    api.thumbnailUrl(root, path, width, undefined, 0, "jpeg") +
    (checksum ? "&v=" + encodeURIComponent(checksum) : "");
  const [result, setResult] = useState<{ url: string; src: string }>();
  useEffect(() => {
    let stop: (() => void) | undefined;
    let src = "";
    let disposed = false;
    const observer = new IntersectionObserver((entries) => {
      if (disposed) return;
      if (!entries[entries.length - 1].isIntersecting) {
        stop?.();
        stop = undefined;
      } else if (!stop && !src) {
        stop = queue.watch(url, (blob) => {
          src = blob ? URL.createObjectURL(blob) : "";
          setResult({ url, src });
        });
      }
    });
    observer.observe(tile.current!);
    return () => {
      disposed = true;
      observer.disconnect();
      stop?.();
      if (src) URL.revokeObjectURL(src);
    };
  }, [queue, url]);
  return (
    <div ref={tile} className="picture-thumbnail">
      {result?.url === url &&
        (result.src ? (
          <img
            decoding="async"
            alt=""
            src={result.src}
            onError={() => setResult({ url, src: "" })}
          />
        ) : (
          <span className="photos-fallback">
            <Icon name={movie(path) ? "video" : "image"} />
            No preview
          </span>
        ))}
    </div>
  );
}

function Similarity({
  comparison,
}: {
  comparison: { exact: boolean; identical: boolean; distance: number };
}) {
  const { exact, identical, distance } = comparison;
  const label = exact
    ? "Byte-identical files"
    : identical
      ? "Identical pixels"
      : distance <= 6
        ? "Similar pictures"
        : "Different pictures";
  const fill = identical ? 100 : Math.max(0, 100 - (distance * 100) / 24);
  return (
    <span
      className="picture-similarity"
      title={label}
      aria-label={label}
      role="img"
    >
      {exact ? (
        <Icon name="alertTriangle" size={20} />
      ) : (
        <span
          className="similarity-bar"
          data-match={
            identical ? "identical" : distance <= 6 ? "similar" : "different"
          }
        >
          <span style={{ width: fill + "%" }} />
        </span>
      )}
    </span>
  );
}

function Gallery({
  user,
  root,
  writable,
  busy,
  setBusy,
}: {
  root: string;
  user?: UserInfo | null;
  writable: boolean;
  busy: boolean;
  setBusy: (busy: boolean) => void;
}) {
  const [thumbnails] = useState(() => new PictureThumbnails());
  const url = endpoint(root);
  const [params] = useState(() => new URLSearchParams(location.search));
  const [section, setSection] = useState<Section>(initialSection);
  const [album, setAlbum] = useState(
    section === "albums" ? params.get("album") || "" : "",
  );
  const [picker, setPicker] = useState<Picker>();
  const [person, setPerson] = useState(
    section === "people" ? params.get("person") || "" : "",
  );
  const [city, setCity] = useState(
    section === "map" ? mapSelection(params) : "",
  );
  const camera = useRef<MapCamera | null>(null);
  const [pickedSpot, setPickedSpot] = useState<{
    id: string;
    paths: Set<string>;
  }>();
  const spot = city.startsWith("spot:");
  const overview = section === "map" && !city;
  const placeDetail = section === "map" && !!city;
  const favorites = section === "favorites",
    deleted = section === "deleted";
  const scroller = useRef<HTMLElement>(null);
  const [monthHost, setMonthHost] = useState<HTMLDivElement | null>(null);
  function closeMenus() {
    document.getElementById("picture-types")?.hidePopover?.();
    document.getElementById("picture-options")?.hidePopover?.();
  }
  const [matching, setMatching] = useState<ExifMatch & { label: string }>();
  const [override, setOverride] = useState<MediaKind[]>();
  function changeFilter(hidden?: MediaKind[]) {
    setOverride(hidden);
    setSelected([]);
    setViewer("");
  }
  const [search, setSearch] = useState("");
  const [selected, updateSelection] = useState<string[]>([]);
  const [previewPath, setPreviewPath] = useState("");
  const [detailsRevision, setDetailsRevision] = useState(0);
  const anchor = useRef("");
  function setSelected(paths: string[], start = paths[0] ?? "") {
    setPreviewPath("");
    anchor.current = start;
    updateSelection(paths);
  }
  function inspect(path: string) {
    updateSelection([]);
    anchor.current = path;
    setPreviewPath(path);
  }
  // Keep the grid under the pointer until a possible double click has landed.
  const hasDetails = !!previewPath || selected.length > 0;
  const [inspecting, setInspecting] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(
      () => setInspecting(hasDetails),
      hasDetails ? 320 : 0,
    );
    return () => window.clearTimeout(timer);
  }, [hasDetails]);
  const [viewer, setViewer] = useState("");
  useEffect(() => {
    function restoreMap() {
      if (location.hash !== "#map" || location.pathname !== "/photos") return;
      setCity(mapSelection(new URLSearchParams(location.search)));
      setSection("map");
      setMatching(undefined);
      setAlbum("");
      setPerson("");
      setSelected([]);
      setViewer("");
    }
    window.addEventListener("popstate", restoreMap);
    return () => window.removeEventListener("popstate", restoreMap);
  }, []);
  const [notice, setNotice] = useState("");
  const [lastImport, setLastImport] = useState<Set<string>>();
  const [error, setError] = useState("");
  const [drag, setDrag] = useState(false);
  useGlobalDragCleanup(useCallback(() => setDrag(false), []));
  const { data: settings, refetch: refreshSettings } = usePictureSettings();
  const defaults = settings?.hiddenKinds ?? noExclusions;
  const hidden = override ?? (matching ? noExclusions : defaults);
  const canShare = !!user?.roots.find((r) => r.key === root)?.caps.share;
  const [sharing, setSharing] = useState<{
    path: string;
    album: boolean;
  } | null>(null);
  const sources =
    user?.roots.filter(
      (r) => r.caps.read && (r.key === root || r.caps.share),
    ) || [];
  const from = sources.find((r) => r.key === params.get("from"))?.key;
  const [sourceRoot, setSourceRoot] = useState(from || root);
  const [single, setSingle] = useState(
    from && params.get("kind") === "file" ? params.get("path") : "",
  );
  const [source, setSource] = useState<string | null>(() =>
    writable && (from || params.has("browse"))
      ? single
        ? single.split("/").slice(0, -1).join("/")
        : params.get("path") || ""
      : null,
  );
  const [includeNested, setNested] = useState(false);
  const [remember, setRemember] = useState(true);
  const [sourceError, setSourceError] = useState("");
  async function pinSource() {
    if (!canRemember || source === null) return;
    setBusy(true);
    setSourceError("");
    try {
      await saveSource(root, { root: sourceRoot, path: source }, false);
      await refreshSettings();
    } catch (e) {
      setSourceError(message(e));
    } finally {
      setBusy(false);
    }
  }
  function closeImport() {
    setSource(null);
    setSingle("");
    window.history.replaceState(
      null,
      "",
      pictureUrl(section, album || person || city),
    );
  }
  function openSource(r: string, path: string) {
    setSingle("");
    setSourceError("");
    setSourceRoot(r);
    setSource(path);
  }

  const [job, setJob] = useState<AbortController | null>(null);
  const [dialog, setDialog] = useState<{
    label: string;
    initial?: string;
    hint?: string;
    submit: (value: string) => Promise<void>;
  } | null>(null);
  const {
    data,
    error: loadError,
    isLoading,
    refetch,
  } = useQuery({
    queryKey: ["photos", root, settings?.mode],
    queryFn: () => apiFetch<Library>(url),
    refetchInterval: busy || dialog || viewer ? false : 60000,
  });
  const active = data?.albums.find((a) => a.name === album);
  const people = useMemo(
    () => (section === "people" ? peopleIn(data?.photos || []) : []),
    [data, section],
  );
  const cities = useCityGroups(data?.photos, section === "map" && !spot);
  const currentCity = cities.groups.find((group) => group.id === city);
  const currentPerson = people.find((p) => p.face.id === person);
  const albums = section === "albums" && !active,
    peopleIndex = section === "people" && !person;
  const duplicate = section === "duplicates";
  const navigation = useMemo(
    () => availableSections(data?.photos),
    [data?.photos],
  );
  const groups = useMemo(
    () => (duplicate ? duplicateGroups(data?.photos || []) : []),
    [data, duplicate],
  );
  const filtered = useMemo(() => {
    if (albums || peopleIndex) return [];
    let items = deleted
      ? (data?.deleted ?? [])
      : duplicate
        ? groups.flat()
        : (data?.photos ?? []);
    if (section === "pictures") items = items.filter((p) => !p.hidden);
    if (section === "hidden") items = items.filter((p) => p.hidden);
    if (matching) items = items.filter((p) => matchesExif(p, matching));
    if (section === "pictures" && !hidden.length && !search.trim())
      return items.slice().sort(oldestFirst);
    if (hidden.length)
      items = items.filter((p) => !hidden.includes(mediaKind(p)));
    if (section === "map")
      items =
        city && !spot
          ? items.filter((p) => currentCity?.paths.has(p.path))
          : items.filter(locationOf);
    if (person)
      items = items.filter((p) => p.faces.some((f) => f.id === person));
    const filtered = Array.from(
      dayGroups(items, active, favorites, search).values(),
    ).flat();
    if (duplicate || deleted) {
      const paths = new Set(filtered.map((p) => p.path));
      return items.filter((p) => paths.has(p.path));
    }
    return section === "pictures" ? filtered.sort(oldestFirst) : filtered;
  }, [
    matching,
    albums,
    peopleIndex,
    active,
    data,
    deleted,
    duplicate,
    groups,
    section,
    city,
    spot,
    currentCity,
    person,
    favorites,
    search,
    hidden,
  ]);
  const visible = useMemo(() => {
    if (!spot) return filtered;
    // Retain the selected stack when a search hides its cover or a new
    // picture changes the clustering order while the gallery is open.
    if (pickedSpot?.id === city)
      return filtered.filter((p) => pickedSpot.paths.has(p.path));
    const zoom = Number(city.split(":")[1]);
    if (!Number.isInteger(zoom) || zoom < 1 || zoom > 19) return [];
    return (
      clusterPhotos(filtered, zoom).find((s) => s.id === city)?.items ?? []
    );
  }, [spot, filtered, city, pickedSpot]);
  const topCities = useMemo(
    () =>
      section === "map" && !city ? rankCities(cities.groups, visible) : [],
    [section, city, cities.groups, visible],
  );
  const selectedPaths = useMemo(() => new Set(selected), [selected]);
  const index = viewer ? visible.findIndex((p) => p.path === viewer) : -1;
  const focus = visible[index];
  const targets = focus ? [focus.path] : previewPath ? [previewPath] : selected;
  const item =
    focus ??
    (targets.length === 1
      ? (deleted ? data?.deleted : data?.photos)?.find(
          (p) => p.path === targets[0],
        )
      : undefined);
  const sourceList = useQuery({
    queryKey: ["photo-source", sourceRoot, source],
    enabled: source !== null,
    queryFn: () => api.listDirectory(sourceRoot, source || ""),
  });
  const contents = sourceList.data?.entries || [];
  const candidates = contents.filter((e) => !e.is_dir && isMedia(e.name));
  const canRemember =
    source !== null &&
    !single &&
    (sourceRoot !== root ||
      (source !== "" && !(root === "~" && source === "Pictures")));
  const saved = settings?.sources?.some(
    (s) => s.root === sourceRoot && s.path === source,
  );
  const duplicateCandidates = useMemo(
    () => groups.map((group) => group.map((p) => p.path)),
    [groups],
  );
  const review = useQuery({
    queryKey: ["picture-duplicates", root, settings?.mode, duplicateCandidates],
    enabled: duplicate && duplicateCandidates.length > 0,
    staleTime: 60000,
    retry: false,
    queryFn: async ({ signal }) => {
      const matches: { keep: string; other: string; exact: boolean }[] = [];
      let skipped = 0;
      // Keep individual requests short for large libraries and stop when
      // leaving Duplicates. No originals are transferred to the browser.
      for (let i = 0; i < duplicateCandidates.length; i += 6) {
        const batch = await apiFetch<{
          matches: typeof matches;
          skipped: number;
        }>(url + "/duplicates", {
          method: "POST",
          signal,
          body: JSON.stringify({ groups: duplicateCandidates.slice(i, i + 6) }),
        });
        matches.push(...batch.matches);
        skipped += batch.skipped;
      }
      return { matches, skipped };
    },
  });
  const verified = useMemo(() => {
    const paths = new Set<string>();
    for (const match of review.data?.matches ?? []) {
      if (!match.exact) {
        paths.add(match.keep);
        paths.add(match.other);
      }
    }
    return paths;
  }, [review.data]);
  const comparisons = useMemo(() => {
    const result = new Map<
      string,
      { exact: boolean; identical: boolean; distance: number }
    >();
    const selectedPair =
      !duplicate && selected.length === 2
        ? (data?.photos ?? []).filter((p) => selectedPaths.has(p.path))
        : [];
    const pairs = selectedPair.length === 2 ? [selectedPair] : groups;
    for (const group of pairs) {
      const first = group[0];
      for (const photo of group) {
        const reference = photo === first ? group[1] : first;
        const exact =
          !!photo.checksum &&
          group.some(
            (other) => other !== photo && other.checksum === photo.checksum,
          );
        result.set(photo.path, {
          exact,
          identical: verified.has(photo.path),
          distance: visualDistance(photo, reference),
        });
      }
    }
    return result;
  }, [groups, verified, duplicate, selected, selectedPaths, data?.photos]);
  const timeline = useMemo(() => {
    // Keep virtual rows on Map, but fill a single grid across all dates.
    if (section === "map")
      return city && visible.length
        ? [{ label: "", short: "", compact: "", items: visible }]
        : [];
    const labels = new Map<string, string>();
    groups.forEach((g, i) => {
      const match = g.every((t) => t.checksum && t.checksum === g[0].checksum)
        ? "Exact matches"
        : g.every((t) => verified.has(t.path))
          ? "Identical content"
          : "Similar pictures";
      for (const p of g) labels.set(p.path, match + " · " + (i + 1));
    });
    const result = new Map<string, PhotoGroup>();
    for (const p of visible) {
      const removed = deleted ? new Date(p.deletedAt) : null;
      const key = duplicate
        ? labels.get(p.path)!
        : removed
          ? removed.getFullYear() +
            "-" +
            String(removed.getMonth() + 1).padStart(2, "0")
          : (section === "pictures"
              ? captureTime(p)
              : p.path.replace(/^Pictures\//, "")
            ).slice(0, 7);
      let group = result.get(key);
      if (!group) {
        const label = duplicate ? key : monthTitle(key);
        group = {
          label,
          short: section === "pictures" ? monthTitle(key, "short") : label,
          compact: key.slice(5, 7) + "/" + key.slice(2, 4),
          items: [],
        };
        result.set(key, group);
      }
      group.items.push(p);
    }
    return [...result.values()];
  }, [visible, duplicate, deleted, groups, section, city, verified]);
  function show(
    name = "",
    view: Section = name ? "albums" : "pictures",
    id = "",
  ) {
    setMatching(undefined);
    setSection(view);
    if (!busy) {
      setNotice("");
      setLastImport(undefined);
      setError("");
    }
    setPerson(view === "people" ? id : "");
    setCity(view === "map" ? id : "");
    setAlbum(name);
    setSelected([]);
    if (section !== "map" || view !== "map") setSearch("");
    setViewer("");
    const main = scroller.current;
    if (main) main.scrollTop = view === "pictures" ? main.scrollHeight : 0;
    const url = pictureUrl(view, name || id);
    if (overview && view === "map" && id) {
      history.pushState({ ...history.state, picturePlace: true }, "", url);
    } else {
      history.replaceState({ ...history.state, picturePlace: false }, "", url);
    }
  }
  function next(offset: number) {
    setViewer(
      visible[(index + offset + visible.length) % visible.length]?.path || "",
    );
  }
  useEffect(() => {
    if (!focus || dialog || picker) return;
    const handler = (event: KeyboardEvent) => {
      if (
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLSelectElement
      )
        return;
      if (sharing) return;
      if (event.key === "Escape") setViewer("");
      if (event.key === "ArrowLeft")
        setViewer(visible[(index - 1 + visible.length) % visible.length].path);
      if (event.key === "ArrowRight")
        setViewer(visible[(index + 1) % visible.length].path);
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [focus, index, visible, dialog, sharing, picker]);
  async function perform(task: () => Promise<void>, keepSelection = false) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    setLastImport(undefined);
    try {
      await task();
      setDialog(null);
      if (!keepSelection) setSelected([]);
    } catch (e) {
      setError(message(e));
    } finally {
      await refetch();
      setBusy(false);
    }
  }
  const change = (
    action: string,
    fields: Record<string, string | boolean | string[]> = {},
  ) =>
    apiFetch<void>(url, {
      method: "POST",
      body: JSON.stringify({ action, ...fields }),
    });
  async function edit(
    action: string,
    fields: Record<string, string | boolean> = {},
  ) {
    for (const path of targets) await change(action, { path, ...fields });
  }
  async function ingest(files: (File | string)[], folder = false) {
    if ((!folder && !files.length) || !writable || busy) return;
    if (source !== null) closeImport();
    const controller = new AbortController();
    setJob(controller);
    await perform(async () => {
      if (folder && source !== null) {
        if (canRemember && remember && !saved) {
          await saveSource(root, { root: sourceRoot, path: source }, false);
          await refreshSettings();
        }
        if (includeNested) {
          const pending = [source];
          files = [];
          let count = 0;
          while (pending.length) {
            if (controller.signal.aborted) {
              setNotice("Stopped");
              return;
            }
            if (++count > 2000)
              throw new Error("Too many folders. Choose a smaller source.");
            const dir = pending.pop()!;
            setNotice(
              "Checking folder " + count + " · " + files.length + " items",
            );
            for (const e of (await api.listDirectory(sourceRoot, dir))
              .entries) {
              const path = [dir, e.name].filter(Boolean).join("/");
              if (e.is_dir) pending.push(path);
              else if (isMedia(e.name)) files.push(path);
            }
          }
        }
      }
      const failures: string[] = [];
      const imported = new Set<string>();
      let done = 0,
        duplicates = 0;
      for (const file of files) {
        if (controller.signal.aborted) break;
        const params = new URLSearchParams();
        if (active) params.set("album", active.name);
        if (typeof file === "string") {
          params.set("source", file);
          params.set("source_root", sourceRoot);
        } else {
          params.set("name", file.name);
          params.set(
            "device",
            localStorage.getItem("picture-device")?.trim() || browserDevice(),
          );
          if (file.lastModified)
            params.set(
              "date",
              new Date(file.lastModified).toISOString().slice(0, 10),
            );
        }
        setNotice("Importing " + (done + 1) + " of " + files.length);
        try {
          const result = await fetch(url + "/import?" + params, {
            method: "POST",
            headers: { "X-NasFiles-Request": "1" },
            body: typeof file === "string" ? null : file,
            signal: controller.signal,
            redirect: "error",
          });
          if (!result.ok)
            throw new Error(result.statusText || String(result.status));
          const { path, duplicate } = await result.json();
          if (duplicate) duplicates++;
          imported.add(path);
        } catch (e) {
          if (controller.signal.aborted) break;
          failures.push(
            (typeof file === "string" ? file : file.name) +
              " (" +
              message(e) +
              ")",
          );
        }
        done++;
      }
      if (imported.size) setLastImport(imported);
      setNotice(
        (controller.signal.aborted ? "Stopped. " : "") +
          (done - failures.length - duplicates) +
          " imported · " +
          duplicates +
          " already in the library",
      );
      if (failures.length)
        setError(
          failures.length + " failed. " + failures.slice(0, 3).join(", "),
        );
    });
    setJob(null);
  }
  function toggle(path: string, includePreview = false) {
    const current =
      includePreview && previewPath && previewPath !== path
        ? [previewPath]
        : selected;
    const next = current.includes(path)
      ? current.filter((value) => value !== path)
      : [...current, path];
    setSelected(next, next.includes(path) ? path : next.at(-1));
  }
  function selectRange(path: string, additive: boolean) {
    // Use the display order, including rows outside the virtual viewport.
    const paths = timeline.flatMap((group) => group.items.map((p) => p.path));
    const start = paths.indexOf(anchor.current);
    const end = paths.indexOf(path);
    if (start < 0 || end < 0) {
      toggle(path);
      return;
    }
    const range = paths.slice(Math.min(start, end), Math.max(start, end) + 1);
    setSelected(
      additive ? [...new Set([...selected, ...range])] : range,
      anchor.current,
    );
  }
  function newAlbum() {
    setDialog({
      label: "New album",
      initial: "",
      submit: async (name) => {
        await change("album", { name });
        if (selected.length || focus) await edit("add", { name });
        show(name);
      },
    });
  }
  const launchNew = useEffectEvent(newAlbum);
  const initialDialog = useRef(location.hash === "#new");
  useEffect(() => {
    if (initialDialog.current && writable) {
      initialDialog.current = false;
      const id = window.setTimeout(() => launchNew(), 0);
      return () => {
        clearTimeout(id);
        initialDialog.current = true;
      };
    }
  }, [writable]);
  async function analyze() {
    const controller = new AbortController();
    setJob(controller);
    await perform(async () => {
      const missing = (data?.photos || []).filter(
        (p) => !p.indexed || (data?.faceDetection && !p.scanned),
      );
      let failed = 0,
        done = 0;
      for (const p of missing) {
        if (controller.signal.aborted) break;
        setNotice("Analyzing " + (done + 1) + " of " + missing.length);
        try {
          await change("analyze", { path: p.path });
        } catch {
          failed++;
        }
        done++;
      }
      setNotice(done - failed + " analyzed · " + failed + " failed");
    });
    setJob(null);
  }
  const faceMatches = item?.faces?.map((face, i) => (
    <div key={face.faceId ?? i} className="face-match">
      <button onClick={() => show("", "people", face.id)}>
        <Portrait root={root} photo={item} face={face} />
        {face.name ||
          (face.id === person ? currentPerson?.label : "") ||
          "Unnamed person"}
      </button>
      {face.faceId && writable && !deleted && (
        <button
          disabled={busy}
          onClick={() =>
            void perform(async () => {
              await change("separate_face", {
                person: face.id,
                face: face.faceId!,
                path: item.path,
              });
              if (
                person === face.id &&
                currentPerson?.count === 1 &&
                !item.faces.some(
                  (f) => f.id === person && f.faceId !== face.faceId,
                )
              )
                show("", "people");
              if (person === face.id) setViewer("");
              setNotice("Face moved to a new unnamed person.");
            }, person !== face.id)
          }
        >
          Not this person
        </button>
      )}
    </div>
  ));
  const allHidden =
    targets.length > 0 &&
    (item
      ? item.hidden
      : data?.photos.filter((p) => p.hidden && selectedPaths.has(p.path))
          .length === targets.length);
  const actions = deleted ? (
    writable && (
      <>
        <button
          className="primary"
          disabled={busy}
          onClick={() =>
            void perform(async () => {
              await edit("restore");
              setViewer("");
            })
          }
        >
          Restore
        </button>
        <button
          disabled={busy}
          onClick={() =>
            setDialog({
              label: "Forget permanently",
              hint: "Remove these entries, faces and album links permanently? Original files remain on the share.",
              submit: async () => {
                await edit("forget");
                setViewer("");
              },
            })
          }
        >
          Forget permanently
        </button>
      </>
    )
  ) : (
    <>
      <button
        onClick={() => void perform(() => api.downloadZip(root, targets))}
        disabled={busy}
      >
        <Icon name="download" />
        ZIP
      </button>
      {canShare && targets.length === 1 && (
        <button onClick={() => setSharing({ album: false, path: targets[0] })}>
          <Icon name="share2" />
          Share
        </button>
      )}
      {writable && (
        <>
          {targets.length > 0 && !deleted && (
            <PictureDetails
              key={JSON.stringify([
                targets,
                detailsRevision,
                item?.captured,
                item?.kindOverride,
              ])}
              paths={targets}
              photo={item}
              busy={busy}
              save={(fields) =>
                void perform(async () => {
                  const paths =
                    fields.kind !== undefined && !fields.date
                      ? targets.filter((path) => !movie(path))
                      : targets;
                  await change("details", { paths, ...fields });
                  setDetailsRevision((revision) => revision + 1);
                }, true)
              }
            />
          )}
          <button disabled={busy} onClick={() => setPicker("album")}>
            Add to album
          </button>
          {item &&
            currentPerson &&
            item.faces
              ?.filter((f) => f.id === person && f.faceId)
              .slice(0, 1)
              .map((f) => (
                <button
                  key={f.faceId}
                  disabled={busy || f.key}
                  onClick={() =>
                    void perform(
                      () => change("key_face", { person, face: f.faceId! }),
                      true,
                    )
                  }
                >
                  {f.key ? "Key picture" : "Set as key picture"}
                </button>
              ))}
          <button
            disabled={busy}
            onClick={() =>
              setDialog({
                label: "Edit tags",
                initial:
                  targets.length === 1
                    ? data?.photos.find((p) => p.path === targets[0])?.tags ||
                      ""
                    : "",
                hint:
                  "Replace tags on " +
                  targets.length +
                  " item(s). Separate tags with commas.",
                submit: (tags) => edit("tags", { tags }),
              })
            }
          >
            Edit tags
          </button>
          <button
            disabled={busy}
            onClick={() => {
              const value = !allHidden;
              void perform(async () => {
                await change("hidden", { paths: targets, value });
                setViewer("");
                if (
                  !value &&
                  section === "hidden" &&
                  data?.photos.every(
                    (p) => !p.hidden || targets.includes(p.path),
                  )
                )
                  show();
              });
            }}
          >
            {allHidden ? "Show in camera roll" : "Hide from camera roll"}
          </button>
          {active && (
            <button
              disabled={busy}
              onClick={() =>
                void perform(async () => {
                  await edit("remove", { name: active.name });
                  setViewer("");
                })
              }
            >
              Remove from album
            </button>
          )}
          {active && targets.length === 1 && (
            <button
              disabled={busy}
              onClick={() =>
                void perform(() => edit("cover", { name: active.name }))
              }
            >
              Set cover
            </button>
          )}
          <button
            disabled={busy}
            onClick={() =>
              setDialog({
                label: "Move to Recently deleted",
                hint:
                  "Remove " +
                  targets.length +
                  " item(s) from Pictures? You can restore them with their albums and tags.",
                submit: async () => {
                  await edit("trash");
                  setViewer("");
                },
              })
            }
          >
            Move to Recently deleted
          </button>
        </>
      )}
    </>
  );
  const canDrop =
    writable &&
    !busy &&
    !deleted &&
    !focus &&
    !dialog &&
    !sharing &&
    source === null;
  const emptyLibrary = data?.photos.length === 0;
  const filteredView =
    hidden.length > 0 &&
    !peopleIndex &&
    (deleted ? !!data?.deleted.length : !emptyLibrary);
  const needsAnalysis =
    writable &&
    data?.photos.some((p) => !p.indexed || (data.faceDetection && !p.scanned));
  const importHidden = useMemo(
    () =>
      !!lastImport &&
      hidden.length > 0 &&
      data?.photos.some(
        (p) => lastImport.has(p.path) && hidden.includes(mediaKind(p)),
      ),
    [data, lastImport, hidden],
  );
  const feedback = (
    <>
      {error && <p role="alert">{error}</p>}
      {notice && (
        <p role="status">
          {notice} {job && <button onClick={() => job.abort()}>Stop</button>}
          {!job && importHidden && (
            <>
              {" "}
              · Your type filter hides items from this import.{" "}
              <button onClick={() => changeFilter([])}>Show all types</button>
            </>
          )}
          {!busy && (
            <button aria-label="Dismiss" onClick={() => setNotice("")}>
              <Icon name="x" size={15} />
            </button>
          )}
        </p>
      )}
    </>
  );
  const heading =
    active?.name ||
    (spot && "Location") ||
    currentCity?.label ||
    currentPerson?.label ||
    sections.find((s) => s[0] === section)?.[1] ||
    "Pictures";
  const parent = active
    ? "All albums"
    : person
      ? "All people"
      : city
        ? "All locations"
        : "";
  const canAnalyze =
    (section === "people" || section === "map" || duplicate) && needsAnalysis;
  const hasOptions =
    (!overview && !!visible.length) ||
    canAnalyze ||
    (active && (canShare || writable)) ||
    (writable && (currentPerson || deleted));
  const editableName = currentPerson && (
    <PersonName
      key={person}
      group={currentPerson}
      busy={busy}
      rename={
        writable
          ? (name) =>
              void perform(() => change("name_person", { person, name }), true)
          : undefined
      }
    />
  );
  const personActions = currentPerson && writable && people.length > 1 && (
    <button disabled={busy} onClick={() => setPicker("merge")}>
      Merge person
    </button>
  );
  const gallery = (
    <div className="photos-layout">
      <Sidebar user={user}>
        <PicturesNav
          section={section}
          current={active?.name || person || city}
          select={(key, id) =>
            key === "albums" ? show(id, key) : show("", key, id)
          }
          create={writable && !busy ? newAlbum : undefined}
        />
      </Sidebar>
      <main
        ref={scroller}
        className={drag && canDrop ? "drag" : ""}
        onDragOver={(e) => {
          if (!hasExternalFileDrag(e.dataTransfer)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = canDrop ? "copy" : "none";
          if (canDrop && !drag) {
            closeMenus();
            setDrag(true);
          }
        }}
        onDragLeave={(e) => {
          if (
            !(e.relatedTarget instanceof Node) ||
            !e.currentTarget.contains(e.relatedTarget)
          )
            setDrag(false);
        }}
        onDrop={(e) => {
          e.preventDefault();
          setDrag(false);
          if (canDrop) {
            const files = getExternalDropFiles(e.dataTransfer);
            if (files.length) {
              if (section !== "pictures") e.currentTarget.scrollTo(0, 0);
              void ingest(files);
            }
          }
        }}
      >
        <div className="picture-header">
          <div className="picture-toolbar">
            {parent && (
              <button
                className="picture-back"
                aria-label={parent}
                title={parent}
                onClick={() => {
                  if (placeDetail && history.state?.picturePlace)
                    history.back();
                  else show("", section);
                }}
              >
                <Icon name="arrowLeft" />
              </button>
            )}
            <div className="picture-heading">
              <h1
                title={heading}
                aria-label={currentPerson ? heading : undefined}
              >
                {editableName || heading}
              </h1>
              <div className="photos-mobile">
                <Icon name="chevronDown" size={15} />
                <select
                  aria-label="Switch Pictures view"
                  value={
                    active
                      ? "album:" + active.name
                      : person || city
                        ? "current"
                        : section
                  }
                  onChange={(event) => {
                    const v = event.target.value;
                    if (v === "new") newAlbum();
                    else if (v.startsWith("album:")) show(v.slice(6));
                    else show("", v as Section);
                  }}
                >
                  {(person || city) && (
                    <option value="current" disabled>
                      {heading}
                    </option>
                  )}
                  <option value="pictures">Pictures</option>
                  {navigation.map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                  {writable && (
                    <option value="new" disabled={busy}>
                      New album…
                    </option>
                  )}
                  {data?.albums.map((a) => (
                    <option key={a.name} value={"album:" + a.name}>
                      {a.name} ({a.paths.length})
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {section === "pictures" && (
              <div ref={setMonthHost} className="month-slot" />
            )}
            {!!visible.length && (
              <span className="picture-count">
                {visible.length} {visible.length === 1 ? "item" : "items"}
              </span>
            )}
            <div className="picture-actions" data-empty={emptyLibrary}>
              {!albums && !peopleIndex && (
                <PictureTypeFilter
                  root={root}
                  hidden={hidden}
                  defaults={defaults}
                  change={changeFilter}
                  analyze={needsAnalysis && !busy ? analyze : undefined}
                />
              )}
              {writable && !deleted && (
                <PictureImport
                  root={root}
                  album={active?.name}
                  busy={busy}
                  empty={emptyLibrary}
                  upload={(files) => void ingest(files)}
                  browse={() => openSource(root, "")}
                />
              )}
              {hasOptions && (
                <PictureOptions>
                  {!overview && !!visible.length && (
                    <button
                      disabled={busy}
                      onClick={() =>
                        setSelected(
                          selected.length ? [] : visible.map((p) => p.path),
                        )
                      }
                    >
                      {selected.length ? "Clear selection" : "Select all"}
                    </button>
                  )}
                  {active && canShare && (
                    <button
                      onClick={() =>
                        setSharing({ album: true, path: active.name })
                      }
                    >
                      <Icon name="share2" />
                      Share album
                    </button>
                  )}
                  {canAnalyze && (
                    <button disabled={busy} onClick={() => void analyze()}>
                      Analyze existing items
                    </button>
                  )}
                  {currentPerson && writable && (
                    <div className="compact-person">{personActions}</div>
                  )}
                  {active && writable && (
                    <>
                      <button
                        disabled={busy}
                        onClick={() =>
                          setDialog({
                            label: "Rename album",
                            initial: album,
                            submit: async (value) => {
                              await change("rename", {
                                name: album,
                                new_name: value,
                              });
                              show(value);
                            },
                          })
                        }
                      >
                        Rename album
                      </button>
                      <button
                        disabled={busy}
                        onClick={() =>
                          setDialog({
                            label: "Delete album",
                            hint:
                              "Delete “" +
                              album +
                              "”? All original files and other albums stay intact.",
                            submit: async () => {
                              await change("delete_album", { name: album });
                              show();
                            },
                          })
                        }
                      >
                        Delete album
                      </button>
                    </>
                  )}
                  {writable && !active && section === "deleted" && (
                    <button
                      disabled={busy}
                      onClick={() =>
                        setDialog({
                          label: "Clean up missing files",
                          hint: "Remove entries and album links for originals that cannot be found? Check that the share is mounted first.",
                          submit: () => change("repair"),
                        })
                      }
                    >
                      Clean up missing files
                    </button>
                  )}
                </PictureOptions>
              )}
            </div>
          </div>
          {matching && (
            <button
              className="exif-filter"
              aria-label="Clear EXIF filter"
              onClick={() => {
                setMatching(undefined);
                setSelected([]);
              }}
            >
              <Icon name="search" size={14} />
              <span>
                {matching.label} · {matching.make ? matching.make + " " : ""}
                {matching.value}
              </span>
              <Icon name="x" size={15} />
            </button>
          )}
          {!dialog && !focus && feedback}
          {loadError && <p role="alert">{message(loadError)}</p>}
        </div>
        {drag && canDrop && (
          <div className="picture-drop" aria-hidden="true">
            <span>
              <Icon name="upload" />
              {active
                ? "Drop to import into " + active.name
                : "Drop to import into Pictures"}
            </span>
          </div>
        )}
        {overview && !isLoading && (
          <div className="map-overview">
            <Suspense fallback={<p>Loading map…</p>}>
              <PictureMap
                photos={visible}
                root={root}
                camera={camera}
                filter={JSON.stringify([root, search, hidden])}
                onSpot={({ id, items }) => {
                  setPickedSpot({
                    id,
                    paths: new Set(items.map((item) => item.path)),
                  });
                  show("", "map", id);
                }}
              />
            </Suspense>
            {topCities.length > 0 && (
              <section className="picture-cities" aria-label="Top cities">
                <h2 title="Each item counts 5% less per month since capture">
                  Top cities
                </h2>
                <div>
                  {topCities.map((place) => (
                    <button
                      key={place.id}
                      onClick={() => show("", "map", place.id)}
                    >
                      <span>
                        <Thumb
                          key={place.cover}
                          queue={thumbnails}
                          root={root}
                          path={place.cover}
                          width={160}
                        />
                      </span>
                      <strong>{place.label}</strong>
                      <small>
                        {place.count} {place.count === 1 ? "item" : "items"}
                      </small>
                    </button>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}
        {placeDetail && !isLoading && !cities.loading && (
          <div className="place-map">
            <Suspense fallback={<p>Loading map…</p>}>
              <PictureMap photos={visible} />
            </Suspense>
          </div>
        )}
        {peopleIndex && !isLoading && (
          <>
            {data && !data.faceDetection && (
              <p className="picture-note">
                Face analysis is unavailable on this server.
              </p>
            )}
            <div className="people-grid">
              {people
                .filter((g) =>
                  g.label.toLowerCase().includes(search.toLowerCase()),
                )
                .map((g) => (
                  <button
                    key={g.face.id}
                    onClick={() => show("", "people", g.face.id)}
                  >
                    <Portrait root={root} face={g.face} photo={g.photo} />
                    <strong>{g.label}</strong>
                    <small>
                      {g.count} {g.count === 1 ? "item" : "items"}
                    </small>
                  </button>
                ))}
            </div>
          </>
        )}
        {albums && (
          <div className="album-grid">
            {data?.albums
              .filter((a) =>
                a.name.toLowerCase().includes(search.toLowerCase()),
              )
              .map((a) => (
                <button key={a.name} onClick={() => show(a.name)}>
                  <span>
                    {a.paths.length ? (
                      <Thumb
                        queue={thumbnails}
                        root={root}
                        path={a.cover || a.paths[0]}
                      />
                    ) : (
                      <Icon name="albums" size={40} />
                    )}
                  </span>
                  <strong>{a.name}</strong>
                  <small>
                    {a.paths.length} {a.paths.length === 1 ? "item" : "items"}
                  </small>
                </button>
              ))}
            {writable && (
              <button onClick={newAlbum}>
                <span>
                  <Icon name="plus" size={36} />
                </span>
                Create album
              </button>
            )}
          </div>
        )}
        {duplicate && !!visible.length && (
          <div className="duplicate-tools">
            <span>
              {review.isFetching
                ? "Comparing originals…"
                : review.isError
                  ? "Could not compare originals"
                  : (review.data?.matches.length ?? 0) +
                    " confirmed duplicates"}
            </span>
            {review.data?.skipped ? (
              <small>
                {review.data.skipped} originals could not be compared
              </small>
            ) : null}
            {review.isError && (
              <button onClick={() => void review.refetch()}>Retry</button>
            )}
            {writable && (
              <button
                disabled={
                  busy || review.isFetching || !review.data?.matches.length
                }
                onClick={() =>
                  setDialog({
                    label: "Auto-clean duplicates",
                    hint:
                      "Move " +
                      review.data?.matches.length +
                      " confirmed duplicates to Recently deleted across the library? Similar pictures stay in place.",
                    submit: async () => {
                      const removable = new Set(
                        review.data?.matches.map((match) => match.other),
                      );
                      const verifiedGroups = duplicateCandidates.filter(
                        (group) => group.some((path) => removable.has(path)),
                      );
                      const result = await apiFetch<{ matches: unknown[] }>(
                        url + "/duplicates",
                        {
                          method: "POST",
                          body: JSON.stringify({
                            groups: verifiedGroups,
                            clean: true,
                          }),
                        },
                      );
                      if (
                        result.matches.length ===
                        groups.flat().length - groups.length
                      )
                        show();
                      setNotice(
                        result.matches.length +
                          " duplicates moved to Recently deleted.",
                      );
                    },
                  })
                }
              >
                Auto-clean duplicates
              </button>
            )}
          </div>
        )}
        {city && cities.failed ? (
          <p role="alert">Could not load cities.</p>
        ) : isLoading || cities.loading ? (
          <p>Loading photos…</p>
        ) : (
          !visible.length &&
          !albums &&
          !(peopleIndex && people.length) && (
            <div
              className={
                section === "map" ? "photos-empty map-empty" : "photos-empty"
              }
            >
              {section !== "map" && <Icon name="image" size={44} />}
              <h2>
                {search || filteredView
                  ? "No matching photos"
                  : deleted
                    ? "Nothing recently deleted"
                    : duplicate
                      ? "No duplicates found"
                      : peopleIndex
                        ? "No people found"
                        : section === "map"
                          ? "No locations found"
                          : favorites
                            ? "No favorites yet"
                            : active
                              ? "This album is empty"
                              : "Start your library"}
              </h2>
              <p>
                {filteredView ? (
                  <button onClick={() => changeFilter([])}>
                    Clear type filter
                  </button>
                ) : search ? (
                  "Try another date or tag."
                ) : deleted ? (
                  "Items removed from Pictures appear here until restored or forgotten."
                ) : duplicate ? (
                  "Identical imports already reuse a single original."
                ) : peopleIndex ? (
                  "Faces from analyzed photos and video previews appear here."
                ) : section === "map" ? (
                  "Photos and videos with GPS coordinates will appear on the map."
                ) : favorites ? (
                  "Use the heart on a photo to save it here."
                ) : writable ? (
                  "Drop photos or videos here to import them automatically."
                ) : (
                  "No photos to display."
                )}
              </p>
            </div>
          )
        )}
        {timeline.length > 0 && (
          <PictureTimeline
            key={JSON.stringify([
              section,
              album,
              person,
              city,
              search,
              hidden,
              matching,
            ])}
            groups={timeline}
            latest={section === "pictures"}
            monthHost={section === "pictures" ? monthHost : null}
          >
            {(p) => (
              <article
                key={p.path}
                className={selectedPaths.has(p.path) ? "chosen" : ""}
              >
                <button
                  className="photos-tile"
                  title={title(p)}
                  onDoubleClick={(e) => {
                    if (selected.length || e.metaKey || e.ctrlKey || e.shiftKey)
                      return;
                    setSelected([]);
                    setNotice("");
                    setViewer(p.path);
                  }}
                  onClick={(e) => {
                    const additive = e.metaKey || e.ctrlKey;
                    if (e.shiftKey) selectRange(p.path, additive);
                    else if (additive) toggle(p.path, true);
                    else if (selected.length) toggle(p.path);
                    else if (
                      !e.detail ||
                      (previewPath === p.path &&
                        window.matchMedia("(pointer:coarse)").matches)
                    )
                      setViewer(p.path);
                    else if (e.detail === 1) inspect(p.path);
                  }}
                  aria-label={"Open " + title(p)}
                >
                  <Thumb
                    queue={thumbnails}
                    root={root}
                    path={p.path}
                    checksum={p.checksum}
                  />
                  {movie(p.path) && <Icon name="video" />}
                </button>
                {comparisons.has(p.path) && (
                  <Similarity comparison={comparisons.get(p.path)!} />
                )}
                <input
                  type="checkbox"
                  aria-label={"Select " + title(p)}
                  checked={selectedPaths.has(p.path)}
                  onChange={() => toggle(p.path)}
                />
                {writable && !deleted && (
                  <button
                    aria-label={p.favorite ? "Unfavorite" : "Favorite"}
                    disabled={busy}
                    className={"photos-heart " + (p.favorite ? "liked" : "")}
                    onClick={() =>
                      void perform(() =>
                        change("favorite", {
                          path: p.path,
                          value: !p.favorite,
                        }),
                      )
                    }
                  >
                    <Icon name="heart" />
                  </button>
                )}
              </article>
            )}
          </PictureTimeline>
        )}
      </main>
      {inspecting && hasDetails && !focus ? (
        <section
          className="picture-selection"
          aria-label={previewPath ? "Picture details" : "Selection details"}
        >
          <header>
            <strong>
              {previewPath ? "Details" : selected.length + " selected"}
            </strong>
            <button onClick={() => setSelected([])} aria-label="Clear">
              <Icon name="x" />
            </button>
          </header>
          {item && (
            <>
              <button
                className="selection-preview"
                aria-label={previewPath ? "Open preview" : "View selected item"}
                onClick={() => setViewer(item.path)}
              >
                <Thumb
                  queue={thumbnails}
                  root={root}
                  path={item.path}
                  checksum={item.checksum}
                />
              </button>
              <strong>{title(item)}</strong>
              {item.tags && <small>Tags · {item.tags}</small>}
              {item.labels && <small>Detected · {item.labels}</small>}
              {!!faceMatches?.length && <div>{faceMatches}</div>}
            </>
          )}
          <div className="selection-actions">{actions}</div>
        </section>
      ) : currentPerson && !focus ? (
        <section
          className="picture-selection person-panel"
          aria-label="Person details"
        >
          <PersonInfo
            name={editableName}
            root={root}
            group={currentPerson}
            photos={data?.photos ?? []}
          >
            {personActions}
          </PersonInfo>
        </section>
      ) : null}
      {picker && (
        <PicturePicker
          key={picker}
          mode={picker}
          root={root}
          albums={data?.albums ?? []}
          people={people}
          group={currentPerson}
          busy={busy}
          feedback={feedback}
          close={() => setPicker(undefined)}
          choose={(id, create) =>
            void perform(async () => {
              if (picker === "album") {
                if (create) await change("album", { name: id });
                await edit("add", { name: id });
                setNotice("Added to " + id);
              } else {
                await change("merge_people", { person, target: id });
                show("", "people", id);
              }
              setPicker(undefined);
            }, picker === "album")
          }
        />
      )}
      {focus && (
        <PictureViewer
          key={focus.path}
          photo={focus}
          root={root}
          close={() => setViewer("")}
          next={next}
          actions={actions}
          disabled={busy}
          like={
            writable && !deleted
              ? () =>
                  void perform(() =>
                    change("favorite", {
                      path: focus.path,
                      value: !focus.favorite,
                    }),
                  )
              : undefined
          }
          faces={faceMatches}
          matchExif={(key, label) => {
            show();
            setOverride(undefined);
            setMatching({ ...exifMatch(focus, key), label });
          }}
          save={writable && !deleted ? (file) => ingest([file]) : undefined}
        >
          {!dialog && feedback}
        </PictureViewer>
      )}
      {sharing && (
        <ShareDialog
          open
          root={root}
          path={sharing.path}
          album={sharing.album}
          isDirectory={sharing.album}
          onClose={() => setSharing(null)}
        />
      )}
      {source !== null && (
        <div className="photos-modal">
          <div
            role="dialog"
            className="picture-import"
            aria-label="Import from share"
          >
            <h2>{single ? "Add to Pictures" : "Import from share"}</h2>
            {!single && (
              <>
                {!!settings?.sources?.length && (
                  <div className="source-list">
                    <strong>Saved folders</strong>
                    {settings.sources.map((src) => (
                      <button
                        key={JSON.stringify(src)}
                        onClick={() => openSource(src.root, src.path)}
                      >
                        <Icon name="folder" />
                        {src.root}/{src.path}
                      </button>
                    ))}
                  </div>
                )}
                <select
                  aria-label="Source share"
                  value={sourceRoot}
                  onChange={(e) => openSource(e.target.value, "")}
                >
                  {sources.map((r) => (
                    <option key={r.key} value={r.key}>
                      {r.display_name}
                    </option>
                  ))}
                </select>
                {source && (
                  <button
                    onClick={() =>
                      setSource(source.split("/").slice(0, -1).join("/"))
                    }
                  >
                    Up one folder
                  </button>
                )}
              </>
            )}
            <strong>
              {sourceRoot}/{single || source}
            </strong>
            {sourceList.isFetching && <p>Loading…</p>}
            {single ? (
              <div className="source-single">
                <Thumb queue={thumbnails} root={sourceRoot} path={single} />
              </div>
            ) : (
              !!candidates.length && (
                <>
                  <div className="source-thumbs">
                    {candidates.map((entry) => {
                      const path = [source, entry.name]
                        .filter(Boolean)
                        .join("/");
                      return (
                        <button
                          key={entry.name}
                          title={entry.name}
                          aria-label={"Choose " + entry.name}
                          onClick={() => setSingle(path)}
                        >
                          <Thumb
                            queue={thumbnails}
                            root={sourceRoot}
                            path={path}
                            width={240}
                          />
                        </button>
                      );
                    })}
                  </div>
                  <small>
                    Choose an item above or import the folder below. Saved
                    folders show current contents when opened. Only imports
                    enter the library.
                  </small>
                </>
              )
            )}
            {single && (
              <button onClick={() => setSingle("")}>View folder</button>
            )}
            {sourceList.error && (
              <p role="alert">{message(sourceList.error)}</p>
            )}
            {!single && (
              <>
                <div className="source-list">
                  {contents
                    .filter((e) => e.is_dir)
                    .map((e) => (
                      <button
                        key={e.name}
                        onClick={() =>
                          setSource([source, e.name].filter(Boolean).join("/"))
                        }
                      >
                        <Icon name="folder" />
                        {e.name}
                      </button>
                    ))}
                </div>
                <label>
                  <input
                    type="checkbox"
                    checked={includeNested}
                    onChange={(e) => setNested(e.target.checked)}
                  />{" "}
                  Include subfolders
                </label>
                {sourceError && <span role="alert">{sourceError}</span>}
                {canRemember && !saved && !sourceList.error && (
                  <button disabled={busy} onClick={() => void pinSource()}>
                    Show folder in Pictures without copying
                  </button>
                )}
                {canRemember && !saved && (
                  <label>
                    <input
                      type="checkbox"
                      checked={remember}
                      onChange={(e) => setRemember(e.target.checked)}
                    />{" "}
                    Save folder in Pictures settings
                  </label>
                )}
              </>
            )}
            <p>
              Copy {single ? "this item" : "photos and videos"} to{" "}
              {root === "~" ? "Personal/Pictures" : root}
              {active ? " and add to " + active.name : ""}. Only the automatic
              _import folder removes files after import.{" "}
              {root !== "~" &&
                "Everyone with access to the destination can see the copies and their metadata."}
            </p>
            <div className="photos-tools">
              <button onClick={closeImport}>Cancel</button>
              <button
                className="primary"
                disabled={
                  busy ||
                  sourceList.isFetching ||
                  !!sourceList.error ||
                  (!single && !candidates.length && !includeNested)
                }
                onClick={() =>
                  void ingest(
                    single
                      ? [single]
                      : candidates.map((e) =>
                          [source, e.name].filter(Boolean).join("/"),
                        ),
                    !single,
                  )
                }
              >
                {single
                  ? "Import item"
                  : includeNested
                    ? "Import folder"
                    : "Import " + candidates.length + " items"}
              </button>
            </div>
          </div>
        </div>
      )}
      {dialog && (
        <div className="photos-modal">
          <form
            role="dialog"
            aria-label={dialog.label}
            onSubmit={(e) => {
              e.preventDefault();
              const value = String(
                new FormData(e.currentTarget).get("value") || "",
              ).trim();
              void perform(
                () => dialog.submit(value),
                dialog.label === "Edit tags",
              );
            }}
          >
            <h2>{dialog.label}</h2>
            {dialog.hint && <p>{dialog.hint}</p>}
            {dialog.initial !== undefined && (
              <input
                autoFocus
                aria-label={dialog.label}
                name="value"
                defaultValue={dialog.initial}
                required={dialog.label !== "Edit tags"}
              />
            )}
            {feedback}
            <div className="photos-tools">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  setDialog(null);
                  setError("");
                }}
              >
                Cancel
              </button>
              <button className="primary" disabled={busy}>
                {dialog.initial === undefined ? dialog.label : "Save"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );

  return (
    <>
      <TopBar
        user={user ?? null}
        currentRoot={root}
        search={
          <label className="picture-search">
            <Icon name="search" size={15} />
            <input
              type="search"
              placeholder={
                peopleIndex
                  ? "Search people"
                  : albums
                    ? "Search albums"
                    : "Search photos"
              }
              title={
                peopleIndex || albums
                  ? undefined
                  : "Search by date, filename or tag"
              }
              aria-label={
                peopleIndex
                  ? "Search people"
                  : albums
                    ? "Search albums"
                    : "Search photos"
              }
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                if (section !== "pictures") scroller.current?.scrollTo(0, 0);
                setSelected([]);
              }}
            />
          </label>
        }
      />
      {gallery}
    </>
  );
}

function PictureOptions({ children }: { children: React.ReactNode }) {
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={button}
        className="picture-more"
        aria-label="More actions"
        title="More actions"
        popoverTarget="picture-options"
      >
        <Icon name="moreVertical" />
      </button>
      <div
        id="picture-options"
        role="group"
        aria-label="Picture actions"
        popover="auto"
        onBeforeToggle={(e) => {
          if (e.newState !== "open" || !button.current) return;
          const rect = button.current.getBoundingClientRect();
          e.currentTarget.style.setProperty(
            "--anchor-top",
            rect.bottom + 5 + "px",
          );
          e.currentTarget.style.setProperty(
            "--anchor-right",
            window.innerWidth - rect.right + "px",
          );
        }}
        onClick={(e) => {
          if (e.target instanceof Element && e.target.closest("button"))
            e.currentTarget.hidePopover();
        }}
        onChange={(e) => e.currentTarget.hidePopover()}
      >
        {children}
      </div>
    </>
  );
}
