import { useEffect, useSyncExternalStore } from "react";
import type { Repair } from "../application/repair";
import type { RepairInput } from "../domain/session";
import { App } from "./App";
import { CauseAvailability } from "./openui/library";

type Scenario = { id: string; input: RepairInput };

type Props = {
  repair: Repair;
  scenarios: Scenario[];
  id: string;
  liveAvailable: boolean;
};

export function RecordedApp({ repair, scenarios, id, liveAvailable }: Props) {
  const initial = scenarios.find((scenario) => scenario.id === id);
  const state = useSyncExternalStore(repair.subscribe, repair.getSnapshot);
  useEffect(() => {
    if (initial) void repair.startRepair(initial.input);
  }, [repair, initial]);

  const input = state.status === "idle" ? initial?.input : state.input;
  const matching = scenarios.filter(
    (scenario) => scenario.input.text === input?.text,
  );
  const hasPros =
    state.status === "shown" &&
    state.screen.approved.some(({ tool }) => tool === "find_pros");

  return (
    <CauseAvailability.Provider
      value={{
        available: (cause) =>
          matching.some((scenario) => scenario.input.cause === cause),
        reason: "This demo has no recorded answer for the disabled options.",
      }}
    >
      <App
        repair={repair}
        headerAction={
          <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-1 text-sm">
            <strong className="rounded-full bg-tint px-3 py-1 text-accent">
              Recorded answers
            </strong>
            {liveAvailable && (
              <a className="underline" href="/">
                Live mode
              </a>
            )}
          </div>
        }
        entry={
          input ? (
            <section className="repair-card">
              <div className="flex justify-between gap-3 text-sm">
                <a className="underline" href="?demo">
                  All scenarios
                </a>
                <button
                  className="font-semibold text-accent"
                  type="button"
                  onClick={() => void repair.startRepair(input)}
                >
                  Replay
                </button>
              </div>
              <h2 className="text-lg font-semibold">{input.text || id}</h2>
              {input.cause && <p>Selected cause · {input.cause}</p>}
              {hasPros && <p>Recorded area · {repair.getArea()}</p>}
            </section>
          ) : (
            <nav aria-label="Recorded scenarios" className="grid gap-3">
              {id && <p role="alert">That recording is unavailable.</p>}
              <h2 className="text-xl font-semibold">Choose a scenario</h2>
              <p className="text-sm text-muted">
                Replay a repair without a model or API keys.
              </p>
              {scenarios.map(({ id, input }) => (
                <a
                  key={id}
                  href={`?demo=${encodeURIComponent(id)}`}
                  className="flex items-center justify-between gap-3 rounded-2xl border border-line bg-white p-4 font-semibold text-ink hover:border-accent hover:text-accent"
                >
                  <span>
                    {input.text || id}
                    {input.cause && ` · ${input.cause}`}
                  </span>
                  <svg
                    aria-hidden="true"
                    className="size-5 shrink-0 text-accent"
                    viewBox="0 0 24 24"
                  >
                    <path d="m9 6 6 6-6 6" />
                  </svg>
                </a>
              ))}
            </nav>
          )
        }
      />
    </CauseAvailability.Provider>
  );
}
