import { Portrait } from "./PictureViewer";
import { useQuery } from "@tanstack/react-query";
import { Fragment, useMemo, useState } from "react";
import { apiFetch } from "../api/client";
import { useCityGroups, usePictureSettings } from "../lib/pictureSettings";
import {
  peopleIn,
  pictureUrl,
  availableSections,
  type Library,
  type Section,
} from "../lib/photos";
import { Icon } from "./Icon";
import "../styles/pictures-nav.css";

export function PicturesNav({
  section,
  current = "",
  select,
  create,
  column = false,
}: {
  section?: Section;
  current?: string;
  select?: (section: Section, id: string) => void;
  create?: () => void;
  column?: boolean;
}) {
  const [open, setOpen] = useState(!!section);
  const [expanded, setExpanded] = useState<Section[]>(() =>
    section && current ? [section] : [],
  );
  const { data } = usePictureSettings();
  const root = data?.root;
  // Share the gallery query. In Files, load counts when Pictures opens.
  const library = useQuery({
    queryKey: ["photos", root, data?.mode],
    queryFn: () =>
      apiFetch<Library>("/api/photos/" + encodeURIComponent(root!)),
    enabled: !select && !!root && open,
    staleTime: 60000,
  });
  const photos = library.data?.photos;
  const sections = useMemo(() => availableSections(photos), [photos]);
  const cities = useCityGroups(photos, open && expanded.includes("map"));
  const people = useMemo(
    () =>
      photos && open && expanded.includes("people") ? peopleIn(photos) : [],
    [photos, open, expanded],
  );
  if (data && !root && !data.admin) return null;
  const navigate =
    (key: Section, id = "") =>
    (event: React.MouseEvent) => {
      if (
        !select ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      event.preventDefault();
      setOpen(true);
      select(key, id);
    };

  function branch(key: Section, title: string) {
    if (library.isError || (key === "map" && cities.failed))
      return <small>Could not load {title.toLowerCase()}</small>;
    if (!library.data || (key === "map" && cities.loading))
      return <small>Loading…</small>;
    const entries: {
      id: string;
      label: string;
      count: number;
      portrait?: React.ReactNode;
    }[] =
      key === "albums"
        ? library.data.albums.map((a) => ({
            id: a.name,
            label: a.name,
            count: a.paths.length,
          }))
        : key === "people"
          ? people.map((p) => ({
              id: p.face.id,
              label: p.label,
              count: p.count,
              portrait: <Portrait root={root!} {...p} />,
            }))
          : cities.groups.map((c) => ({
              id: c.id,
              label: c.label,
              count: c.paths.size,
            }));
    if (!entries.length)
      return (
        <small>
          {key === "map"
            ? "No locations"
            : key === "people"
              ? "No people"
              : "No albums"}
        </small>
      );
    return entries.map((entry) => {
      const { id, label, count } = entry;
      return (
        <a
          key={id}
          href={pictureUrl(key, id)}
          title={label}
          aria-current={section === key && current === id ? "page" : undefined}
          onClick={navigate(key, id)}
        >
          {entry.portrait}
          <span>{label}</span>
          <small aria-hidden="true">{count}</small>
        </a>
      );
    });
  }
  return (
    <div
      className={"pictures-nav" + (column ? " column" : "")}
      role="treeitem"
      aria-expanded={open}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className={section === "pictures" ? "here" : ""}>
        <button
          type="button"
          aria-label="Toggle Pictures"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <Icon name={open ? "chevronDown" : "chevronRight"} size={14} />
        </button>
        <a href="/photos" onClick={navigate("pictures")}>
          <Icon name="pictures" size={17} />
          Pictures
        </a>
      </div>
      {open && (
        <div role="group">
          {sections.map(([key, title, icon]) => {
            const expandable =
              !!root && (key === "albums" || key === "people" || key === "map");
            const shown = expandable && expanded.includes(key);
            return (
              <Fragment key={key}>
                <div
                  className={
                    section === key && !(shown && current) ? "here" : ""
                  }
                >
                  {expandable && (
                    <button
                      className="nav-disclosure"
                      type="button"
                      aria-label={"Toggle " + title}
                      aria-expanded={shown}
                      onClick={() =>
                        setExpanded((prev) =>
                          shown
                            ? prev.filter((k) => k !== key)
                            : [...prev, key],
                        )
                      }
                    >
                      <Icon
                        name={shown ? "chevronDown" : "chevronRight"}
                        size={14}
                      />
                    </button>
                  )}
                  <a href={pictureUrl(key)} onClick={navigate(key)}>
                    <Icon name={icon} size={16} />
                    {title}
                  </a>
                  {key === "albums" &&
                    (create ? (
                      <button
                        type="button"
                        aria-label="New album"
                        title="New album"
                        onClick={create}
                      >
                        <Icon name="plus" size={16} />
                      </button>
                    ) : !select ? (
                      <a
                        className="nav-plus"
                        aria-label="New album"
                        href="/photos#new"
                      >
                        <Icon name="plus" size={16} />
                      </a>
                    ) : null)}
                </div>
                {shown && (
                  <section
                    className="picture-branch"
                    role="group"
                    aria-label={key === "map" ? "Cities" : title}
                  >
                    {branch(key, title)}
                  </section>
                )}
              </Fragment>
            );
          })}
        </div>
      )}
    </div>
  );
}
