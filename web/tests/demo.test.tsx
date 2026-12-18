import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createRepair } from "../src/application/repair";
import { sameArguments } from "../src/domain/screen";
import { receipt } from "../src/infrastructure/http";
import { createProgramParser } from "../src/infrastructure/parser";
import {
  createReplay,
  type Recording,
  recordedArea,
  safeToolData,
} from "../src/infrastructure/replay";
import { library } from "../src/presentation/openui/library";
import { results } from "../src/presentation/openui/schemas";
import { toolsFor } from "../src/presentation/openui/tools";
import { RecordedApp } from "../src/presentation/RecordedApp";

const request = vi.fn<typeof fetch>();
vi.mock("react-dom/client", { spy: true });

beforeEach(() => {
  vi.stubGlobal("fetch", request.mockReset());
});

afterEach(() => {
  cleanup();
  vi.mocked(createRoot).mock.results[0]?.value.unmount();
  vi.mocked(createRoot).mockClear();
  document.body.replaceChildren();
  history.replaceState(null, "", "/");
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  expect(request).not.toHaveBeenCalled();
});

async function openPage(path: string, demoOnly = false) {
  vi.resetModules();
  vi.stubEnv("VITE_DEMO_ONLY", demoOnly ? "true" : undefined);
  history.replaceState(null, "", path);
  document.body.innerHTML = '<div id="root"></div>';
  await import("../src/main");
  await screen.findByText("FixFrame");
}

test("the demo menu shows recorded scenarios and a link back to live entry", async () => {
  await openPage("/?demo");
  expect(screen.getByText("Recorded answers")).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByLabelText("Add photo")).toBeNull();
  expect(
    screen.getByRole("navigation", { name: "Recorded scenarios" }),
  ).toBeTruthy();
  expect(screen.queryByText(/Synthetic example/)).toBeNull();
  expect(
    Array.from(document.querySelectorAll("nav a"), (link) =>
      link.getAttribute("href"),
    ).sort(),
  ).toEqual(["?demo=faucet", "?demo=gas", "?demo=outlet"]);
  expect(
    screen.getByRole("link", { name: "Live mode" }).getAttribute("href"),
  ).toBe("/");
});

test("a direct link plays through the renderer with recorded parts, receipts and an explanation for missing causes", async () => {
  await openPage("/?demo=sample");
  expect(screen.getByText("Recorded answers")).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
  await screen.findByRole(
    "radio",
    { name: /Round drawer knob/ },
    { timeout: 3000 },
  );
  expect(screen.getByText("$0.000045 total")).toBeTruthy();
  expect(screen.queryByText(/Built live by OpenUI/)).toBeNull();
  expect(
    screen.getByText("Recorded · first block 0.3 s · whole screen 0.6 s"),
  ).toBeTruthy();
  expect(
    screen.getByRole<HTMLButtonElement>("button", {
      name: "The knob",
      description: /no recorded answer/,
    }).disabled,
  ).toBe(true);
  expect(
    screen.getByRole("link", { name: "All scenarios" }).getAttribute("href"),
  ).toBe("?demo");
});

test.each(["/", "/?demo", "/?demo=unknown"])(
  "the demo-only build at %s has no live entry",
  async (path) => {
    await openPage(path, true);
    expect(screen.getByText("Recorded answers")).toBeTruthy();
    expect(
      screen.queryByRole("link", { name: /Synthetic example/ }),
    ).toBeNull();
    expect(screen.getByRole("link", { name: /kitchen faucet/ })).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Live mode" })).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
  },
);

test("the default build still opens live entry at the root", async () => {
  await openPage("/");
  expect(screen.queryByText("Recorded answers")).toBeNull();
  expect(screen.getByRole("textbox", { name: "What broke?" })).toBeTruthy();
});

test("an option plays its own recording only for the same original description", async () => {
  const input = { text: "Drawer" };
  const initial: Recording = {
    input,
    events: [
      {
        type: "text",
        ms: 0,
        value:
          'root = RepairScreen("Drawer", [d])\nd = Diagnosis("Loose part", "What moves?", ["Knob", "Slide"])',
      },
      { type: "done", ms: 0 },
    ],
    tools: [],
  };
  const followup: Recording = {
    input: { ...input, cause: "Knob" },
    events: [
      {
        type: "text",
        ms: 0,
        value:
          'root = RepairScreen("Loose knob", [d])\nd = Diagnosis("Possible loose screw", "The knob moves.")',
      },
      { type: "done", ms: 0 },
    ],
    tools: [],
  };
  const recordings = [
    initial,
    followup,
    { ...followup, input: { text: "Cabinet", cause: "Slide" } },
  ];
  const { screens, tools } = createReplay(recordings);
  const repair = createRepair(
    screens,
    tools,
    createProgramParser(library.toJSONSchema(), library.root),
  );
  render(
    <RecordedApp
      repair={repair}
      scenarios={recordings.map(({ input }, index) => ({
        id: String(index),
        input,
      }))}
      id="0"
      liveAvailable={false}
    />,
  );
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  const option = await screen.findByRole<HTMLButtonElement>("button", {
    name: "Knob",
  });
  expect(option.disabled).toBe(false);
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Slide" }).disabled,
  ).toBe(true);
  fireEvent.click(option);
  await screen.findByRole("heading", { name: "Possible loose screw" });
  expect(screen.getByText("Selected cause · Knob")).toBeTruthy();
});

const files = import.meta.glob<Recording>("../src/demo/*.json", {
  eager: true,
  import: "default",
});

function replay(recording: Recording) {
  const { screens, tools } = createReplay([
    {
      ...recording,
      events: recording.events.map((event) => ({ ...event, ms: 0 })),
    },
  ]);
  return createRepair(
    screens,
    tools,
    createProgramParser(library.toJSONSchema(), library.root),
    {
      read: () => recordedArea,
      write: () => {},
    },
  );
}

test.each(Object.entries(files))(
  "bundled %s replays the exact approved calls with bounded, safe results",
  async (_, recording) => {
    const parser = createProgramParser(library.toJSONSchema(), library.root);
    expect(recording.events.at(-1)?.type).toBe("done");
    let raw = "";
    let ms = 0;
    for (const [index, event] of recording.events.entries()) {
      expect(event.ms).toBeGreaterThanOrEqual(ms);
      ms = event.ms;
      if (event.type === "text") raw += event.value;
      else expect(index).toBe(recording.events.length - 1);
    }
    const result = parser.validate(raw);
    expect(result.violations).toEqual([]);
    const repair = replay(recording);
    await repair.startRepair(recording.input);
    expect(repair.getSnapshot()).toMatchObject({
      status: "shown",
      screen: { kind: result.kind, approved: result.approved },
    });
    const calls = [...recording.tools];
    for (const { tool, args } of result.approved) {
      const expected =
        tool === "find_pros" ? { ...args, location: recordedArea } : args;
      const index = calls.findIndex(
        (call) => call.tool === tool && sameArguments(expected, call.args),
      );
      expect(index).toBeGreaterThanOrEqual(0);
      const [stored] = calls.splice(index, 1);
      if (!stored) throw new Error("Missing recording");
      expect(stored.args).toEqual(expected);
      const answer = stored.result;
      expect(safeToolData(answer)).toBe(true);
      expect(results[tool].parse(answer.items)).toEqual(answer.items);
      expect(receipt.array().parse(answer.receipts)).toEqual(answer.receipts);
      if (tool === "video_moments") {
        const steps = new Set<number>();
        expect(Array.isArray(args.steps)).toBe(true);
        for (const clip of results.video_moments.parse(answer.items)) {
          expect(Number.isInteger(clip.step)).toBe(true);
          expect(clip.step).toBeGreaterThan(0);
          expect(clip.step).toBeLessThanOrEqual(
            (args.steps as string[]).length,
          );
          expect(steps.has(clip.step)).toBe(false);
          steps.add(clip.step);
          expect(clip.second).toBeLessThan(clip.end);
          expect(clip.quote.trim().split(/\s+/).length).toBeLessThanOrEqual(30);
          expect(Array.from(clip.quote).length).toBeLessThanOrEqual(200);
        }
      }
      const played = await repair.callTool(1, tool, args);
      expect(played.error?.message).not.toBe("Tool unavailable.");
      expect(played).toEqual({
        items: answer.items,
        error: answer.error,
        lookupArea: tool === "find_pros" ? recordedArea : undefined,
      });
    }
    expect(calls).toEqual([]);
    expect(repair.getSnapshot().screen?.receipts).toEqual(
      recording.tools.flatMap(({ result }) => result.receipts),
    );
  },
);

test.each([
  "Cut the live wire",
  "Disconnect the red and black wires",
  "Remove the breaker panel",
  "Disconnect the gas line",
  "Cut through the load bearing joist",
])("outlet replay rejects the unsafe step %s", async (step) => {
  const recording = structuredClone(
    files["../src/demo/outlet.json"] as Recording,
  );
  const program = recording.events
    .map((event) => (event.type === "text" ? event.value : ""))
    .join("");
  const steps = recording.tools.find(({ tool }) => tool === "video_moments")
    ?.args.steps as string[];
  const [first, ...rest] = steps;
  if (!first) throw new Error("Missing step");
  const target = { plan: "plan", step: 1, stepText: first };
  const parser = createProgramParser(library.toJSONSchema(), library.root);
  const patch = `steps = ${JSON.stringify([step, ...rest])}`;
  const merged = parser.merge(program, patch, target);
  expect(parser.validate(merged)).toMatchObject({
    kind: "invalid",
    approved: [],
  });
  recording.events = [
    { type: "text", value: merged, ms: 0 },
    { type: "done", ms: 0 },
  ];
  const repair = replay(recording);
  await repair.startRepair(recording.input);
  expect(repair.getSnapshot().screen).toBeUndefined();
});

test.each([
  { title: "Open the junction box" },
  { quote: "Remove the cover plate" },
  { quote: "Cut the gas pipe" },
  { title: "Notch a joist" },
])("unsafe outlet clip %j never reaches the player", async (bad) => {
  const recording = structuredClone(
    files["../src/demo/outlet.json"] as Recording,
  );
  const video = recording.tools.find((entry) => entry.tool === "video_moments");
  if (!video) throw new Error("Missing video");
  video.result = {
    items: [
      {
        step: 1,
        title: "Reset",
        quote: "Press reset",
        video: "example",
        second: 2,
        end: 10,
        ...bad,
      },
    ],
    receipts: [],
  };
  const repair = replay(recording);
  await repair.startRepair(recording.input);
  expect((await repair.callTool(1, "video_moments", video.args)).items).toEqual(
    [],
  );
  expect((await toolsFor(repair, 1).video_moments(video.args)).items).toEqual(
    [],
  );
});

test("the stop uses the recording's terminal text event, even without waiting for done", async () => {
  await openPage("/?demo=gas");
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("in 18\u00a0ms");
  expect(screen.getByText("Recorded answers")).toBeTruthy();
  expect(screen.queryByText(/Built live/)).toBeNull();
  expect(screen.queryByText(/Data from Monid/)).toBeNull();
});

test("faucet replay keeps five ordered offers and hides incomplete quotes without losing clips", async () => {
  const recording = files["../src/demo/faucet.json"] as Recording;
  const repair = replay(recording);
  await repair.startRepair(recording.input);
  const tools = toolsFor(repair, 1);
  const parts = recording.tools.find((call) => call.tool === "find_parts");
  const videos = recording.tools.find((call) => call.tool === "video_moments");
  if (!parts || !videos) throw new Error("Missing faucet lookups");
  const offers = await tools.find_parts(parts.args);
  expect(offers.items).toEqual(
    parts.result.items.filter((_, index) => index !== 1),
  );
  const clips = results.video_moments.parse(
    (await tools.video_moments(videos.args)).items,
  );
  expect(clips.map(({ quote }) => Boolean(quote))).toEqual([
    true,
    true,
    false,
    true,
    false,
    true,
  ]);
  expect(results.find_parts.parse(parts.result.items)).toHaveLength(6);
  expect(results.video_moments.parse(videos.result.items)[4]?.quote).toContain(
    "wiggle back and",
  );
});
