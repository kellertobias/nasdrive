import { usePictureSettings } from "../lib/pictureSettings";
import { useState, type ReactNode } from "react";
import { Icon } from "./Icon";
import "../styles/pictures-nav.css";

import { sections, type Section } from "../lib/photos";
export function PicturesNav({
  section,
  select,
  create,
  children,
  column = false,
}: {
  section?: Section;
  select?: (section: Section) => void;
  create?: () => void;
  children?: ReactNode;
  column?: boolean;
}) {
  const [open, setOpen] = useState(!!section);
  const { data } = usePictureSettings();
  if (data && !data.root && !data.admin) return null;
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
        <a
          href="/photos"
          onClick={(e) => {
            if (select) {
              e.preventDefault();
              setOpen(true);
              select("pictures");
            }
          }}
        >
          <Icon name="pictures" size={17} />
          Pictures
        </a>
      </div>
      {open && (
        <div role="group">
          {sections.map(([key, title, icon]) => (
            <div key={key} className={section === key ? "here" : ""}>
              <a
                href={"/photos#" + key}
                onClick={(e) => {
                  if (select) {
                    e.preventDefault();
                    select(key);
                  }
                }}
              >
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
          ))}
          {children}
        </div>
      )}
    </div>
  );
}
