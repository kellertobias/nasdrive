import { usePictureSettings } from "../lib/pictureSettings";
import {
  lazy,
  useEffect,
  Suspense,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import api from "../api/client";
import {
  locationOf,
  mediaKinds,
  movie,
  title,
  type Face,
  type Photo,
} from "../lib/photos";
import { Icon } from "./Icon";
const PictureMap = lazy(() => import("./PictureMap"));

export function Portrait({
  photo,
  face,
  root,
}: {
  photo: Photo;
  face: Face;
  root: string;
}) {
  const [x, y, w, h] = face.bounds;
  const [aspect, setAspect] = useState(1);
  const [attempt, retry] = useState(0);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const scale = Math.max(1, 1 / aspect, 0.68 / Math.max(w * aspect, h, 0.001));
  return (
    <span className="portrait">
      <img
        loading="lazy"
        alt=""
        src={api.thumbnailUrl(
          root,
          photo.path,
          480,
          undefined,
          attempt,
          "jpeg",
        )}
        onError={() => {
          if (attempt < 4)
            timer.current = window.setTimeout(
              () => retry(attempt + 1),
              500 * (attempt + 1) + Math.random() * 800,
            );
        }}
        onLoad={(e) =>
          setAspect(
            e.currentTarget.naturalWidth / e.currentTarget.naturalHeight,
          )
        }
        style={{
          width: 100 * scale * aspect + "%",
          height: 100 * scale + "%",
          left:
            Math.min(
              0,
              Math.max(
                100 - scale * aspect * 100,
                50 - (x + w / 2) * scale * aspect * 100,
              ),
            ) + "%",
          top:
            Math.min(
              0,
              Math.max(100 - scale * 100, 50 - (y + h / 2) * scale * 100),
            ) + "%",
        }}
      />
    </span>
  );
}

const labels: Record<string, string> = {
  Make: "Camera",
  Model: "Model",
  LensModel: "Lens",
  ImageWidth: "Width",
  ImageHeight: "Height",
  ExposureTime: "Exposure (s)",
  FNumber: "Aperture",
  FocalLength: "Focal length (mm)",
  Duration: "Duration (s)",
  VideoFrameRate: "Frame rate",
  FileType: "Format",
  DateTimeOriginal: "Original date",
  CreateDate: "Created",
};
type Point = { x: number; y: number };
const full = { x: 0, y: 0, w: 1, h: 1 };
export function PictureViewer({
  photo,
  root,
  actions,
  close,
  next,
  like,
  faces,
  matchExif,
  save,
  disabled,
  children,
}: {
  photo: Photo;
  root: string;
  actions: ReactNode;
  close: () => void;
  next: (n: number) => void;
  like?: () => void;
  faces: ReactNode;
  matchExif: (key: string, label: string) => void;
  save?: (file: File) => Promise<void>;
  disabled: boolean;
  children: ReactNode;
}) {
  const { data: settings } = usePictureSettings();
  const [zoom, setZoom] = useState(1),
    [angle, rotate] = useState(0),
    [crop, setCrop] = useState(false),
    [region, setRegion] = useState(full);
  const [showInfo, info] = useState(true),
    [error, setError] = useState(""),
    [working, setWorking] = useState(false);
  const start = useRef<Point | null>(null);
  const src = api.downloadUrl(root, photo.path);
  const video = movie(photo.path);
  const coords = locationOf(photo);
  const pin = useMemo(() => [photo], [photo]);
  const preview = api.thumbnailUrl(
    root,
    photo.path,
    1920,
    undefined,
    0,
    "jpeg",
  );
  function point(e: React.PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width)),
      y = Math.min(1, Math.max(0, (e.clientY - box.top) / box.height));
    return [
      { x, y },
      { x: y, y: 1 - x },
      { x: 1 - x, y: 1 - y },
      { x: 1 - y, y: x },
    ][angle];
  }
  async function exportCopy() {
    if (!save || working) return;
    setWorking(true);
    setError("");
    try {
      const image = new Image();
      image.src = src;
      try {
        await image.decode();
      } catch {
        image.src = preview;
        await image.decode();
        if (
          !window.confirm(
            "Your browser cannot decode this original. Save a copy at preview resolution?",
          )
        )
          return;
      }
      const w = Math.round(region.w * image.naturalWidth),
        h = Math.round(region.h * image.naturalHeight);
      if (w * h > 64000000 || !w || !h)
        throw Error("Choose a smaller crop within the image.");
      const canvas = document.createElement("canvas");
      canvas.width = angle % 2 ? h : w;
      canvas.height = angle % 2 ? w : h;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw Error("Unable to create an image");
      ctx.translate(canvas.width / 2, canvas.height / 2);
      ctx.rotate((Math.PI * angle) / 2);
      ctx.drawImage(
        image,
        region.x * image.naturalWidth,
        region.y * image.naturalHeight,
        w,
        h,
        -w / 2,
        -h / 2,
        w,
        h,
      );
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/png"),
      );
      if (!blob) throw Error("Unable to encode the edited picture.");
      await save(
        new File([blob], title(photo).replace(/\.[^.]+$/, "") + "-edited.png", {
          type: "image/png",
          lastModified: Date.parse(
            photo.path
              .replace(/^Pictures\//, "")
              .slice(0, 10)
              .replaceAll("/", "-"),
          ),
        }),
      );
      setCrop(false);
      setRegion(full);
      rotate(0);
    } catch (e) {
      setError(String(e));
    } finally {
      setWorking(false);
    }
  }
  return (
    <div
      className={"photos-viewer" + (showInfo ? " with-info" : "")}
      role="dialog"
      aria-label="Photo viewer"
    >
      <div className="picture-stage">
        <header>
          <button onClick={close} aria-label="Close">
            <Icon name="x" />
          </button>
          <strong>{title(photo)}</strong>
          <button onClick={() => next(-1)} aria-label="Previous">
            <Icon name="arrowLeft" />
          </button>
          <button onClick={() => next(1)} aria-label="Next">
            <Icon name="arrowLeft" style={{ transform: "rotate(180deg)" }} />
          </button>
          {like && (
            <button
              disabled={disabled}
              aria-label={photo.favorite ? "Unfavorite" : "Favorite"}
              onClick={like}
              className={photo.favorite ? "liked" : ""}
            >
              <Icon name="heart" />
            </button>
          )}
          <button aria-pressed={showInfo} onClick={() => info(!showInfo)}>
            Info
          </button>
        </header>
        <div className="picture-viewport">
          {video ? (
            <video controls playsInline src={src} />
          ) : (
            <div
              className={"picture-canvas" + (crop ? " cropping" : "")}
              style={{
                transform: "rotate(" + angle * 90 + "deg) scale(" + zoom + ")",
              }}
              onPointerDown={(e) => {
                if (crop) {
                  e.currentTarget.setPointerCapture(e.pointerId);
                  start.current = point(e);
                }
              }}
              onPointerMove={(e) => {
                if (!start.current) return;
                const a = start.current,
                  b = point(e);
                setRegion({
                  x: Math.min(a.x, b.x),
                  y: Math.min(a.y, b.y),
                  w: Math.abs(a.x - b.x),
                  h: Math.abs(a.y - b.y),
                });
              }}
              onLostPointerCapture={() => {
                start.current = null;
              }}
            >
              <img
                draggable={false}
                src={preview}
                alt={title(photo)}
                onError={(e) => {
                  if (e.currentTarget.getAttribute("src") !== src)
                    e.currentTarget.src = src;
                }}
                style={{
                  maxHeight: angle % 2 ? "min(65vh,52vw)" : "68vh",
                  maxWidth: angle % 2 ? "min(60vh,75vw)" : "100%",
                }}
              />
              {crop && (
                <div
                  className="crop-region"
                  style={{
                    left: region.x * 100 + "%",
                    top: region.y * 100 + "%",
                    width: region.w * 100 + "%",
                    height: region.h * 100 + "%",
                  }}
                />
              )}
            </div>
          )}
        </div>
        {error && <p role="alert">{error}</p>}
        {crop && (
          <small>
            Drag over the part you want to keep. The original stays unchanged.
          </small>
        )}
        <footer>
          {!video && (
            <>
              <button
                aria-label="Zoom out"
                onClick={() => setZoom(Math.max(0.25, zoom - 0.25))}
              >
                −
              </button>
              <button onClick={() => setZoom(1)}>{zoom * 100}%</button>
              <button
                aria-label="Zoom in"
                onClick={() => setZoom(Math.min(5, zoom + 0.25))}
              >
                +
              </button>
              {save && (
                <>
                  <button onClick={() => rotate((angle + 1) % 4)}>
                    <Icon name="rotatePhoto" />
                    Rotate
                  </button>
                  <button
                    aria-pressed={crop}
                    onClick={() => {
                      setCrop(!crop);
                      setRegion(full);
                      setZoom(1);
                    }}
                  >
                    <Icon name="cropPhoto" />
                    Crop
                  </button>
                  {(angle !== 0 || crop) && (
                    <button
                      className="primary"
                      disabled={disabled || working}
                      onClick={() => void exportCopy()}
                    >
                      Save copy
                    </button>
                  )}
                </>
              )}
            </>
          )}
          <a
            href={src}
            aria-label="Download original"
            title="Download original"
          >
            <Icon name="download" />
          </a>
        </footer>
        {children}
      </div>
      {showInfo && (
        <div className="picture-details">
          <h2>Information</h2>
          <strong>{title(photo)}</strong>
          <p>
            {photo.captured?.replace("T", " ") ||
              photo.path.replace(/^Pictures\//, "").slice(0, 10)}
          </p>
          {photo.kind && (
            <p>
              Type ·{" "}
              {settings?.imageTypes?.find((t) => t.id === photo.kind)?.label ??
                mediaKinds[photo.kind] ??
                photo.kind}
            </p>
          )}
          <p>Uploaded from {photo.device || "an unknown device"}</p>
          {photo.tags && <p>{photo.tags}</p>}
          {photo.labels && <p>Detected · {photo.labels}</p>}
          <h3>Location</h3>
          {coords ? (
            <>
              <Suspense>
                <PictureMap photos={pin} small />
              </Suspense>
              <a
                target="_blank"
                rel="noreferrer"
                href={
                  "https://www.openstreetmap.org/?mlat=" +
                  coords[0] +
                  "&mlon=" +
                  coords[1] +
                  "#map=16/" +
                  coords.join("/")
                }
              >
                {coords.map((v) => v.toFixed(5)).join(", ")} ↗
              </a>
            </>
          ) : (
            <p>No location recorded</p>
          )}
          <h3>People</h3>
          {photo.faces?.length ? (
            faces
          ) : (
            <p>{photo.scanned ? "No faces detected" : "Not analyzed"}</p>
          )}
          <h3>EXIF</h3>
          <dl>
            {Object.entries(photo.exif || {})
              .filter(([k]) => !k.startsWith("GPS"))
              .map(([k, v]) => (
                <div key={k}>
                  <dt>{labels[k] || k}</dt>
                  <dd>
                    <span>{v}</span>
                    <button
                      className="exif-search"
                      aria-label={`Show all images with ${labels[k] || k} ${v}`}
                      title={
                        k === "Model"
                          ? "Show all images taken with this camera model"
                          : "Show all images with this value"
                      }
                      onClick={() => matchExif(k, labels[k] || k)}
                    >
                      <Icon name="search" size={15} />
                    </button>
                  </dd>
                </div>
              ))}
          </dl>
          {!Object.keys(photo.exif || {}).length && <p>No EXIF data</p>}
          <div className="photos-tools">{actions}</div>
        </div>
      )}
    </div>
  );
}
