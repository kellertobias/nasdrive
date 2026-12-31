import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState, useRef, useEffect, useMemo } from "react";
import api, { apiFetch } from "../api/client";
import { Icon } from "../components/Icon";
import { TopBar } from "../components/TopBar";
import {
  dayGroups,
  movie,
  title,
  type Library,
  type Photo,
} from "../lib/photos";
import "../styles/photos.css";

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
  return (
    <div className="photos-shell">
      <TopBar user={user ?? null} currentRoot={root} />
      <div className="photos-bar">
        <a href="/">
          <Icon name="arrowLeft" />
          Files
        </a>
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
      </div>
      {(error || settings.error) && (
        <p role="alert">{error || message(settings.error)}</p>
      )}
      {current ? (
        <Gallery
          key={root}
          root={root}
          writable={current.caps.write}
          busy={busy}
          setBusy={setBusy}
        />
      ) : (
        !settings.isPending && (
          <main className="photos-empty">
            <Icon name="image" size={48} />
            <h1>Choose a photos share</h1>
            <p>
              Choose a writable share above to start your library. Originals are
              visible to everyone who can read the share. Your albums and tags
              are private to your account.
            </p>
          </main>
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
  root,
  writable,
  busy,
  setBusy,
}: {
  root: string;
  writable: boolean;
  busy: boolean;
  setBusy: (busy: boolean) => void;
}) {
  const url = endpoint(root);
  const [album, setAlbum] = useState("");
  const [favorites, setFavorites] = useState(false);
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
  const days = useMemo(
    () => dayGroups(data?.photos || [], active, favorites, search),
    [active, data, favorites, search],
  );
  const visible = useMemo(() => Array.from(days.values()).flat(), [days]);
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
    let remaining = page;
    const result = new Map<string, Photo[]>();
    for (const [date, items] of days) {
      if (remaining <= 0) break;
      result.set(date, items.slice(0, remaining));
      remaining -= items.length;
    }
    return result;
  }, [page, days]);
  function show(name = "", fav = false) {
    setAlbum(name);
    setFavorites(fav);
    setSelected([]);
    setSearch("");
    setViewer("");
    setPage(120);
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
  const actions = (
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
                label: "Remove from library",
                hint:
                  "Remove " +
                  targets.length +
                  " item(s) from your library and all your albums? The original files stay on the share.",
                submit: async () => {
                  await edit("forget");
                  setViewer("");
                },
              })
            }
          >
            Remove from library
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
          value={
            favorites ? "favorites" : active ? "album:" + active.name : "all"
          }
          onChange={(event) => {
            const value = event.target.value;
            if (value.startsWith("album:")) show(value.slice(6));
            else show("", value === "favorites");
          }}
        >
          <option value="all">All photos</option>
          <option value="favorites">Favorites</option>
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
      <aside>
        <button
          className={!album && !favorites ? "active" : ""}
          onClick={() => show()}
        >
          <Icon name="grid" />
          All photos <small>{data?.photos.length}</small>
        </button>
        <button
          className={favorites ? "active" : ""}
          onClick={() => show("", true)}
        >
          <Icon name="heart" />
          Favorites
        </button>
        <h2>
          Albums{" "}
          {writable && (
            <button aria-label="New album" disabled={busy} onClick={newAlbum}>
              <Icon name="plus" />
            </button>
          )}
        </h2>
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
      </aside>
      <main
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
          <h1>{active?.name || (favorites ? "Favorites" : "All photos")}</h1>
          <input
            type="search"
            placeholder="Search dates, names or tags"
            aria-label="Search photos"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setSelected([]);
              setPage(120);
            }}
          />
          {writable && (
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
          {writable && !active && (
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
            <button
              disabled={busy}
              onClick={() =>
                setSelected(selected.length ? [] : visible.map((p) => p.path))
              }
            >
              {selected.length ? "Clear selection" : "Select all"}
            </button>
          )}
          {selected.length > 0 && (
            <>
              <strong>{selected.length} selected</strong>
              {actions}
            </>
          )}
        </div>
        {!dialog && !focus && feedback}
        {loadError && <p role="alert">{message(loadError)}</p>}
        {isLoading ? (
          <p>Loading photos…</p>
        ) : (
          !visible.length && (
            <div className="photos-empty">
              <Icon name="image" size={44} />
              <h2>
                {search
                  ? "No matching photos"
                  : favorites
                    ? "No favorites yet"
                    : active
                      ? "This album is empty"
                      : "Start your library"}
              </h2>
              <p>
                {search
                  ? "Try another date or tag."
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
            <section key={date}>
              <h2>
                {new Date(
                  date.replaceAll("/", "-") + "T12:00:00",
                ).toLocaleDateString(undefined, { dateStyle: "long" })}
              </h2>
              <div className="photos-grid">
                {items.map((p) => (
                  <article
                    key={p.path}
                    className={selected.includes(p.path) ? "chosen" : ""}
                  >
                    <button
                      className="photos-tile"
                      title={title(p)}
                      onClick={() =>
                        selected.length ? toggle(p.path) : setViewer(p.path)
                      }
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
                    {writable && (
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
          <button onClick={() => setPage(page + 120)}>Show more</button>
        )}
      </main>
      {focus && (
        <div className="photos-viewer" role="dialog" aria-label="Photo viewer">
          <div className="photos-tools">
            <button onClick={() => setViewer("")}>
              <Icon name="x" />
              Close
            </button>
            <button onClick={() => next(-1)}>Previous</button>
            <button onClick={() => next(1)}>Next</button>
            <a href={api.downloadUrl(root, focus.path)}>Download original</a>
          </div>
          {movie(focus.path) ? (
            <video
              controls
              key={focus.path}
              src={api.downloadUrl(root, focus.path)}
            />
          ) : (
            <Thumb
              key={focus.path}
              root={root}
              path={focus.path}
              width={1920}
            />
          )}
          <div>
            <strong>{title(focus)}</strong> ·{" "}
            {focus.captured || focus.path.slice(0, 10)} · {focus.tags}
          </div>
          <div className="photos-tools">{actions}</div>
          {!dialog && feedback}
        </div>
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
