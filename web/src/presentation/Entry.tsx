import { useEffect, useRef, useState } from "react";
import type { RepairInput } from "../domain/session";

const examples = [
  {
    label: "Dripping faucet",
    text: "My faucet drips even when it’s turned off.",
    drawing: (
      <>
        <path d="M5 38h16M9 38V21a4 4 0 0 1 4-4h18a7 7 0 0 1 7 7v3h-7v-2a2 2 0 0 0-2-2H16v15M13 17v-6m-7 0h14M5 8v6m16-6v6" />
        <path
          className="detail"
          d="M35 32c-1.6 2.7-4 5-4 7a4 4 0 0 0 8 0c0-2-2.4-4.3-4-7Z"
        />
      </>
    ),
  },
  {
    label: "Squeaky door",
    text: "My bedroom door squeaks whenever I open it.",
    drawing: (
      <>
        <path d="M8 40V8h24v32M8 8l17-4v40L8 40m11-15h1m-15 15h6m17 0h7" />
        <path className="detail" d="m37 15 3-3m-3 9h6m-6 6 3 3" />
      </>
    ),
  },
  {
    label: "Wobbly chair",
    text: "My wooden chair wobbles when I sit on it.",
    drawing: (
      <>
        <path d="M11 39V7h22v18H10a2 2 0 0 0 0 4h26a2 2 0 0 0 0-4h-3v14M11 14h22m-15 0v11m8-11v11M14 29v10h-3m19-10v10h3" />
        <path className="detail" d="m38 32 4-2m-5 7 5 1M6 17l-3-3m3 8-4 1" />
      </>
    ),
  },
];

function Photo({ file, remove }: { file: File; remove: () => void }) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const src = URL.createObjectURL(file);
    setUrl(src);
    return () => URL.revokeObjectURL(src);
  }, [file]);
  return (
    <div className="attachment">
      <img src={url} alt="Repair preview" />
      <span className="truncate">{file.name}</span>
      <button
        type="button"
        className="icon-button"
        aria-label="Remove photo"
        onClick={remove}
      >
        <svg aria-hidden="true" viewBox="0 0 24 24">
          <path d="m6 6 12 12M6 18 18 6" />
        </svg>
      </button>
    </div>
  );
}

type EntryProps = {
  draft: RepairInput;
  edit: (input: RepairInput) => void;
  submit: (input: RepairInput) => void;
};

export function Entry({ draft, edit, submit }: EntryProps) {
  const field = useRef<HTMLInputElement>(null);
  const { text, photo, cause } = draft;
  const empty = !photo && !text.trim();
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (empty) return;
        field.current?.blur();
        submit(draft);
      }}
    >
      <div className="entry">
        <input
          ref={field}
          aria-label="What broke?"
          placeholder="What broke?"
          type="text"
          value={text}
          maxLength={1000}
          autoComplete="off"
          enterKeyHint="go"
          onChange={(event) => edit({ text: event.currentTarget.value, photo })}
        />
        <label
          className="icon-button camera"
          title={photo ? "Replace photo" : "Add photo"}
        >
          <svg aria-hidden="true" viewBox="0 0 24 24">
            <path d="M4 7h3l2-3h6l2 3h3a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2Z" />
            <circle cx="12" cy="13" r="4" />
          </svg>
          <input
            type="file"
            className="sr-only"
            aria-label={photo ? "Replace photo" : "Add photo"}
            accept="image/jpeg,image/png,image/webp"
            capture="environment"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              if (file) edit({ text, photo: file });
              event.currentTarget.value = "";
            }}
          />
        </label>
        <button type="submit" className="primary" disabled={empty}>
          Diagnose
        </button>
      </div>
      {photo && <Photo file={photo} remove={() => edit({ text })} />}
      {cause && (
        <div className="cause">
          <span>Selected cause</span> {cause}
        </div>
      )}
      {empty && (
        <fieldset className="examples">
          <legend>Try an example</legend>
          <div>
            {examples.map(({ label, text, drawing }) => (
              <button
                key={label}
                type="button"
                onClick={() => submit({ text })}
              >
                <svg aria-hidden="true" viewBox="0 0 48 48">
                  {drawing}
                </svg>
                {label}
                <svg aria-hidden="true" viewBox="0 0 24 24">
                  <path d="m9 6 6 6-6 6" />
                </svg>
              </button>
            ))}
          </div>
        </fieldset>
      )}
    </form>
  );
}
