import { useQuery, useQueryClient } from "@tanstack/react-query";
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
  sections,
  type Section,
  duplicateGroups,
  locationOf,
  monthTitle,
  peopleIn,
  movie,
  title,
  type Library,
  type Photo,
} from "../lib/photos";
import { PicturesNav } from "../components/PicturesNav";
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
    <aside>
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
function browserDevice() {
  const a = navigator.userAgent;
  const platform = /iPad/.test(a)
    ? "iPad"
    : /iPhone/.test(a)
      ? "iPhone"
      : /Android/.test(a)
        ? "Android"
        : /Macintosh/.test(a)
          ? "Mac"
          : /Windows/.test(a)
            ? "Windows"
            : /Linux/.test(a)
              ? "Linux"
              : "Web";
  const browser = /Edg\//.test(a)
    ? "Edge"
    : /Chrome\//.test(a)
      ? "Chrome"
      : /Firefox\//.test(a)
        ? "Firefox"
        : /Safari\//.test(a)
          ? "Safari"
          : "Browser";
  return platform + " · " + browser;
}

export const Route = createFileRoute("/photos")({ component: Photos });
const endpoint = (root: string) => "/api/photos/" + encodeURIComponent(root);
const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
function Photos() {
  const { data: user } = useQuery({
    queryKey: ["me"],
    queryFn: api.me,
    retry: false,
  });
  const client = useQueryClient();
  const settings = useQuery({
    queryKey: ["photo-settings"],
    queryFn: () => apiFetch<{ root: string | null }>("/api/photos"),
  });
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const root = settings.data?.root || "";
  const current = user?.roots.find((r) => r.key === root);
  const [busy, setBusy] = useState(false);
  async function choose(next: string) {
    setError("");
    setSaving(true);
    try {
      await apiFetch("/api/photos", {
        method: "PUT",
        body: JSON.stringify({ root: next }),
      });
      client.setQueryData(["photo-settings"], { root: next });
    } catch (e) {
      setError(message(e));
    } finally {
      setSaving(false);
    }
  }
  const [device, setDevice] = useState(
    () => localStorage.getItem("picture-device") || "",
  );
  const share = (
    <>
      <label>
        Photos share{" "}
        <select
          aria-label="Photos share"
          disabled={saving || busy || settings.isPending}
          value={root}
          onChange={(e) => void choose(e.target.value)}
        >
          <option value="">Off</option>
          {user?.roots
            .filter((r) => r.caps.write || r.key === root)
            .map((r) => (
              <option key={r.key} value={r.key}>
                {r.display_name}
              </option>
            ))}
        </select>
      </label>
      {root && (
        <details className="upload-device">
          <summary>Upload device</summary>
          <input
            aria-label="Device label"
            maxLength={24}
            placeholder={browserDevice()}
            value={device}
            onChange={(e) => {
              setDevice(e.target.value);
              localStorage.setItem("picture-device", e.target.value);
            }}
          />
        </details>
      )}
    </>
  );
  return (
    <div className="photos-shell">
      <TopBar user={user ?? null} currentRoot={root} />
      {(error || settings.error) && (
        <p role="alert">{error || message(settings.error)}</p>
      )}
      {current ? (
        <Gallery
          key={root}
          user={user}
          share={share}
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
              <h1>Choose a photos share</h1>
              {share}
              <p>
                Choose a writable share to start your library. Originals are
                visible to everyone who can read the share. Your albums and tags
                are private to your account.
              </p>
            </main>
          </div>
        )
      )}
    </div>
  );
}

function Thumb({
  root,
  path,
  width = 480,
}: {
  root: string;
  path: string;
  width?: number;
}) {
  const [retry, setRetry] = useState(0);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  if (retry > 3)
    return (
      <span className="photos-fallback">
        <Icon name={movie(path) ? "video" : "image"} />
        No preview
      </span>
    );
  return (
    <img
      loading="lazy"
      decoding="async"
      alt=""
      src={api.thumbnailUrl(root, path, width, undefined, retry, "jpeg")}
      onError={() => {
        timer.current = window.setTimeout(
          () => setRetry((r) => r + 1),
          400 * (retry + 1),
        );
      }}
    />
  );
}

function Gallery({
  user,
  share,
  root,
  writable,
  busy,
  setBusy,
}: {
  root: string;
  user?: UserInfo | null;
  share: React.ReactNode;
  writable: boolean;
  busy: boolean;
  setBusy: (busy: boolean) => void;
}) {
  const url = endpoint(root);
  const [album, setAlbum] = useState("");
  const [section, setSection] = useState<Section>(initialSection);
  const [person, setPerson] = useState("");
  const favorites = section === "favorites",
    deleted = section === "deleted";
  const scroller = useRef<HTMLElement>(null),
    sentinel = useRef<HTMLButtonElement>(null);
  const dateBubble = useRef<HTMLOutputElement>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  function scrolling(e: React.UIEvent<HTMLElement>) {
    const el = e.currentTarget,
      rect = el.getBoundingClientRect();
    const progress =
      el.scrollTop / Math.max(1, el.scrollHeight - el.clientHeight);
    const months = Array.from(
      el.querySelectorAll<HTMLElement>("section[data-month]"),
    );
    const closest =
      months.find(
        (s) =>
          s.getBoundingClientRect().bottom >= rect.top + rect.height * progress,
      ) ?? months.at(-1);
    const bubble = dateBubble.current;
    if (closest && bubble) {
      bubble.hidden = false;
      bubble.textContent = closest.dataset.month!;
      bubble.style.top = rect.top + 20 + progress * (rect.height - 68) + "px";
      clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        bubble.hidden = true;
      }, 900);
    }
  }
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<string[]>([]);
  const [viewer, setViewer] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [drag, setDrag] = useState(false);
  const filePicker = useRef<HTMLInputElement>(null);
  const [source, setSource] = useState<string | null>(null);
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
    queryKey: ["photos", root],
    queryFn: () => apiFetch<Library>(url),
    refetchInterval: busy || dialog || viewer ? false : 60000,
  });
  const active = data?.albums.find((a) => a.name === album);
  const people = useMemo(() => peopleIn(data?.photos || []), [data]);
  const currentPerson = people.find((p) => p.face.id === person);
  const albums = section === "albums" && !active,
    peopleIndex = section === "people" && !person;
  const duplicate = section === "duplicates";
  const groups = useMemo(() => duplicateGroups(data?.photos || []), [data]);
  const feed = useMemo(() => {
    let items = deleted
      ? (data?.deleted ?? [])
      : duplicate
        ? groups.flat()
        : (data?.photos ?? []);
    if (section === "map") items = items.filter(locationOf);
    if (person)
      items = items.filter((p) => p.faces.some((f) => f.id === person));
    const filtered = Array.from(
      dayGroups(items, active, favorites, search).values(),
    ).flat();
    if (duplicate || deleted) {
      const paths = new Set(filtered.map((p) => p.path));
      return items.filter((p) => paths.has(p.path));
    }
    return filtered;
  }, [
    active,
    data,
    deleted,
    duplicate,
    groups,
    section,
    person,
    favorites,
    search,
  ]);
  const visible = useMemo(
    () => (albums || peopleIndex ? [] : feed),
    [albums, peopleIndex, feed],
  );
  const openMarker = useCallback((photo: Photo) => setViewer(photo.path), []);
  const index = visible.findIndex((p) => p.path === viewer);
  const focus = visible[index];
  const targets = focus ? [focus.path] : selected;
  const sourceList = useQuery({
    queryKey: ["photo-source", root, source],
    enabled: source !== null,
    queryFn: () => api.listDirectory(root, source || ""),
  });
  const contents = sourceList.data?.entries || [];
  const candidates = contents.filter(
    (e) =>
      !e.is_dir &&
      /\.(jpe?g|png|heic|heif|avif|gif|webp|bmp|tiff?|arw|dng|mov|mp4)$/i.test(
        e.name,
      ),
  );
  const tags = useMemo(
    () =>
      Array.from(
        new Set(
          data?.photos.flatMap((p) =>
            p.tags
              .split(",")
              .map((t) => t.trim())
              .filter(Boolean),
          ),
        ),
      ).sort(),
    [data],
  );
  const [page, setPage] = useState(120);
  const pages = useMemo(() => {
    const result = new Map<string, Photo[]>();
    const labels = new Map<string, string>();
    if (duplicate)
      groups.forEach((g, i) =>
        g.forEach((p) =>
          labels.set(
            p.path,
            (g.every((t) => t.checksum === p.checksum)
              ? "Exact matches"
              : "Similar pictures") +
              " · " +
              (i + 1),
          ),
        ),
      );
    for (const p of visible.slice(0, page)) {
      const key = duplicate
        ? labels.get(p.path)!
        : deleted
          ? new Date(p.deletedAt).toLocaleDateString(undefined, {
              month: "long",
              year: "numeric",
            })
          : monthTitle(p.path);
      const items = result.get(key) ?? [];
      items.push(p);
      result.set(key, items);
    }
    return result;
  }, [page, visible, duplicate, deleted, groups]);
  useEffect(() => {
    const button = sentinel.current;
    if (!button) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setPage((n) => n + 120);
      },
      { root: scroller.current, rootMargin: "600px" },
    );
    observer.observe(button);
    return () => observer.disconnect();
  }, [page, visible]);
  function show(
    name = "",
    view: Section = name ? "albums" : "pictures",
    id = "",
  ) {
    setSection(view);
    if (!busy) {
      setNotice("");
      setError("");
    }
    setPerson(id);
    setAlbum(name);
    setSelected([]);
    setSearch("");
    setViewer("");
    setPage(120);
    if (dateBubble.current) dateBubble.current.hidden = true;
    scroller.current?.scrollTo(0, 0);
    history.replaceState(
      history.state,
      "",
      view === "pictures" ? "/photos" : "/photos#" + view,
    );
  }
  function next(offset: number) {
    setViewer(
      visible[(index + offset + visible.length) % visible.length]?.path || "",
    );
  }
  useEffect(() => {
    if (!focus || dialog) return;
    const handler = (event: KeyboardEvent) => {
      if (
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLSelectElement
      )
        return;
      if (event.key === "Escape") setViewer("");
      if (event.key === "ArrowLeft")
        setViewer(visible[(index - 1 + visible.length) % visible.length].path);
      if (event.key === "ArrowRight")
        setViewer(visible[(index + 1) % visible.length].path);
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [focus, index, visible, dialog]);
  async function perform(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await task();
      setDialog(null);
      setSelected([]);
    } catch (e) {
      setError(message(e));
    } finally {
      await refetch();
      setBusy(false);
    }
  }
  const change = (
    action: string,
    fields: Record<string, string | boolean> = {},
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
  async function ingest(files: (File | string)[]) {
    if (!files.length || !writable || busy) return;
    setSource(null);
    const controller = new AbortController();
    setJob(controller);
    await perform(async () => {
      const failures: string[] = [];
      let done = 0,
        duplicates = 0;
      for (const file of files) {
        if (controller.signal.aborted) break;
        const params = new URLSearchParams();
        if (active) params.set("album", active.name);
        if (typeof file === "string") params.set("source", file);
        else {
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
          if ((await result.json()).duplicate) duplicates++;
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
  function toggle(path: string) {
    setSelected((s) =>
      s.includes(path) ? s.filter((v) => v !== path) : [...s, path],
    );
  }
  function newAlbum() {
    setDialog({
      label: "New album",
      initial: "",
      submit: async (name) => {
        await change("album", { name });
        if (targets.length) await edit("add", { name });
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
      {writable && (
        <>
          <select
            aria-label="Add to album"
            disabled={busy}
            value=""
            onChange={(e) => {
              const name = e.target.value;
              if (name) void perform(() => edit("add", { name }));
            }}
          >
            <option value="">Add to album…</option>
            {data?.albums.map((a) => (
              <option key={a.name}>{a.name}</option>
            ))}
          </select>
          <button disabled={busy} onClick={newAlbum}>
            New album
          </button>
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
  const feedback = (
    <>
      {error && <p role="alert">{error}</p>}
      {notice && (
        <p role="status">
          {notice} {job && <button onClick={() => job.abort()}>Stop</button>}
        </p>
      )}
    </>
  );
  return (
    <div className="photos-layout">
      <div className="photos-mobile">
        <select
          aria-label="View album"
          value={active ? "album:" + active.name : section}
          onChange={(event) => {
            const v = event.target.value;
            if (v.startsWith("album:")) show(v.slice(6));
            else show("", v as Section);
          }}
        >
          <option value="pictures">Pictures</option>
          {sections.map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
          {data?.albums.map((a) => (
            <option key={a.name} value={"album:" + a.name}>
              {a.name} ({a.paths.length})
            </option>
          ))}
        </select>
        {writable && (
          <button disabled={busy} onClick={newAlbum}>
            <Icon name="plus" />
            New album
          </button>
        )}
      </div>
      <Sidebar user={user}>
        <PicturesNav
          section={section}
          select={(key) => show("", key)}
          create={writable && !busy ? newAlbum : undefined}
        />
        {!!data?.albums.length && <h2>My albums</h2>}
        {data?.albums.map((a) => (
          <button
            key={a.name}
            className={album === a.name ? "active" : ""}
            onClick={() => show(a.name)}
          >
            <span className="photos-cover">
              {a.paths.length ? (
                <Thumb
                  key={a.cover || a.paths[0]}
                  root={root}
                  path={a.cover || a.paths[0]}
                />
              ) : (
                <Icon name="image" />
              )}
            </span>
            <span>{a.name}</span>
            <small>{a.paths.length}</small>
          </button>
        ))}
        {tags.length > 0 && (
          <>
            <h2>Tags</h2>
            <div className="photos-tags">
              {tags.map((t) => (
                <button
                  key={t}
                  onClick={() => {
                    show();
                    setSearch(t);
                  }}
                >
                  {t}
                </button>
              ))}
            </div>
          </>
        )}
        <div className="share-picker">{share}</div>
      </Sidebar>
      <main
        ref={scroller}
        onScroll={scrolling}
        className={drag ? "drag" : ""}
        onDragOver={(e) => {
          e.preventDefault();
          if (writable && !busy) setDrag(true);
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
          void ingest(Array.from(e.dataTransfer.files));
        }}
      >
        <div className="photos-tools">
          <h1>
            {active?.name ||
              currentPerson?.label ||
              sections.find((s) => s[0] === section)?.[1] ||
              "Pictures"}
          </h1>
          <input
            type="search"
            placeholder={
              peopleIndex
                ? "Search people"
                : albums
                  ? "Search albums"
                  : "Search dates, names or tags"
            }
            aria-label="Search photos"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setSelected([]);
              setPage(120);
            }}
          />
          {writable && !deleted && (
            <>
              <input
                ref={filePicker}
                type="file"
                hidden
                multiple
                accept="image/*,video/mp4,video/quicktime,.arw,.dng"
                onChange={(e) => {
                  void ingest(Array.from(e.target.files || []));
                  e.target.value = "";
                }}
              />
              <button
                className="primary"
                disabled={busy}
                onClick={() => filePicker.current?.click()}
              >
                <Icon name="upload" />
                Import
              </button>
              <button disabled={busy} onClick={() => setSource("")}>
                From share
              </button>
            </>
          )}
        </div>
        <div className="photos-tools">
          {(section === "people" || section === "map" || duplicate) &&
            writable &&
            data?.photos.some(
              (p) => !p.indexed || (data.faceDetection && !p.scanned),
            ) && (
              <button disabled={busy} onClick={() => void analyze()}>
                Analyze existing items
              </button>
            )}
          {currentPerson && (
            <>
              <button onClick={() => show("", "people")}>All people</button>
              {writable && (
                <>
                  <button
                    onClick={() =>
                      setDialog({
                        label: "Name person",
                        initial: currentPerson.face.name,
                        submit: (name) =>
                          change("name_person", { person, name }),
                      })
                    }
                  >
                    Name person
                  </button>
                  {people.length > 1 && (
                    <select
                      aria-label="Merge with"
                      value=""
                      onChange={(e) => {
                        const target = e.target.value,
                          group = people.find((g) => g.face.id === target);
                        if (!group) return;
                        setDialog({
                          label: "Merge people",
                          hint:
                            "Combine this person with " +
                            group.label +
                            "? This cannot be undone.",
                          submit: async () => {
                            await change("merge_people", { person, target });
                            show("", "people", target);
                          },
                        });
                      }}
                    >
                      <option value="">Merge with…</option>
                      {people
                        .filter((g) => g.face.id !== person)
                        .map((g) => (
                          <option key={g.face.id} value={g.face.id}>
                            {g.label}
                          </option>
                        ))}
                    </select>
                  )}
                </>
              )}
            </>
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
                      await change("rename", { name: album, new_name: value });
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
          {!!visible.length && (
            <span className="picture-count">
              {visible.length} {visible.length === 1 ? "item" : "items"}
            </span>
          )}
          {!!visible.length && (
            <button
              disabled={busy}
              onClick={() =>
                setSelected(selected.length ? [] : visible.map((p) => p.path))
              }
            >
              {selected.length ? "Clear selection" : "Select all"}
            </button>
          )}
          {selected.length > 0 && !focus && (
            <div className="picture-selection">
              <strong>{selected.length} selected</strong>
              {actions}
              <button onClick={() => setSelected([])} aria-label="Clear">
                <Icon name="x" />
              </button>
            </div>
          )}
        </div>
        {!dialog && !focus && feedback}
        {loadError && <p role="alert">{message(loadError)}</p>}
        {section === "map" && visible.length > 0 && (
          <Suspense fallback={<p>Loading map…</p>}>
            <PictureMap photos={visible} open={openMarker} />
          </Suspense>
        )}
        {peopleIndex && !isLoading && (
          <>
            <p className="picture-note">
              {data?.faceDetection
                ? "Faces are grouped on this server. Select a person to name them or merge groups."
                : "Face analysis is unavailable on this server."}
            </p>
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
                    <small>{g.count} items</small>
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
                      <Thumb root={root} path={a.cover || a.paths[0]} />
                    ) : (
                      <Icon name="albums" size={40} />
                    )}
                  </span>
                  <strong>{a.name}</strong>
                  <small>{a.paths.length} items</small>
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
          <p className="picture-note">
            Review similar images before removing any. Exact matches have
            identical file contents.
          </p>
        )}
        {isLoading ? (
          <p>Loading photos…</p>
        ) : (
          !visible.length &&
          !albums &&
          !(peopleIndex && people.length) && (
            <div className="photos-empty">
              <Icon name="image" size={44} />
              <h2>
                {search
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
                {search
                  ? "Try another date or tag."
                  : deleted
                    ? "Items removed from Pictures appear here until restored or forgotten."
                    : duplicate
                      ? "Identical imports already reuse a single original."
                      : peopleIndex
                        ? "Faces from analyzed photos and video previews appear here."
                        : section === "map"
                          ? "Import pictures with embedded GPS coordinates."
                          : favorites
                            ? "Use the heart on a photo to save it here."
                            : writable
                              ? "Drop photos here or import from your share. Originals are organized by year, month and day."
                              : "No photos to display."}
              </p>
            </div>
          )
        )}
        {Array.from(pages).map(([date, items]) => {
          return (
            <section key={date} data-month={date}>
              <h2>{date}</h2>
              <div className="photos-grid">
                {items.map((p) => (
                  <article
                    key={p.path}
                    className={selected.includes(p.path) ? "chosen" : ""}
                  >
                    <button
                      className="photos-tile"
                      title={title(p)}
                      onDoubleClick={() => {
                        setSelected([]);
                        setNotice("");
                        setViewer(p.path);
                      }}
                      onClick={(e) => {
                        if (
                          !e.detail ||
                          window.matchMedia("(pointer:coarse)").matches
                        ) {
                          if (selected.length) toggle(p.path);
                          else setViewer(p.path);
                        } else if (e.detail === 1) toggle(p.path);
                      }}
                      aria-label={"Open " + title(p)}
                    >
                      <Thumb root={root} path={p.path} />
                      {movie(p.path) && <Icon name="video" />}
                    </button>
                    <input
                      type="checkbox"
                      aria-label={"Select " + title(p)}
                      checked={selected.includes(p.path)}
                      onChange={() => toggle(p.path)}
                    />
                    {writable && !deleted && (
                      <button
                        aria-label={p.favorite ? "Unfavorite" : "Favorite"}
                        disabled={busy}
                        className={
                          "photos-heart " + (p.favorite ? "liked" : "")
                        }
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
                ))}
              </div>
            </section>
          );
        })}
        {visible.length > page && (
          <button ref={sentinel} onClick={() => setPage(page + 120)}>
            Show more
          </button>
        )}
        <output className="scroll-date" ref={dateBubble} hidden />
        <div className="mobile-share">{share}</div>
      </main>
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
          person={(id) => show("", "people", id)}
          save={writable && !deleted ? (file) => ingest([file]) : undefined}
        >
          {!dialog && feedback}
        </PictureViewer>
      )}
      {source !== null && (
        <div className="photos-modal">
          <div role="dialog" aria-label="Import from share">
            <h2>
              Import from {root}/{source}
            </h2>
            <p>
              Copy pictures and videos in this folder into the library. Source
              files stay in place. Subfolders are excluded.
            </p>
            {source && (
              <button
                onClick={() =>
                  setSource(source.split("/").slice(0, -1).join("/"))
                }
              >
                Up one folder
              </button>
            )}
            {sourceList.isFetching && <p>Loading…</p>}
            {sourceList.error && (
              <p role="alert">{message(sourceList.error)}</p>
            )}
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
            <div className="photos-tools">
              <button onClick={() => setSource(null)}>Cancel</button>
              <button
                className="primary"
                disabled={!candidates.length || busy}
                onClick={() =>
                  void ingest(
                    candidates.map((e) =>
                      [source, e.name].filter(Boolean).join("/"),
                    ),
                  )
                }
              >
                Import {candidates.length} items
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
              void perform(() => dialog.submit(value));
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
}
