import { useEffect, useRef, useState } from "react";
import { validArea } from "../application/repair";

type Props = {
  area: string;
  save: (value: string) => void;
};

export function AreaControl({ area, save }: Props) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(area);
  const input = useRef<HTMLInputElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (editing) input.current?.select();
  }, [editing]);

  function close() {
    setEditing(false);
    toggle.current?.focus();
  }

  const clear = Boolean(area) && !draft.trim();
  return (
    <>
      <button
        id="your-area"
        ref={toggle}
        type="button"
        className="area-toggle"
        aria-expanded={editing}
        onClick={() => {
          setDraft(area);
          setEditing(!editing);
        }}
      >
        <svg aria-hidden="true" viewBox="0 0 24 24">
          <path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z" />
          <circle cx="12" cy="10" r="2.5" />
        </svg>
        <span className="truncate">
          Your area{area && <strong className="block truncate">{area}</strong>}
        </span>
      </button>
      {editing && (
        <form
          className="area-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (!clear && !validArea(draft)) return;
            save(draft);
            close();
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") close();
          }}
        >
          <label>
            City or ZIP
            <input
              ref={input}
              type="text"
              placeholder="City, state or ZIP"
              value={draft}
              maxLength={80}
              autoComplete="off"
              onChange={(event) => setDraft(event.currentTarget.value)}
            />
          </label>
          <button
            type="submit"
            className="primary"
            disabled={!clear && !validArea(draft)}
          >
            {clear ? "Clear" : "Save"}
          </button>
          <button
            type="button"
            className="min-h-11 px-1 text-accent"
            onClick={close}
          >
            Cancel
          </button>
        </form>
      )}
    </>
  );
}
