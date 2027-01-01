import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  mediaKinds,
  movie,
  type Photo,
  type Album,
  type peopleIn,
} from "../lib/photos";
import { captureTime } from "../lib/pictureTimeline";
import { Portrait } from "./PictureViewer";
import { Icon } from "./Icon";
import api from "../api/client";

type Person = ReturnType<typeof peopleIn>[number];

export function PictureDetails({
  photo,
  busy,
  save,
}: {
  photo: Photo;
  busy: boolean;
  save: (fields: Record<string, string>) => void;
}) {
  const date = captureTime(photo).slice(0, 10);
  const [day, setDay] = useState(date);
  const [kind, setKind] = useState(photo.kindOverride ?? "");
  return (
    <form
      className="picture-fields"
      onSubmit={(event) => {
        event.preventDefault();
        const fields: Record<string, string> = {};
        if (day !== date) fields.date = day;
        if (kind !== (photo.kindOverride ?? "")) fields.kind = kind;
        save(fields);
      }}
    >
      <label>
        Date taken
        <input
          type="date"
          required
          min="0001-01-01"
          max="9999-12-31"
          value={day}
          onChange={(e) => setDay(e.target.value)}
        />
      </label>
      {!movie(photo.path) && (
        <label>
          Image type
          <select value={kind} onChange={(e) => setKind(e.target.value)}>
            <option value="">
              Automatic
              {!photo.kindOverride && photo.kind
                ? " · " + mediaKinds[photo.kind]
                : ""}
            </option>
            {Object.entries(mediaKinds)
              .filter(([id]) => id !== "video")
              .map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
          </select>
        </label>
      )}
      {(date !== day || kind !== (photo.kindOverride ?? "")) && (
        <button className="primary" disabled={busy}>
          Save details
        </button>
      )}
    </form>
  );
}

export function PersonName({
  group,
  rename,
  busy,
}: {
  group: Person;
  rename?: (name: string) => void;
  busy: boolean;
}) {
  const [editing, setEditing] = useState(false);
  if (!rename) return <>{group.label}</>;
  if (editing)
    return (
      <input
        className="person-name-input"
        aria-label="Person name"
        autoFocus
        defaultValue={group.face.name}
        placeholder={group.label}
        maxLength={120}
        onFocus={(event) => event.currentTarget.select()}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.currentTarget.value = group.face.name;
            event.currentTarget.blur();
          } else if (event.key === "Enter") {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
        onBlur={(event) => {
          const name = event.currentTarget.value.trim();
          setEditing(false);
          if (name !== group.face.name) rename(name);
        }}
      />
    );
  return (
    <span className="person-name">
      <span>{group.label}</span>
      <button
        disabled={busy}
        type="button"
        aria-label="Edit person name"
        title="Edit name"
        onClick={() => setEditing(true)}
      >
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M4 16 16.8 3.2a2 2 0 0 1 2.8 0l1.2 1.2a2 2 0 0 1 0 2.8L8 20l-5 1zM14.5 5.5l4 4" />
        </svg>
      </button>
    </span>
  );
}

export function PersonInfo({
  root,
  group,
  photos,
  name,
  children,
}: {
  root: string;
  group: Person;
  photos: Photo[];
  name: ReactNode;
  children: ReactNode;
}) {
  const years = new Map<string, number>();
  for (const p of photos) {
    if (!p.faces?.some((f) => f.id === group.face.id)) continue;
    const year = captureTime(p).slice(0, 4);
    years.set(year, (years.get(year) ?? 0) + 1);
  }
  const max = Math.max(...years.values(), 1);
  return (
    <div className="person-info">
      <Portrait root={root} {...group} />
      <strong>{name}</strong>
      <small>
        {group.count.toLocaleString()} {group.count === 1 ? "item" : "items"}
      </small>
      {children}
      <figure aria-label="Photos by year">
        <figcaption>Photos by year</figcaption>
        {[...years].sort().map(([year, count]) => (
          <div key={year}>
            <span>{year}</span>
            <i style={{ width: (100 * count) / max + "%" }} />
            <span>{count}</span>
          </div>
        ))}
      </figure>
    </div>
  );
}

export type Picker = "album" | "merge";
export function PicturePicker({
  mode,
  root,
  albums,
  people,
  group,
  busy,
  close,
  choose,
  feedback,
}: {
  mode: Picker;
  root: string;
  albums: Album[];
  people: Person[];
  group?: Person;
  busy: boolean;
  close: () => void;
  choose: (id: string, create?: boolean) => void;
  feedback: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [target, setTarget] = useState<Person>();
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  const album = mode === "album";
  const heading = creating
    ? "New album"
    : album
      ? "Add to album"
      : "Merge person";
  const matches = (value: string) =>
    value.toLowerCase().includes(query.trim().toLowerCase());
  return (
    <dialog
      ref={ref}
      className="picture-picker"
      aria-label={heading}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <header>
        <h2>{heading}</h2>
        <button disabled={busy} onClick={close} aria-label="Close picker">
          <Icon name="x" />
        </button>
      </header>
      {target && group ? (
        <>
          <div className="merge-pair">
            {[group, target].map((g) => (
              <div key={g.face.id}>
                <Portrait root={root} {...g} />
                <strong>{g.label}</strong>
              </div>
            ))}
          </div>
          <p>
            Merge {group.label} into {target.label}? Their photos will appear
            together under {target.label}. This cannot be undone.
          </p>
          <div className="photos-tools">
            <button disabled={busy} onClick={() => setTarget(undefined)}>
              Back
            </button>
            <button
              className="primary"
              disabled={busy}
              onClick={() => choose(target.face.id)}
            >
              Yes, merge
            </button>
          </div>
        </>
      ) : creating ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (query.trim()) choose(query.trim(), true);
          }}
        >
          <input
            autoFocus
            aria-label="Album name"
            required
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="photos-tools">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setCreating(false);
                setQuery("");
              }}
            >
              Back
            </button>
            <button className="primary" disabled={busy || !query.trim()}>
              Create and add
            </button>
          </div>
        </form>
      ) : (
        <>
          <input
            type="search"
            aria-label="Search choices"
            placeholder={album ? "Search albums" : "Search people"}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {album && (
            <button
              onClick={() => {
                setCreating(true);
                setQuery("");
              }}
            >
              <Icon name="plus" />
              New album
            </button>
          )}
          <div className="picker-list">
            {album
              ? albums
                  .filter((a) => matches(a.name))
                  .map((a) => {
                    const cover = a.cover || a.paths[0];
                    return (
                      <button
                        key={a.name}
                        disabled={busy}
                        onClick={() => choose(a.name)}
                      >
                        {cover ? (
                          <img
                            alt=""
                            loading="lazy"
                            src={api.thumbnailUrl(root, cover, 160)}
                          />
                        ) : (
                          <Icon name="image" />
                        )}
                        {a.name}
                        <small>{a.paths.length}</small>
                      </button>
                    );
                  })
              : people
                  .filter(
                    (g) => g.face.id !== group?.face.id && matches(g.label),
                  )
                  .map((g) => (
                    <button key={g.face.id} onClick={() => setTarget(g)}>
                      <Portrait root={root} {...g} />
                      {g.label}
                      <small>{g.count}</small>
                    </button>
                  ))}
          </div>
        </>
      )}
      {feedback}
    </dialog>
  );
}
