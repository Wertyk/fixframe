import { afterEach, expect, test, vi } from "vitest";
import type { ScreenEvent } from "../application/ports";
import { createReplay, type Recording } from "./replay";

const input = { text: "Drawer" };
const args = { task: "Knob", steps: ["Check", "Turn"] };
const result = {
  items: [{ step: 1 }],
  receipts: [
    {
      provider: "test",
      endpoint: "/lookup",
      micro_dollars: 23,
      ms: 10,
      cached: false,
      shared: false,
      ok: true,
      estimated: false,
    },
  ],
};
const recording: Recording = {
  input,
  events: [
    { ms: 150, type: "text", value: "one" },
    { ms: 300, type: "text", value: "two" },
    { ms: 300, type: "text", value: "three" },
    { ms: 600, type: "done" },
  ],
  tools: [{ tool: "video_moments", args, result }],
};

afterEach(() => {
  vi.useRealTimers();
});

async function collect(
  stream: AsyncIterable<ScreenEvent>,
  events: ScreenEvent[],
) {
  for await (const event of stream) events.push(event);
}

test("replays the initial wait, simultaneous pieces and final pause at the original times", async () => {
  vi.useFakeTimers();
  const { screens } = createReplay([recording]);
  const events: ScreenEvent[] = [];
  const finished = collect(
    screens(input, new AbortController().signal),
    events,
  );
  await vi.advanceTimersByTimeAsync(149);
  expect(events).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  expect(events).toEqual([{ type: "text", value: "one" }]);
  await vi.advanceTimersByTimeAsync(149);
  expect(events).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(events).toHaveLength(3);
  await vi.advanceTimersByTimeAsync(299);
  expect(events).toHaveLength(3);
  await vi.advanceTimersByTimeAsync(1);
  await finished;
  expect(events).toEqual(recording.events.map(({ ms: _, ...event }) => event));
});

test("cancel immediately clears the pending timer and stops the stream", async () => {
  vi.useFakeTimers();
  const { screens } = createReplay([recording]);
  const controller = new AbortController();
  const events: ScreenEvent[] = [];
  const finished = collect(screens(input, controller.signal), events);
  await vi.advanceTimersByTimeAsync(160);
  controller.abort();
  await finished;
  expect(events).toHaveLength(1);
  expect(vi.getTimerCount()).toBe(0);
});

test("answers belong to a single repair and require the exact tool, keys and ordered steps", async () => {
  vi.useFakeTimers();
  const other = { text: "Drawer", cause: "Handle" };
  const { screens, tools } = createReplay([
    recording,
    { ...recording, input: other, tools: [] },
  ]);
  const a = new AbortController().signal;
  const b = new AbortController().signal;
  const done = Promise.all([
    collect(screens(input, a), []),
    collect(screens(other, b), []),
  ]);
  await vi.runAllTimersAsync();
  await done;
  expect(
    await tools(
      "video_moments",
      { steps: [...args.steps], task: args.task },
      a,
    ),
  ).toEqual(result);
  const missing = {
    items: [],
    receipts: [],
    error: { code: "unavailable", message: expect.any(String) },
  };
  expect(await tools("video_moments", args, b)).toEqual(missing);
  expect(await tools("find_parts", args, a)).toEqual(missing);
  expect(await tools("video_moments", { ...args, extra: true }, a)).toEqual(
    missing,
  );
  expect(
    await tools("video_moments", { ...args, steps: ["Turn", "Check"] }, a),
  ).toEqual(missing);
});

test("an unknown cause or markup repair cannot fall back to the original screen", async () => {
  const { screens } = createReplay([recording]);
  for (const request of [
    { ...input, cause: "Loose" },
    { ...input, program: "bad", problems: [] },
  ]) {
    const events: ScreenEvent[] = [];
    await collect(screens(request, new AbortController().signal), events);
    expect(events).toEqual([
      expect.objectContaining({ type: "error", code: "unavailable" }),
    ]);
  }
});

test("a direct selection distinguishes recordings with identical descriptions", async () => {
  const first: Recording = {
    input: { ...input },
    events: [{ ms: 0, type: "done" }],
    tools: [],
  };
  const second: Recording = {
    ...first,
    input: { ...input },
    tools: recording.tools,
  };
  const { screens, tools } = createReplay([first, second]);
  const signal = new AbortController().signal;
  await collect(screens(second.input, signal), []);
  expect(await tools("video_moments", args, signal)).toEqual(result);
});
