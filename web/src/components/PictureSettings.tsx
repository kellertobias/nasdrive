import { defaultTypes, typeIcons, type ImageType } from "../lib/photos";
import { useState } from "react";
import { apiFetch, type UserInfo } from "../api/client";
import {
  usePictureSettings,
  saveSource,
  pictureImport,
  browserDevice,
  mapPreference,
  pictureMapStyle,
  type Settings,
} from "../lib/pictureSettings";
import { Icon } from "./Icon";
import "../styles/picture-settings.css";

export function PictureSettings({ user }: { user: UserInfo }) {
  const { data, error, refetch } = usePictureSettings();
  if (!data)
    return <p>{error ? String(error) : "Loading Pictures settings…"}</p>;
  return (
    <Options
      key={data.mode + data.root}
      user={user}
      settings={data}
      refresh={refetch}
    />
  );
}
function Options({
  user,
  settings: s,
  refresh,
}: {
  user: UserInfo;
  settings: Settings;
  refresh: () => Promise<unknown>;
}) {
  const [mode, setMode] = useState<string>(s.mode);
  const [root, setRoot] = useState(s.configured || s.root || "");
  const [device, setDevice] = useState(
    () => localStorage.getItem("picture-device") || "",
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const dest = mode === "personal" ? "~" : mode === "shared" ? root : "";
  const changed = mode !== s.mode || dest !== (s.configured || "");
  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section id="pictures" className="picture-settings">
      <header>
        <Icon name="pictures" size={20} />
        <h2>Pictures</h2>
        {s.root && <a href="/photos">Open Pictures</a>}
      </header>
      {s.admin ? (
        <>
          <ImageTypes
            key={JSON.stringify(s.imageTypes)}
            initial={s.imageTypes ?? defaultTypes}
            busy={busy}
            save={(types) =>
              run(() =>
                apiFetch("/api/photos/settings/types", {
                  method: "PUT",
                  body: JSON.stringify(types),
                }),
              )
            }
          />
          <label>
            Library mode{" "}
            <select value={mode} onChange={(e) => setMode(e.target.value)}>
              {s.mode === "legacy" && (
                <option value="legacy" disabled>
                  Existing account libraries
                </option>
              )}
              <option value="shared">One shared library</option>
              <option value="personal">Personal libraries</option>
              <option value="off">Off</option>
            </select>
          </label>
          {mode === "shared" && (
            <label>
              Pictures share
              <select value={root} onChange={(e) => setRoot(e.target.value)}>
                <option value="">Select a share</option>
                {user.roots
                  .filter((r) => r.key !== "~" && r.caps.write && r.caps.read)
                  .map((r) => (
                    <option key={r.key} value={r.key}>
                      {r.display_name}
                    </option>
                  ))}
              </select>
            </label>
          )}
          <p>
            {mode === "shared"
              ? "Only people with access to this share can open Pictures. The first setup shares your catalogue, including albums, locations, faces and recently deleted items, with those readers. Writers can edit it."
              : mode === "personal"
                ? "Each account uses its own Personal/Pictures folder and private albums. People without a personal folder cannot use Pictures."
                : mode === "legacy"
                  ? "Choose a server-wide mode to replace individual share selection. Existing originals stay in place."
                  : "Pictures will be unavailable for everyone. Files and existing share links remain in place."}
          </p>
          {changed && mode !== "legacy" && (
            <button
              className="apply"
              disabled={busy || (mode === "shared" && (!root || root === "~"))}
              onClick={() =>
                void run(() =>
                  apiFetch("/api/photos", {
                    method: "PUT",
                    body: JSON.stringify({ root: dest, mode }),
                  }),
                )
              }
            >
              Apply to server
            </button>
          )}
        </>
      ) : (
        <p>
          {s.root
            ? s.mode === "personal"
              ? "Personal/Pictures"
              : "Pictures share · " + s.root
            : "Your account does not have a Pictures library."}
        </p>
      )}
      <label>
        Upload device
        <input
          aria-label="Upload device"
          maxLength={64}
          placeholder={browserDevice()}
          value={device}
          onChange={(e) => {
            setDevice(e.target.value);
            localStorage.setItem("picture-device", e.target.value);
          }}
        />
      </label>
      <p>
        This browser uses this label for new uploads. Leave blank to use{" "}
        {browserDevice()}.
      </p>
      {s.root && (
        <>
          <label>
            Map detail
            <select
              defaultValue={pictureMapStyle()}
              onChange={(e) =>
                localStorage.setItem(mapPreference, e.target.value)
              }
            >
              <option value="streets">Street map · OpenStreetMap</option>
              <option value="local">Offline · Countries and cities</option>
            </select>
          </label>
          <p>
            Street maps request tiles for the area you view from OpenStreetMap.
            Photos and filenames stay on your server. Choose Offline to keep map
            requests local to this browser.
          </p>
        </>
      )}
      {s.root && user.roots.some((r) => r.key === s.root && r.caps.write) && (
        <>
          <h3>Automatic imports</h3>
          <p>
            Drop photos or videos into{" "}
            <strong>
              {s.mode === "personal"
                ? "Personal/Pictures/_import"
                : (s.root === "~" ? "Personal" : s.root) + "/_import"}
            </strong>{" "}
            or its subfolders. The server scans every 15 minutes. Choose Import
            → Scan file system to start sooner. Files must be unchanged for at
            least one minute. After verifying the library copy, the server
            removes the file from this folder. Failed imports stay here.
          </p>
          <h3>Source folders</h3>
          <p>
            Choose “Add to Pictures” on a folder in Files, or browse here.
            Import again to include new items. Removing a source keeps imported
            pictures.
          </p>
          {s.sources.map((src) => (
            <div key={JSON.stringify(src)} className="picture-source">
              <span>
                {src.root === "~" ? "Personal" : src.root}/{src.path}
              </span>
              <a href={pictureImport(src.root, src.path, true)}>
                Review folder
              </a>
              <button
                disabled={busy}
                onClick={() => void run(() => saveSource(s.root!, src, true))}
              >
                Remove
              </button>
            </div>
          ))}
          <a href="/photos?browse=1">Add a folder</a>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}

function ImageTypes({
  initial,
  busy,
  save,
}: {
  initial: ImageType[];
  busy: boolean;
  save: (types: ImageType[]) => Promise<void>;
}) {
  const [types, setTypes] = useState(initial);
  function update(id: string, fields: Partial<ImageType>) {
    setTypes((current) =>
      current.map((t) => (t.id === id ? { ...t, ...fields } : t)),
    );
  }
  const changed = JSON.stringify(types) !== JSON.stringify(initial);
  const names = types.map((t) => t.label.trim().toLowerCase());
  const valid =
    types.some((t) => t.enabled) &&
    names.every(Boolean) &&
    new Set(names).size === names.length;
  return (
    <details className="image-types">
      <summary>Image types</summary>
      <p>
        Choose the types available for editing. Disabled types keep their
        existing assignments and filters.
      </p>
      {types.map((t) => (
        <div key={t.id} className="image-type-row">
          <input
            type="checkbox"
            aria-label={"Enable " + t.label}
            checked={t.enabled}
            onChange={(e) => update(t.id, { enabled: e.target.checked })}
          />
          <input
            aria-label={"Name for " + t.id}
            maxLength={48}
            value={t.label}
            onChange={(e) => update(t.id, { label: e.target.value })}
          />
          <details>
            <summary aria-label={"Icon for " + t.label}>
              <Icon name={t.icon} />
              <Icon name="chevronDown" size={14} />
            </summary>
            <div className="type-icons">
              {typeIcons.map((icon) => (
                <button
                  type="button"
                  key={icon}
                  title={icon}
                  aria-label={icon}
                  aria-pressed={t.icon === icon}
                  onClick={(e) => {
                    update(t.id, { icon });
                    e.currentTarget.closest("details")!.open = false;
                  }}
                >
                  <Icon name={icon} />
                </button>
              ))}
            </div>
          </details>
          {!initial.some((old) => old.id === t.id) && (
            <button
              aria-label="Remove new type"
              onClick={() => setTypes(types.filter((old) => old.id !== t.id))}
            >
              <Icon name="x" />
            </button>
          )}
        </div>
      ))}
      <button
        disabled={busy || types.length >= 32}
        onClick={() =>
          setTypes([
            ...types,
            {
              id: "custom-" + crypto.randomUUID().replaceAll("-", ""),
              label: "",
              icon: "image",
              enabled: true,
            },
          ])
        }
      >
        Add type
      </button>
      <button
        className="apply"
        disabled={busy || !changed || !valid}
        onClick={() => void save(types)}
      >
        Save image types
      </button>
      {changed && (
        <button disabled={busy} onClick={() => setTypes(initial)}>
          Reset
        </button>
      )}
      {!valid && <p>Use unique names and enable at least one type.</p>}
    </details>
  );
}
