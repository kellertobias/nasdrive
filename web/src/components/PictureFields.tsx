import { useId, useState, type ReactNode } from "react";
import { Icon } from "./Icon";
import { defaultTypes, movie, type Photo } from "../lib/photos";
import { usePictureSettings } from "../lib/pictureSettings";
import { captureTime } from "../lib/pictureTimeline";

function Dropdown({
  label,
  value,
  children,
}: {
  label: string;
  value: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="picture-field">
      <span>{label}</span>
      <button
        type="button"
        aria-label={label}
        popoverTarget={id}
        aria-haspopup="dialog"
      >
        {value}
        <Icon name="chevronDown" size={14} />
      </button>
      <div
        id={id}
        popover="auto"
        role="dialog"
        aria-label={label}
        className="picture-field-menu"
        onBeforeToggle={(event) => {
          if (event.newState !== "open") return;
          const panel = event.currentTarget;
          const anchor = panel.previousElementSibling!.getBoundingClientRect();
          const width = Math.min(308, window.innerWidth - 16);
          const height = Math.min(380, window.innerHeight - 16);
          panel.style.left =
            Math.max(
              8,
              Math.min(anchor.right - width, window.innerWidth - width - 8),
            ) + "px";
          panel.style.top =
            Math.max(
              8,
              Math.min(anchor.bottom + 5, window.innerHeight - height - 8),
            ) + "px";
        }}
      >
        {children}
      </div>
    </div>
  );
}

function Calendar({
  value,
  choose,
}: {
  value: string;
  choose: (day: string) => void;
}) {
  const initial = value ? new Date(value + "T12:00:00") : new Date();
  const [month, setMonth] = useState(
    initial.getFullYear() * 12 + initial.getMonth(),
  );
  const year = Math.floor(month / 12);
  const index = month % 12;
  const first = new Date(2000, index, 1);
  first.setFullYear(year);
  const last = new Date(first);
  last.setMonth(index + 1, 0);
  const prefix =
    String(year).padStart(4, "0") +
    "-" +
    String(index + 1).padStart(2, "0") +
    "-";
  const offset = (first.getDay() + 6) % 7;
  return (
    <div className="picture-calendar">
      <div>
        <button
          type="button"
          disabled={month === 12}
          aria-label="Previous month"
          onClick={() => setMonth(month - 1)}
        >
          <Icon name="arrowLeft" />
        </button>
        <select
          aria-label="Month"
          value={index}
          onChange={(e) => setMonth(year * 12 + Number(e.target.value))}
        >
          {Array.from({ length: 12 }, (_, i) => (
            <option key={i} value={i}>
              {new Date(2000, i, 1).toLocaleString(undefined, {
                month: "long",
              })}
            </option>
          ))}
        </select>
        <input
          aria-label="Year"
          type="number"
          min={1}
          max={9999}
          defaultValue={year}
          key={year}
          onBlur={(e) => {
            const y = Number(e.target.value);
            if (Number.isInteger(y) && y >= 1 && y <= 9999)
              setMonth(y * 12 + index);
            else e.target.value = String(year);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              e.currentTarget.blur();
            }
          }}
        />
        <button
          type="button"
          disabled={month === 119999}
          aria-label="Next month"
          onClick={() => setMonth(month + 1)}
        >
          <Icon name="chevronRight" />
        </button>
      </div>
      <div className="picture-days">
        {Array.from({ length: 7 }, (_, i) => (
          <small key={i}>
            {new Date(2024, 0, i + 1).toLocaleString(undefined, {
              weekday: "short",
            })}
          </small>
        ))}
        {Array.from({ length: last.getDate() }, (_, i) => {
          const date = prefix + String(i + 1).padStart(2, "0");
          return (
            <button
              type="button"
              key={date}
              aria-label={date}
              aria-pressed={value === date}
              style={i === 0 ? { gridColumn: offset + 1 } : undefined}
              onClick={(e) => {
                choose(date);
                e.currentTarget
                  .closest<HTMLElement>("[popover]")
                  ?.hidePopover();
              }}
            >
              {i + 1}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function PictureDetails({
  photo,
  paths,
  busy,
  save,
}: {
  photo?: Photo;
  paths: string[];
  busy: boolean;
  save: (fields: Record<string, string>) => void;
}) {
  const { data } = usePictureSettings();
  const types = data?.imageTypes ?? defaultTypes;
  const original = photo ? captureTime(photo).slice(0, 10) : "";
  const [day, setDay] = useState(original);
  const [kind, setKind] = useState(photo?.kindOverride);
  const chosen = types.find((t) => t.id === kind);
  const options = [
    { id: "", label: "Automatic", icon: "settings" as const },
    ...types.filter((t) => t.enabled),
  ];
  const fields: Record<string, string> = {};
  if (day && day !== original) fields.date = day;
  if (
    kind !== undefined &&
    kind !== (photo?.kindOverride ?? (photo ? "" : undefined))
  )
    fields.kind = kind;
  return (
    <form
      className="picture-fields"
      onSubmit={(event) => {
        event.preventDefault();
        save(fields);
      }}
    >
      <Dropdown
        label="Date taken"
        value={
          <>
            <Icon name="calendar" />
            {day || "Set date"}
          </>
        }
      >
        <Calendar value={day} choose={setDay} />
      </Dropdown>
      {paths.some((path) => !movie(path)) && (
        <Dropdown
          label="Image type"
          value={
            <>
              <Icon name={chosen?.icon ?? "settings"} />
              {chosen?.label ??
                (kind === undefined && !photo ? "Set image type" : "Automatic")}
            </>
          }
        >
          {options.map((t) => (
            <button
              type="button"
              key={t.id}
              aria-pressed={kind === t.id}
              onClick={(e) => {
                setKind(t.id);
                e.currentTarget
                  .closest<HTMLElement>("[popover]")
                  ?.hidePopover();
              }}
            >
              <Icon name={t.icon} />
              {t.label}
              {kind === t.id && <Icon name="check" />}
            </button>
          ))}
        </Dropdown>
      )}
      {Object.keys(fields).length > 0 && (
        <button className="primary" disabled={busy}>
          Save details
        </button>
      )}
    </form>
  );
}
