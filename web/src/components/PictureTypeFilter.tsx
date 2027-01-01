import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { apiFetch } from "../api/client";
import { mediaKinds, type MediaKind } from "../lib/photos";
import type { Settings } from "../lib/pictureSettings";
import { Icon } from "./Icon";

const types = Object.keys(mediaKinds) as MediaKind[];

export function PictureTypeFilter({
  root,
  hidden,
  defaults,
  change,
  analyze,
}: {
  root: string;
  hidden: MediaKind[];
  defaults: MediaKind[];
  change: (hidden?: MediaKind[]) => void;
  analyze?: () => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const client = useQueryClient();
  const same = types.every((k) => hidden.includes(k) === defaults.includes(k));
  const save = useMutation({
    mutationFn: (hiddenKinds: MediaKind[]) =>
      apiFetch<void>("/api/photos/" + encodeURIComponent(root) + "/filter", {
        method: "PUT",
        body: JSON.stringify({ hiddenKinds }),
      }),
    onSuccess: async (_, hiddenKinds) => {
      const queryKey = ["photo-settings"];
      await client.cancelQueries({ queryKey });
      client.setQueryData<Settings>(
        queryKey,
        (old) => old && { ...old, hiddenKinds },
      );
      change();
    },
  });
  const active = hidden.length > 0;
  const summary = active
    ? "Hidden: " + hidden.map((kind) => mediaKinds[kind]).join(", ")
    : "All types";

  return (
    <>
      <button
        ref={button}
        className="picture-filter"
        data-active={active}
        aria-label="Filter by type"
        aria-description={summary}
        aria-haspopup="dialog"
        popoverTarget="picture-types"
        title={summary}
      >
        <Icon name="sliders" size={16} />
        <span className="picture-filter-label">Filter by type</span>
        <Icon className="picture-filter-label" name="chevronDown" size={13} />
      </button>
      <div
        ref={panel}
        id="picture-types"
        role="dialog"
        aria-label="Filter by type"
        popover="auto"
        onBeforeToggle={(event) => {
          if (event.newState !== "open" || !button.current) return;
          const rect = button.current.getBoundingClientRect();
          event.currentTarget.style.setProperty(
            "--anchor-left",
            rect.left + "px",
          );
          event.currentTarget.style.setProperty(
            "--anchor-top",
            rect.bottom + 7 + "px",
          );
          if (!save.isPending) save.reset();
        }}
      >
        <header>
          <strong>Show in Pictures</strong>
          <button
            disabled={!active || save.isPending}
            onClick={() => change([])}
          >
            All types
          </button>
        </header>
        <div role="group" aria-label="Picture types">
          {types.map((kind) => {
            const checked = !hidden.includes(kind);
            const only = checked && hidden.length === types.length - 1;
            return (
              <div key={kind} className="picture-type-row">
                <label>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={only || save.isPending}
                    onChange={() =>
                      change(
                        checked
                          ? [...hidden, kind]
                          : hidden.filter((k) => k !== kind),
                      )
                    }
                  />
                  {mediaKinds[kind]}
                </label>
                <button
                  aria-label={"Only " + mediaKinds[kind]}
                  disabled={only || save.isPending}
                  onClick={() => change(types.filter((k) => k !== kind))}
                >
                  Only
                </button>
              </div>
            );
          })}
        </div>
        {analyze && (
          <button
            onClick={() => {
              panel.current?.hidePopover();
              analyze();
            }}
          >
            Analyze existing items
          </button>
        )}
        {save.error && <p role="alert">{save.error.message}</p>}
        <footer>
          <button disabled={same || save.isPending} onClick={() => change()}>
            Use default
          </button>
          <button
            disabled={same || save.isPending}
            className={same ? "" : "primary"}
            onClick={() => save.mutate(hidden)}
          >
            {save.isPending
              ? "Saving…"
              : same && save.isSuccess
                ? "Default saved"
                : "Save as default"}
          </button>
        </footer>
      </div>
    </>
  );
}
