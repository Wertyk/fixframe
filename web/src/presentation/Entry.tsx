import { useEffect, useRef, useState } from "react";
import type { RepairInput } from "../domain/session";

const examples = [
  {
    label: "Dripping faucet",
    text: "My faucet drips even when it’s turned off.",
  },
  {
    label: "Squeaky door",
    text: "My bedroom door squeaks whenever I open it.",
  },
  { label: "Wobbly chair", text: "My wooden chair wobbles when I sit on it." },
];

export function StartIntro() {
  return (
    <>
      <h1>
        Say what broke.
        <br />
        <span className="text-accent">Get the repair screen.</span>
      </h1>
      <p>
        See what might be wrong, what to make safe first and whether to call a
        pro. Get repair steps with video clips and part prices when available.
      </p>
    </>
  );
}

export function StartFooter() {
  return (
    <>
      <section className="features">
        <section className="repair-card">
          <span className="mono text-accent">2:04</span>
          <h2>Video clips for your steps</h2>
          <p>
            Jump to a moment found in the video's subtitles when a clip is
            available.
          </p>
        </section>
        <section className="repair-card">
          <span className="mono text-safe">about a second</span>
          <h2>Built live, piece by piece</h2>
          <p>
            That’s the average wait for the first block in our tests. OpenUI
            streams in the rest.
          </p>
        </section>
        <section className="repair-card">
          <span className="mono text-safe">$5.85</span>
          <h2>DIY or pro, in your numbers</h2>
          <p>
            A real Walmart price, the quote you got and what your hour is worth.
            Code does the math.
          </p>
        </section>
        <section className="repair-card">
          <span className="mono text-accent">Stop</span>
          <h2>Safety first, by rule</h2>
          <p>
            Gas, sparks and smoke get a stop screen before any model is asked.
          </p>
        </section>
      </section>
      <footer>
        <span>
          Parts from Walmart, videos from YouTube, pros from Google Maps, all
          through Monid.
        </span>
        <span className="mono">
          from about $0.006 of data per repair; cached repeats cost $0
        </span>
      </footer>
    </>
  );
}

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
          placeholder="My kitchen faucet drips even when it’s off"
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
          Build my screen
          <svg aria-hidden="true" viewBox="0 0 24 24">
            <path d="M5 12h14M13 6l6 6-6 6" />
          </svg>
        </button>
      </div>
      {photo && <Photo file={photo} remove={() => edit({ text })} />}
      {cause && (
        <div className="cause">
          <span>Selected cause</span> {cause}
        </div>
      )}
      {empty && (
        <div className="examples">
          <span>Try</span>
          {examples.map(({ label, text }) => (
            <button
              key={label}
              type="button"
              className="option-button"
              onClick={() => submit({ text })}
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </form>
  );
}
