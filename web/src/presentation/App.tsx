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
import { BuildChip, ScreenContext } from "./Build";
import { Details } from "./Details";
import { Entry, StartFooter, StartIntro } from "./Entry";
import { Area, library, StepActions } from "./openui/library";
import { toolsFor } from "./openui/tools";

type Props = {
  repair: Repair;
  headerAction?: ReactNode;
  entry?: ReactNode;
  recorded?: boolean;
  allowStepChanges?: boolean;
  showPartImages?: boolean;
};

function advice(message: string) {
  if (/timed? out|timeout|took too long|\b504\b/i.test(message))
    return "The model took too long. Try again.";
  if (
    [
      "Choose a photo up to 8 MB.",
      "Choose a JPEG, PNG or WebP photo.",
      "Try a smaller photo.",
      "Check the form and add a description or photo.",
      "This repair screen did not come out right. Try again.",
      "The model is unavailable. Try again.",
      "There is no recorded answer for this request.",
    ].includes(message)
  )
    return message.replace("8 MB", "8\u00a0MB");
  if (/stream/i.test(message))
    return "The repair screen didn’t finish loading. Try again.";
  return "Can't reach the FixFrame server. Check that it is running and try again.";
}

export function App({
  repair,
  headerAction,
  entry,
  recorded = false,
  allowStepChanges = true,
  showPartImages = true,
}: Props) {
  const state = useSyncExternalStore(repair.subscribe, repair.getSnapshot);
  const area = useSyncExternalStore(repair.subscribe, repair.getArea);
  const [draft, setDraft] = useState<RepairInput>({ text: "" });
  const [editing, setEditing] = useState(false);
  useEffect(() => repair.cancel, [repair]);

  const { screen } = state;
  const streaming = state.status === "streaming";
  const preview = streaming && state.preview;
  const program = preview || screen?.program;
  const fixFailed = state.status === "failed" && state.fixFailed;
  const start = entry === undefined && !screen && !streaming;
  const stop = !preview && screen?.kind === "stop";
  const timing = streaming ? state.timing : screen?.timing;
  const stepActions =
    allowStepChanges &&
    screen?.kind === "repair" &&
    (state.status === "shown" || state.status === "failed")
      ? { report: repair.reportStepFailed, change: state.stepChange }
      : null;

  return (
    <main className={stop ? "stop-page" : start ? "start-page" : undefined}>
      <header className="masthead">
        <div className="brand">
          <svg aria-hidden="true" viewBox="0 0 34 34">
            <path d="M4 11V4h7M23 4h7v7M30 23v7h-7M11 30H4v-7" />
            <path d="M12 20l8-8m-3-1l4 4" />
          </svg>
          FixFrame
        </div>
        {start && (
          <nav aria-label="Recorded demos" className="demo-links">
            Recorded demos
            <a href="?demo=faucet">Faucet</a>
            <a href="?demo=outlet">Outlet</a>
            <a href="?demo=gas">Gas</a>
          </nav>
        )}
        {timing && !stop && <BuildChip timing={timing} recorded={recorded} />}
        {entry === undefined && !start && (
          <button
            className="edit-toggle"
            aria-label="Edit problem"
            type="button"
            aria-expanded={editing}
            onClick={() => setEditing(!editing)}
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M4 20l5-1 12-12-4-4L5 15zM14 6l4 4" />
            </svg>
            <span>Edit problem</span>
          </button>
        )}
        {headerAction ??
          (!stop && <AreaControl area={area} save={repair.setArea} />)}
      </header>
      {entry ?? (
        <section className="entry-section" hidden={!start && !editing}>
          {start && <StartIntro />}
          <Entry
            draft={draft}
            edit={(next) => {
              if (draft.photo && draft.photo !== next.photo)
                repair.removePhoto(draft.photo);
              setDraft(next);
            }}
            submit={(input) => {
              setEditing(false);
              setDraft(input);
              void repair.startRepair(input);
            }}
          />
        </section>
      )}
      {streaming && !preview && (
        <p className="stream-status" role="status">
          {state.fixing
            ? "Fixing your repair screen…"
            : "Building your screen…"}
        </p>
      )}
      {state.status === "failed" && (
        <div className="failure" role="alert">
          <span>{advice(state.message)}</span>
          <button
            type="button"
            className="option-button"
            onClick={() => {
              setDraft(state.input);
              setEditing(false);
              void repair.retry();
            }}
          >
            Try again
          </button>
        </div>
      )}
      {start && <StartFooter />}
      <Area.Provider value={area}>
        {/* Keep the last renderer mounted for rollback without repeating paid queries. */}
        {screen && (
          <div hidden={Boolean(preview)} inert={streaming}>
            <ScreenContext.Provider
              value={{
                ...screen,
                retained: streaming,
                showPartImages,
                blocksRendered: repair.blocksRendered,
              }}
            >
              <StepActions.Provider value={stepActions}>
                <Renderer
                  key={screen.session}
                  library={library}
                  response={screen.program}
                  toolProvider={
                    screen.kind === "repair"
                      ? toolsFor(repair, screen.session)
                      : undefined
                  }
                  queryLoader={null}
                  onAction={({ humanFriendlyMessage: cause }) => {
                    if (!cause) return;
                    setEditing(false);
                    setDraft({ ...screen.input, cause });
                    void repair.chooseCause(cause);
                  }}
                />
              </StepActions.Provider>
            </ScreenContext.Provider>
          </div>
        )}
        {preview && (
          <ScreenContext.Provider
            value={{ ...state, blocksRendered: repair.blocksRendered }}
          >
            <Renderer
              key={state.session}
              library={library}
              response={preview}
              isStreaming
            />
          </ScreenContext.Provider>
        )}
      </Area.Provider>
      {(program || fixFailed) && (
        <Details
          program={program}
          beforeFix={preview ? undefined : screen?.beforeFix}
          fixFailed={fixFailed}
        />
      )}
    </main>
  );
}
