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
import { createProgramParser } from "../src/infrastructure/parser";
import { createReplay, type Recording } from "../src/infrastructure/replay";
import { library } from "../src/presentation/openui/library";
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
  expect(
    screen
      .getByRole("link", { name: /Synthetic example/ })
      .getAttribute("href"),
  ).toBe("?demo=sample");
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
      screen.getByRole("link", { name: /Synthetic example/ }),
    ).toBeTruthy();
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
  await screen.findByRole("heading", { name: "Loose knob" });
  expect(screen.getByText("Selected cause · Knob")).toBeTruthy();
});

test("bundled recordings contain only approved queries and bounded clips", () => {
  const parser = createProgramParser(library.toJSONSchema(), library.root);
  const files = import.meta.glob<Recording>("../src/demo/*.json", {
    eager: true,
    import: "default",
  });
  for (const [path, recording] of Object.entries(files)) {
    const raw = recording.events
      .map((event) => (event.type === "text" ? event.value : ""))
      .join("");
    const result = parser.validate(raw);
    expect(result.violations, path).toEqual([]);
    expect(recording.tools.map((entry) => entry.tool).sort(), path).toEqual(
      result.approved.map((query) => query.tool).sort(),
    );
    for (const entry of recording.tools) {
      if (entry.tool === "video_moments") {
        for (const clip of entry.result.items)
          expect(clip, path).toHaveProperty("end");
      }
    }
  }
});
