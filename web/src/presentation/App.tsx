import { Renderer } from "@openuidev/react-lang";
import {
  type ReactNode,
  useEffect,
  useState,
  useSyncExternalStore,
} from "react";
import type { Repair } from "../application/repair";
import type { RepairInput } from "../domain/session";
import { AreaControl } from "./AreaControl";
import { Details } from "./Details";
import { Entry } from "./Entry";
import { Area, library } from "./openui/library";
import { toolsFor } from "./openui/tools";

type Props = {
  repair: Repair;
  headerAction?: ReactNode;
  entry?: ReactNode;
};

export function App({ repair, headerAction, entry }: Props) {
  const state = useSyncExternalStore(repair.subscribe, repair.getSnapshot);
  const area = useSyncExternalStore(repair.subscribe, repair.getArea);
  const [draft, setDraft] = useState<RepairInput>({ text: "" });
  useEffect(() => repair.cancel, [repair]);

  const { screen } = state;
  const streaming = state.status === "streaming";
  const preview = streaming && state.preview;
  const program = preview ? state.program : screen?.program;
  const fixFailed = state.status === "failed" && state.fixFailed;

  return (
    <main>
      <header className="masthead">
        <h1 className="brand">
          <svg aria-hidden="true" viewBox="0 0 32 32">
            <path d="M3 11V5a2 2 0 0 1 2-2h6m10 0h6a2 2 0 0 1 2 2v6m0 10v6a2 2 0 0 1-2 2h-6m-10 0H5a2 2 0 0 1-2-2v-6" />
            <path d="m22 13-4 1-1-4 2-2a6 6 0 0 0-6 7l-6 6 4 4 6-6a6 6 0 0 0 7-8Z" />
          </svg>
          FixFrame
        </h1>
        {headerAction ?? <AreaControl area={area} save={repair.setArea} />}
      </header>
      {entry ?? (
        <Entry
          draft={draft}
          edit={(next) => {
            if (draft.photo && draft.photo !== next.photo)
              repair.removePhoto(draft.photo);
            setDraft(next);
          }}
          submit={(input) => {
            setDraft(input);
            void repair.startRepair(input);
          }}
        />
      )}
      {streaming && (
        <p className="stream-status" role="status">
          {state.fixing
            ? "Fixing your repair screen…"
            : "Building your repair screen…"}
        </p>
      )}
      {state.status === "failed" && (
        <div className="failure" role="alert">
          <span>{state.message}</span>
          <button
            type="button"
            onClick={() => {
              setDraft(state.input);
              void repair.retry();
            }}
          >
            Try again
          </button>
        </div>
      )}
      <div className="result">
        {/* Preserve the last valid renderer for rollback without repeating paid queries. */}
        {screen && (
          <div hidden={Boolean(preview)} inert={streaming}>
            <Area.Provider value={area}>
              <Renderer
                key={screen.session}
                library={library}
                response={screen.program}
                toolProvider={
                  screen.kind === "repair"
                    ? toolsFor(repair, screen.session)
                    : undefined
                }
                queryLoader={
                  <p className="stream-status" role="status">
                    Looking up repair data…
                  </p>
                }
                onAction={({ humanFriendlyMessage: cause }) => {
                  if (!cause) return;
                  setDraft({ ...screen.input, cause });
                  void repair.chooseCause(cause);
                }}
              />
            </Area.Provider>
          </div>
        )}
        {preview && (
          <Renderer
            key={state.session}
            library={library}
            response={preview}
            isStreaming
          />
        )}
      </div>
      {(program || fixFailed) && (
        <Details
          program={program}
          beforeFix={preview ? undefined : screen?.beforeFix}
          fixFailed={fixFailed}
          receipts={preview ? [] : (screen?.receipts ?? [])}
        />
      )}
    </main>
  );
}
