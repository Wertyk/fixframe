import type {
  ScreenEvent,
  ScreenGateway,
  ToolGateway,
} from "../application/ports";
import { type ApprovedQuery, sameArguments } from "../domain/screen.ts";
import type { RepairInput } from "../domain/session";

// The API requires a location even though the program can only specify a trade.
// Use a fixed public example for both recording and playback.
export const recordedArea = "78701";

export type Recording = {
  input: Pick<RepairInput, "text" | "cause">;
  events: (Exclude<ScreenEvent, { type: "error" }> & { ms: number })[];
  tools: (ApprovedQuery & { result: Awaited<ReturnType<ToolGateway>> })[];
};

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    const timer = setTimeout(finish, ms);
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    }
    signal.addEventListener("abort", finish);
  });
}

export function createReplay(recordings: Recording[]) {
  // Both ports receive the same signal for the lifetime of a repair.
  const sessions = new WeakMap<AbortSignal, Recording>();

  const screens: ScreenGateway = async function* (input, signal) {
    // A direct selection identifies its exact recording, even for two photos
    // with the same description. A cause creates a new input in the use case.
    const recording =
      recordings.find((item) => item.input === input) ??
      recordings.find(
        ({ input: { text, cause } }) =>
          input.text === text && input.cause === cause,
      );
    if (!recording || "program" in input || input.photo) {
      yield {
        type: "error",
        code: "unavailable",
        message: "There is no recorded answer for this request.",
      };
      return;
    }
    sessions.set(signal, recording);
    const start = performance.now();
    for (const { ms, ...event } of recording.events) {
      if (signal.aborted) return;
      const remaining = ms - (performance.now() - start);
      if (remaining > 0) await wait(remaining, signal);
      if (signal.aborted) return;
      yield event;
    }
  };

  const tools: ToolGateway = async (name, args, signal) => {
    signal.throwIfAborted();
    const answer = sessions
      .get(signal)
      ?.tools.find(
        (entry) => entry.tool === name && sameArguments(entry.args, args),
      );
    return (
      answer?.result ?? {
        items: [],
        receipts: [],
        error: { code: "unavailable", message: "Tool unavailable." },
      }
    );
  };

  return { screens, tools };
}
