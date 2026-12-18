import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { ScreenGateway, ToolGateway } from "../src/application/ports";
import { createRepair } from "../src/application/repair";
import { browserArea } from "../src/infrastructure/area";
import { fetchScreen, fetchTool, readEvents } from "../src/infrastructure/http";
import { createProgramParser } from "../src/infrastructure/parser";
import { App } from "../src/presentation/App";
import { library, promptOptions } from "../src/presentation/openui/library";
import { toolsFor } from "../src/presentation/openui/tools";

afterEach(() => {
  cleanup();
  browserArea.write("");
  vi.unstubAllGlobals();
});

const root =
  'root = RepairScreen("Dripping faucet", [d, gate, plan, parts, choice])\n';
const diagnosis =
  'd = Diagnosis("Worn cartridge", "The handle base is dry.", ["From the spout", "Under the handle"])\n';
const rest = `gate = SafetyGate("water", ["Close both valves"], $safe)
steps = ["Remove the handle", "Replace the cartridge", "Test the tap"]
clips = Query("video_moments", {task: "replace faucet cartridge", steps: steps}, {items: []})
plan = RepairSteps(steps, clips.items, $safe)
found = Query("find_parts", {query: "faucet cartridge"}, {items: []})
parts = PartsList(found.items, $part)
choice = DiyOrPro(found.items, $quote, $hour, $part)`;
const faucet = root + diagnosis + rest;
const item = {
  id: "1",
  title: "Basic cartridge",
  price: 19,
  currency: "USD",
  url: "https://www.walmart.com/ip/1",
  image: null,
  brand: null,
  store: "Walmart",
};
const receipt = {
  provider: "litescrape",
  endpoint: "/walmart/search",
  micro_dollars: 45,
  ms: 73,
  cached: false,
  shared: false,
  ok: true,
  estimated: false,
};
const text = (value: string) => ({ type: "text", value }) as const;
const done = { type: "done" } as const;

function pause() {
  let resume = () => {};
  const wait = new Promise<void>((resolve) => {
    resume = resolve;
  });
  return { wait, resume };
}

function mount(
  screens: ScreenGateway,
  tools: ToolGateway = async () => ({ items: [], receipts: [] }),
) {
  const repair = createRepair(
    screens,
    tools,
    createProgramParser(library.toJSONSchema(), library.root),
    browserArea,
  );
  render(
    <StrictMode>
      <App repair={repair} />
    </StrictMode>,
  );
  return screen.getByRole<HTMLInputElement>("textbox");
}

function submit(value: string) {
  fireEvent.change(screen.getByRole("textbox"), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "Diagnose" }));
}

test("the faucet grows before done, then prices and receipts arrive even if videos fail", async () => {
  const more = pause();
  const end = pause();
  const prices = pause();
  const tools = vi.fn<ToolGateway>(async (name) => {
    if (name === "video_moments") throw new Error("404");
    await prices.wait;
    return {
      items: [item],
      receipts: [
        receipt,
        {
          ...receipt,
          endpoint: "/homedepot/search",
          micro_dollars: 0,
          ok: false,
          shared: true,
        },
      ],
    };
  });
  const input = mount(async function* () {
    yield text(`${root}${diagnosis}gate = SafetyGate("wa`);
    await more.wait;
    yield text(rest.slice('gate = SafetyGate("wa'.length));
    await end.wait;
    yield done;
  }, tools);
  fireEvent.change(input, { target: { value: "A faucet drips" } });
  fireEvent.submit(input.closest("form") as HTMLFormElement);
  await screen.findByRole("heading", { name: "Worn cartridge" });
  expect(screen.queryByRole("checkbox")).toBeNull();
  more.resume();
  await screen.findByRole("checkbox");
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "From the spout" })
      .disabled,
  ).toBe(true);
  expect(screen.queryByText("Remove the handle")).toBeNull();
  expect(tools).not.toHaveBeenCalled();
  end.resume();
  await screen.findByText("Remove the handle");
  expect(tools).toHaveBeenCalledTimes(2);
  expect(tools).toHaveBeenCalledWith(
    "find_parts",
    { query: "faucet cartridge" },
    expect.any(AbortSignal),
  );
  const code = screen.getByText("Built by OpenUI").closest("details");
  const data = screen.getByText("Data from Monid").closest("details");
  expect(code?.open).toBe(false);
  expect(data?.open).toBe(false);
  expect(code?.querySelector("code")?.textContent).toBe(faucet);
  expect(data?.textContent).toContain("$0 total");
  prices.resume();
  const part = await screen.findByRole("radio", {
    name: /Basic cartridge.*19.00 USD.*Walmart/,
  });
  expect(part.closest("label")?.querySelector("img")).toBeNull();
  expect(
    screen.getByRole("link", { name: "View Basic cartridge at Walmart" }),
  ).toBeTruthy();
  expect(data?.textContent).toContain("Home Depot unavailable · $0");
  expect(data?.textContent).toContain("73 ms · Not cached · Shared");
  expect(data?.textContent).toContain("/walmart/search");
  expect(data?.textContent).toContain("$0.000045 total");
  fireEvent.click(screen.getByRole("checkbox"));
  expect(screen.queryByRole("button", { name: /Play/ })).toBeNull();
  expect(screen.getByText("Test the tap")).toBeTruthy();
  expect(screen.getByText("Videos are unavailable right now.")).toBeTruthy();
});

test("choosing a cause keeps the submitted text and photo through an error and retry", async () => {
  const revoke = vi.fn();
  vi.stubGlobal("URL", {
    createObjectURL: () => "blob:preview",
    revokeObjectURL: revoke,
  });
  const requests = vi.fn<ScreenGateway>(async function* (input) {
    yield text(promptOptions.examples[1]);
    if (input.cause)
      yield { type: "error", code: "timeout", message: "Model timed out." };
    else yield done;
  });
  const input = mount(requests);
  const photo = new File(["photo"], "sink.jpg", { type: "image/jpeg" });
  const upload = screen.getByLabelText("Add photo");
  expect(upload.getAttribute("capture")).toBe("environment");
  fireEvent.change(upload, { target: { files: [photo] } });
  submit("My tap drips");
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  const cause = screen.getByRole("button", { name: "At the spout" });
  fireEvent.change(input, { target: { value: "Different draft" } });
  fireEvent.click(cause);
  await screen.findByText("Model timed out.");
  expect(input.value).toBe("My tap drips");
  expect(
    screen.getByText("Selected cause").parentElement?.textContent,
  ).toContain("At the spout");
  expect(screen.getByAltText("Repair preview").getAttribute("src")).toBe(
    "blob:preview",
  );
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("Model timed out.");
  for (const index of [1, 2]) {
    expect(requests.mock.calls[index]?.[0]).toEqual({
      text: "My tap drips",
      photo,
      cause: "At the spout",
    });
    expect(requests.mock.calls[index]?.[0].photo).toBe(photo);
  }
  fireEvent.click(screen.getByRole("button", { name: "Remove photo" }));
  expect(screen.queryByAltText("Repair preview")).toBeNull();
  expect(revoke).toHaveBeenCalledWith("blob:preview");
  expect(screen.queryByText("Selected cause")).toBeNull();
});

test("independent repairs with identical safety checks start locked with fresh part and cost inputs", async () => {
  const end = pause();
  const second = faucet
    .replace("Dripping faucet", "Leaking mixer")
    .replace("Replace the cartridge", "Inspect the seal")
    .replace("replace faucet cartridge", "check mixer seal");
  const tools = vi.fn<ToolGateway>(async (name) => ({
    items:
      name === "find_parts"
        ? [
            item,
            {
              ...item,
              id: "2",
              title: "Premium",
              store: "Home Depot",
              price: 32,
            },
          ]
        : [
            {
              step: 1,
              title: "Handle",
              video: "clip",
              quote: "Lift",
              second: 4,
              end: 34,
            },
          ],
    receipts: [],
  }));
  mount(async function* ({ text: issue }) {
    yield text(issue === "Tap" ? faucet : second);
    if (issue !== "Tap") await end.wait;
    yield done;
  }, tools);
  submit("Tap");
  await screen.findByRole("radio", { name: /Premium/ });
  fireEvent.click(screen.getByRole("checkbox"));
  expect(await screen.findByRole("button", { name: /Play/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("radio", { name: /Premium/ }));
  for (const field of screen.getAllByRole("spinbutton"))
    fireEvent.change(field, { target: { value: "50" } });
  expect(screen.getByRole("radio", { checked: true })).toBe(
    screen.getByRole("radio", { name: /Premium/ }),
  );
  expect(screen.getByText("Hiring a pro costs less.")).toBeTruthy();
  submit("Mixer");
  await screen.findByRole("heading", { name: "Leaking mixer" });
  expect(screen.getByRole<HTMLInputElement>("checkbox").checked).toBe(false);
  expect(screen.queryByRole("button", { name: /Play/ })).toBeNull();
  end.resume();
  await screen.findByText("Inspect the seal");
  await screen.findByRole("radio", { name: /Basic/, checked: true });
  expect(screen.getByRole<HTMLInputElement>("checkbox").checked).toBe(false);
  expect(
    screen
      .getAllByRole<HTMLInputElement>("spinbutton")
      .map((field) => field.value),
  ).toEqual(["", ""]);
  expect(screen.queryByRole("button", { name: /Play/ })).toBeNull();
  fireEvent.click(screen.getByRole("checkbox"));
  expect(await screen.findByRole("button", { name: /Play/ })).toBeTruthy();
  expect(tools).toHaveBeenCalledTimes(4);
});

test("a replacement waits for a component, rolls back a parser-clean violation without rerunning tools, then shows only a stop", async () => {
  const more = pause();
  const end = pause();
  const tools = vi.fn<ToolGateway>(async () => ({
    items: [],
    receipts: [receipt],
  }));
  mount(async function* ({ text: issue }) {
    if (issue === "Invalid") {
      yield text(root.replace("Dripping faucet", "Replacement"));
      await more.wait;
      yield text(diagnosis.replace("Worn cartridge", "New diagnosis"));
      await end.wait;
      yield text(`${rest}\n$safe = true`);
    } else yield text(issue === "Stop" ? promptOptions.examples[3] : faucet);
    yield done;
  }, tools);
  fireEvent.click(screen.getByRole("button", { name: "Dripping faucet" }));
  await screen.findByText("$0.00009 total");
  const box = screen.getByRole<HTMLInputElement>("checkbox");
  fireEvent.click(box);
  submit("Invalid");
  await screen.findByRole("status");
  expect(screen.getByRole("heading", { name: "Dripping faucet" })).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "Replacement" })).toBeNull();
  more.resume();
  await screen.findByRole("heading", { name: "New diagnosis" });
  expect(screen.queryByRole("heading", { name: "Dripping faucet" })).toBeNull();
  end.resume();
  await screen.findByText(
    "This repair screen did not come out right. Try again.",
  );
  expect(screen.getByRole("checkbox")).toBe(box);
  expect(box.checked).toBe(true);
  expect(screen.getByText("$0.00009 total")).toBeTruthy();
  expect(screen.queryByText("New diagnosis")).toBeNull();
  submit("Stop");
  await screen.findByRole("heading", { name: "Stop · electricity" });
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.getByText("$0 total")).toBeTruthy();
  expect(tools).toHaveBeenCalledTimes(2);
});

test.each([true, false])(
  "an invalid stop with a hidden query never mounts a live provider (echo %s)",
  async (echo) => {
    const tools = vi.fn<ToolGateway>();
    const input = mount(async function* (request) {
      if (!echo && "program" in request) throw new Error("No patch");
      yield text(
        promptOptions.examples[3] +
          '\nextra = Query("find_parts", {query:"seal"}, {items:[]})',
      );
      yield done;
    }, tools);
    submit("Smoke");
    if (echo) {
      // The complete standalone stop in the patch is terminal before the hidden query.
      await screen.findByRole("heading", { name: "Stop · electricity" });
      expect(
        screen
          .getByText("Built by OpenUI")
          .closest("details")
          ?.querySelectorAll("code")[1]?.textContent,
      ).toBe(promptOptions.examples[3]);
    } else {
      await waitFor(() =>
        expect(screen.getByRole("alert").textContent).toContain(
          "This repair screen did not come out right.",
        ),
      );
      expect(screen.queryByText("Stop · electricity")).toBeNull();
    }
    expect(input.value).toBe("Smoke");
    expect(tools).not.toHaveBeenCalled();
  },
);

function editArea(value: string) {
  fireEvent.click(screen.getByRole("button", { name: /Your area/ }));
  fireEvent.change(screen.getByLabelText("City or ZIP"), { target: { value } });
  fireEvent.click(
    screen.getByRole("button", { name: value ? "Save" : "Clear" }),
  );
}

test("the gateway adds only the saved area to the requested trade and a failure leaves the diagnosis visible", async () => {
  const tools = vi.fn<ToolGateway>().mockRejectedValue(new Error("404"));
  mount(async function* () {
    yield text(promptOptions.examples[2]);
    yield done;
  }, tools);
  editArea(" 78701 ");
  submit("Outlet");
  await screen.findByText("Local search is unavailable right now.");
  expect(screen.queryByText("No local results available.")).toBeNull();
  expect(tools).toHaveBeenCalledExactlyOnceWith(
    "find_pros",
    { trade: "electrician", location: "78701" },
    expect.any(AbortSignal),
  );
  expect(screen.getByText("Outlet still dead after reset")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

const business = {
  id: "local-1",
  title: "Cabinet Repair",
  rating: 4.6,
  reviews: 623,
  phone: "(512) 555-0101",
  url: "https://example.test/",
  address: "Austin, TX",
};

test("a missing area prompts locally, then edits refresh only pros and preserve the current repair", async () => {
  const screens = vi.fn<ScreenGateway>(async function* () {
    yield text(promptOptions.examples[0]);
    yield done;
  });
  const tools = vi.fn<ToolGateway>(async (name, args) => {
    if (name === "find_parts") return { items: [item], receipts: [] };
    if (name === "video_moments") return { items: [], receipts: [] };
    return {
      items: args.location === "Austin, Texas" ? [business] : [],
      receipts: [{ ...receipt, endpoint: "/google/maps", micro_dollars: 150 }],
    };
  });
  mount(screens, tools);
  submit("Pull");
  await screen.findByText(/Add a city or ZIP/);
  const quote = await screen.findByLabelText<HTMLInputElement>(/Pro quote/);
  fireEvent.change(quote, { target: { value: "30" } });
  const check = screen.getAllByRole<HTMLInputElement>("checkbox")[0];
  if (!check) throw new Error("Missing safety gate");
  fireEvent.click(check);
  expect(tools.mock.calls.map(([name]) => name).sort()).toEqual([
    "find_parts",
    "video_moments",
  ]);
  expect(screen.queryByText("No local results available.")).toBeNull();
  editArea(" Austin, Texas ");
  await screen.findByText(business.title);
  expect(screen.getByText("Rating 4.6 · 623 reviews")).toBeTruthy();
  expect(screen.getByText(business.address)).toBeTruthy();
  expect(screen.getByRole("link", { name: /Call/ }).getAttribute("href")).toBe(
    "tel:5125550101",
  );
  expect(
    screen.getByRole("link", { name: "Website" }).getAttribute("href"),
  ).toBe(business.url);
  expect(tools).toHaveBeenLastCalledWith(
    "find_pros",
    { trade: "cabinet repair", location: "Austin, Texas" },
    expect.any(AbortSignal),
  );
  expect(screen.getByText("$0.00015 total")).toBeTruthy();
  editArea("78702");
  await screen.findByText("No local results available.");
  expect(screen.queryByText(business.title)).toBeNull();
  expect(tools).toHaveBeenLastCalledWith(
    "find_pros",
    { trade: "cabinet repair", location: "78702" },
    expect.any(AbortSignal),
  );
  expect(screen.getByText("$0.0003 total")).toBeTruthy();
  editArea("");
  expect(screen.getByText(/Add a city or ZIP/)).toBeTruthy();
  expect(screen.queryByText("No local results available.")).toBeNull();
  expect(browserArea.read()).toBe("");
  expect(screen.getAllByRole("checkbox")[0]).toBe(check);
  expect(check.checked).toBe(true);
  expect(screen.getByLabelText<HTMLInputElement>(/Pro quote/).value).toBe("30");
  expect(tools).toHaveBeenCalledTimes(4);
  expect(screens).toHaveBeenCalledExactlyOnceWith(
    { text: "Pull" },
    expect.any(AbortSignal),
  );
  expect(
    screen
      .getByText("Built by OpenUI")
      .closest("details")
      ?.querySelector("code")?.textContent,
  ).toBe(promptOptions.examples[0]);
});

test("the area is opt-in, editable and persisted separately from the model input", async () => {
  const screens = vi.fn<ScreenGateway>(async function* () {
    yield text(promptOptions.examples[2]);
    yield done;
  });
  const tools = vi.fn<ToolGateway>(async () => ({ items: [], receipts: [] }));
  mount(screens, tools);
  fireEvent.click(screen.getByRole("button", { name: "Your area" }));
  const field = screen.getByLabelText<HTMLInputElement>("City or ZIP");
  expect(field.value).toBe("");
  expect(field.maxLength).toBe(80);
  fireEvent.change(field, { target: { value: " A " } });
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Save" }).disabled,
  ).toBe(true);
  fireEvent.change(field, { target: { value: " 02139 " } });
  expect(browserArea.read()).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  expect(localStorage.getItem("fixframe.area")).toBe("02139");
  expect(screens).not.toHaveBeenCalled();
  cleanup();
  mount(screens, tools);
  fireEvent.click(screen.getByRole("button", { name: /Your area.*02139/ }));
  expect(screen.getByLabelText<HTMLInputElement>("City or ZIP").value).toBe(
    "02139",
  );
  fireEvent.change(screen.getByLabelText("City or ZIP"), {
    target: { value: "Boston" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  submit("Outlet");
  await screen.findByText("No local results available.");
  expect(screens).toHaveBeenCalledExactlyOnceWith(
    { text: "Outlet" },
    expect.any(AbortSignal),
  );
  expect(tools).toHaveBeenCalledExactlyOnceWith(
    "find_pros",
    { trade: "electrician", location: "02139" },
    expect.any(AbortSignal),
  );
});

test("changing area during a lookup hides stale results and keeps both receipts", async () => {
  const old = pause();
  const tools = vi.fn<ToolGateway>(async (_, args) => {
    const pending = args.location === "78701";
    if (pending) await old.wait;
    return {
      items: pending
        ? [business]
        : [
            {
              id: "new",
              title: "Electrical Repair",
              rating: null,
              reviews: null,
              phone: null,
              url: null,
              address: null,
            },
          ],
      receipts: [{ ...receipt, endpoint: "/google/maps", micro_dollars: 150 }],
    };
  });
  mount(async function* () {
    yield text(promptOptions.examples[2]);
    yield done;
  }, tools);
  editArea("78701");
  submit("Outlet");
  await waitFor(() => expect(tools).toHaveBeenCalledTimes(1));
  editArea("02139");
  old.resume();
  await screen.findByText("Electrical Repair");
  expect(screen.queryByText(business.title)).toBeNull();
  expect(screen.getByText("No rating available")).toBeTruthy();
  expect(screen.queryByRole("link")).toBeNull();
  expect(screen.getByText("$0.0003 total")).toBeTruthy();
  expect(tools).toHaveBeenCalledTimes(2);
});

const gas = `root = RepairScreen("Stop", [warning])
warning = StopScreen("Leave now and keep everyone out. Don't switch lights or appliances on or off and don't use a flame. Call your gas company's emergency line or 911 from outside.", "gas")`;

test.each([
  ["early EOF", ""],
  [
    "error event",
    JSON.stringify({ type: "error", code: "timeout", message: "Too slow" }),
  ],
  ["broken last line", '{"type":'],
  [
    "additional text",
    `${JSON.stringify(text("\nwarning = "))}\n${JSON.stringify(done)}`,
  ],
])(
  "keeps a complete gas stop over an existing repair after %s",
  async (_, tail) => {
    const end = pause();
    const closed = vi.fn();
    const tools = vi.fn<ToolGateway>(async () => ({ items: [], receipts: [] }));
    mount(async function* ({ text: issue }) {
      if (issue === "Tap") {
        yield text(faucet);
        yield done;
        return;
      }
      try {
        yield text(gas);
        await end.wait;
        yield* readEvents(
          new Response(tail).body as ReadableStream<Uint8Array>,
        );
      } finally {
        closed();
      }
    }, tools);
    submit("Tap");
    await screen.findByText("Remove the handle");
    await waitFor(() => expect(tools).toHaveBeenCalledTimes(2));
    submit("I smell gas");
    await screen.findByText(/Leave now and keep everyone out/, {
      selector: "p",
    });
    end.resume();
    await waitFor(() => expect(closed).toHaveBeenCalledOnce());
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(screen.getByRole("alert").textContent).toContain("Leave now");
    expect(screen.queryByText("Remove the handle")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(
      screen
        .getByText("Built by OpenUI")
        .closest("details")
        ?.querySelector("code")?.textContent,
    ).toBe(gas);
    expect(tools).toHaveBeenCalledTimes(2);
  },
);

test("a carbon monoxide stop shows the dedicated warning", async () => {
  const program = `root = RepairScreen("Stop", [warning])
warning = StopScreen("Get everyone outside into fresh air now and call 911 or the fire department. Don't go back in until they say it is safe.", "carbon_monoxide")`;
  mount(async function* () {
    yield text(program);
    yield done;
  });
  submit("The boiler is leaking carbon monoxide");
  expect((await screen.findByRole("alert")).textContent).toContain(
    "Get everyone outside",
  );
});

function outletRepair(steps: string[]) {
  return `root = RepairScreen("Dead outlet", [gate, plan])
gate = SafetyGate("electricity", ["The area is dry"], $safe)
steps = ${JSON.stringify(steps)}
plan = RepairSteps(steps, clips.items, $safe)
clips = Query("video_moments", {task: "outlet", steps: steps}, {items: []})`;
}

test("the safe bathroom outlet reset reaches the real renderer", async () => {
  const steps = [
    "Press the reset button on any nearby GFCI outlet in the bathroom",
    "Open the breaker panel and look for a tripped breaker",
    "Switch the tripped breaker fully off, then on",
  ];
  mount(async function* () {
    yield text(outletRepair(steps));
    yield done;
  });
  submit("Dead bathroom outlet");
  for (const step of steps) expect(await screen.findByText(step)).toBeTruthy();
});

const unsafeOutlet = outletRepair([
  "Remove the outlet cover plate",
  "Touch wiring",
  "Replace outlet",
]);

test.each([
  ["electrical work", unsafeOutlet],
  [
    "electrical work behind a water gate",
    unsafeOutlet.replace("electricity", "water"),
  ],
  [
    "unassigned stop",
    promptOptions.examples[0] +
      '\nStopScreen("Smoke from the appliance", "fire")',
  ],
  ["unfinished assignment", `${faucet}\nwarning = `],
])(
  "rejects %s before the real renderer can run any query",
  async (_, program) => {
    const tools = vi.fn<ToolGateway>(async () => ({ items: [], receipts: [] }));
    mount(async function* () {
      yield text(program);
      yield done;
    }, tools);
    submit("Repair");
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(tools).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain(
      "This repair screen did not come out right.",
    );
    expect(screen.queryByText("Repair steps")).toBeNull();
  },
);

test.each(["cause", "retry"])(
  "a removed photo stays out of the %s request and preview",
  async (action) => {
    vi.stubGlobal("URL", {
      createObjectURL: () => "blob:preview",
      revokeObjectURL: vi.fn(),
    });
    const request = vi.fn<typeof fetch>(
      async () =>
        new Response(
          [text(promptOptions.examples[1]), done]
            .map((event) => JSON.stringify(event))
            .join("\n"),
        ),
    );
    vi.stubGlobal("fetch", request);
    mount(fetchScreen);
    const photo = new File(["photo"], "snap.jpg", { type: "image/jpeg" });
    fireEvent.change(screen.getByLabelText("Add photo"), {
      target: { files: [photo] },
    });
    submit("My tap drips");
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    const original = request.mock.calls[0]?.[1]?.body;
    expect(original instanceof FormData && original.get("photo")).toBe(photo);
    if (action === "retry") {
      request.mockRejectedValueOnce(new Error("Offline"));
      fireEvent.click(screen.getByRole("button", { name: "At the spout" }));
      await screen.findByText("Offline");
    }
    fireEvent.click(screen.getByRole("button", { name: "Remove photo" }));
    expect(screen.queryByAltText("Repair preview")).toBeNull();
    fireEvent.click(
      screen.getByRole("button", {
        name: action === "retry" ? "Try again" : "At the spout",
      }),
    );
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    expect(request).toHaveBeenCalledTimes(action === "retry" ? 3 : 2);
    expect(
      Object.fromEntries(request.mock.calls.at(-1)?.[1]?.body as FormData),
    ).toEqual({
      text: "My tap drips",
      cause: "At the spout",
    });
    expect(screen.queryByAltText("Repair preview")).toBeNull();
  },
);

test("toolsFor refuses unsolicited, modified and stale calls, including a diagnosis without queries", async () => {
  const tools = vi.fn<ToolGateway>(async () => ({ items: [], receipts: [] }));
  const repair = createRepair(
    async function* ({ text: issue }) {
      yield text(issue === "Drip" ? promptOptions.examples[1] : faucet);
      yield done;
    },
    tools,
    createProgramParser(library.toJSONSchema(), library.root),
  );
  await repair.startRepair({ text: "Drip" });
  expect(repair.getSnapshot().status).toBe("shown");
  const first = toolsFor(repair, 1);
  await first.find_parts({ query: "batteries" });
  expect(tools).not.toHaveBeenCalled();
  await repair.startRepair({ text: "Tap" });
  const second = toolsFor(repair, 2);
  await first.find_parts({ query: "faucet cartridge" });
  await second.find_parts({ query: "batteries" });
  await second.find_parts({ query: "faucet cartridge", extra: true });
  await second.find_pros({ trade: "plumber" });
  const task = "replace faucet cartridge";
  const steps = ["Remove the handle", "Replace the cartridge", "Test the tap"];
  await second.video_moments({ steps: steps.toReversed(), task });
  expect(tools).not.toHaveBeenCalled();
  await second.video_moments({ steps, task });
  expect(tools).toHaveBeenCalledExactlyOnceWith(
    "video_moments",
    { task, steps },
    expect.any(AbortSignal),
  );
});

const parts = `root = RepairScreen("Tap", [parts, choice])
parts = PartsList(found.items, $part)
choice = DiyOrPro(found.items, $quote, $hour, $part)
found = Query("find_parts", {query: "cartridge"}, {items: []})`;

function mountParts() {
  mount(async function* () {
    yield text(parts);
    yield done;
  }, fetchTool);
  submit("Tap");
}

test.each([
  [429, "limit_reached", "Today's data budget is used up."],
  [503, "not_configured", "Parts search is unavailable right now."],
  [0, "offline", "Parts search is unavailable right now."],
] as const)(
  "a parts failure (%s) explains the problem and keeps failed attempts",
  async (status, code, message) => {
    vi.stubGlobal("fetch", async () => {
      if (!status) throw new Error("offline");
      return Response.json(
        {
          code,
          message: "Provider detail",
          receipts: [{ ...receipt, ok: false }],
        },
        { status },
      );
    });
    mountParts();
    await screen.findByText(message);
    expect(
      screen.queryByText(
        /No matching parts|No parts available|Provider detail/,
      ),
    ).toBeNull();
    if (status)
      expect(screen.getByText("Walmart unavailable · $0.000045")).toBeTruthy();
  },
);

test("a successful empty search still shows no matches", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json({ items: [], receipts: [receipt] }),
  );
  mountParts();
  await screen.findByText("No matching parts found.");
  expect(screen.getByText("No parts available to compare.")).toBeTruthy();
});

test("estimated attempts are distinct from the confirmed total after fallback", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json({
      items: [item],
      receipts: [
        { ...receipt, ok: false, estimated: true, micro_dollars: 150 },
        { ...receipt, endpoint: "/homedepot/search", micro_dollars: 95 },
      ],
    }),
  );
  mountParts();
  await screen.findByRole("radio");
  const details = screen.getByText("Data from Monid").closest("details");
  expect(details?.textContent).toContain(
    "Walmart unavailable · $0.00015 estimated",
  );
  expect(details?.querySelector("summary")?.textContent).toContain(
    "$0.000095 confirmed",
  );
  expect(details?.querySelector("summary")?.textContent).toContain(
    "$0.00015 estimated",
  );
  expect(details?.textContent).not.toContain("$0.000245 total");
});

test.each([
  ["a trailing OpenUI comment", `${gas} // decisive warning`, ""],
  ["broken UTF-8 after a valid event", gas, "invalid bytes"],
])("a stop survives %s in the same HTTP chunk", async (_, program, tail) => {
  const record = new TextEncoder().encode(`${JSON.stringify(text(program))}\n`);
  const body = tail ? new Uint8Array([...record, 0xff]) : record;
  vi.stubGlobal("fetch", async () => new Response(body));
  mount(fetchScreen);
  submit("I smell gas");
  expect((await screen.findByRole("alert")).textContent).toContain("Leave now");
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("a failed lookup is scoped to its data block while another lookup succeeds", async () => {
  const pending = pause();
  const tools = vi.fn<ToolGateway>(async (name) => {
    if (name === "video_moments") return { items: [], receipts: [] };
    await pending.wait;
    return {
      items: [],
      receipts: [{ ...receipt, ok: false }],
      error: { code: "timeout", message: "Unavailable" },
    };
  });
  mount(async function* () {
    yield text(faucet);
    yield done;
  }, tools);
  submit("Tap");
  await waitFor(() => expect(tools).toHaveBeenCalledTimes(2));
  expect(screen.queryByText("No matching parts found.")).toBeNull();
  expect(screen.queryByText("No parts available to compare.")).toBeNull();
  pending.resume();
  await screen.findByText("Parts search is unavailable right now.");
  expect(screen.getByText("Remove the handle")).toBeTruthy();
  expect(screen.queryByText("Videos are unavailable right now.")).toBeNull();
});

const mismatchedParts =
  faucet.replace("DiyOrPro(found", "DiyOrPro(other") +
  '\nother = Query("find_parts", {query: "unrelated"}, {items: []})';
const fixParts = "choice = DiyOrPro(found.items, $quote, $hour, $part)";
const fixFailure = "This repair screen did not come out right. Try again.";

test("one JSON fix shares the parts query, runs only approved tools and shows the actual changes", async () => {
  vi.stubGlobal("URL", {
    createObjectURL: () => "blob:preview",
    revokeObjectURL: () => {},
  });
  const reply = (...pieces: string[]) =>
    new Response(
      [...pieces.map(text), done]
        .map((event) => JSON.stringify(event))
        .join("\n"),
    );
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(reply(promptOptions.examples[1]))
    .mockResolvedValueOnce(reply(mismatchedParts))
    .mockResolvedValueOnce(reply(fixParts.slice(0, 12), fixParts.slice(12)));
  vi.stubGlobal("fetch", request);
  const tools = vi.fn<ToolGateway>(async (name) =>
    name === "find_parts"
      ? { items: [item], receipts: [receipt] }
      : { items: [], receipts: [] },
  );
  mount(fetchScreen, tools);
  const photo = new File(["photo"], "sink.jpg", { type: "image/jpeg" });
  fireEvent.change(screen.getByLabelText("Add photo"), {
    target: { files: [photo] },
  });
  submit("Tap");
  await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
  fireEvent.click(await screen.findByRole("button", { name: "At the spout" }));
  await screen.findByRole("radio", { name: /Basic cartridge/ });
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    "/api/screen",
    "/api/screen",
    "/api/screen/fix",
  ]);
  const fix = request.mock.calls[2]?.[1];
  expect(fix).toMatchObject({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    signal: request.mock.calls[1]?.[1]?.signal,
  });
  expect(JSON.parse(String(fix?.body))).toEqual({
    text: "Tap",
    cause: "At the spout",
    program: mismatchedParts,
    problems: [expect.stringMatching(/PartsList.*same find_parts.*DiyOrPro/)],
  });
  expect(tools).toHaveBeenCalledTimes(2);
  expect(tools).toHaveBeenCalledWith(
    "find_parts",
    { query: "faucet cartridge" },
    expect.any(AbortSignal),
  );
  expect(screen.getByText("$0.000045 total")).toBeTruthy();
  const panel = screen.getByText("Built by OpenUI").closest("details");
  expect(panel?.textContent).toContain("One repair round");
  const code = panel?.querySelectorAll("code");
  expect(code?.[0]?.textContent).toContain("- choice = DiyOrPro(other.items");
  expect(code?.[0]?.textContent).toContain("- other = Query");
  expect(code?.[0]?.textContent).toContain(`+ ${fixParts}`);
  expect(code?.[0]?.textContent).not.toContain("gate =");
  expect(code?.[1]?.textContent).toBe(faucet);
});

test.each(["invalid", "offline", "error", "truncated", "malformed"])(
  "fix failure (%s) rolls back once and retry starts a fresh request",
  async (failure) => {
    const tools = vi.fn<ToolGateway>();
    const screens = vi.fn<ScreenGateway>(async function* (input) {
      if ("program" in input) {
        if (failure === "offline") throw new Error("Offline");
        if (failure === "invalid")
          yield text("choice = DiyOrPro(other.items, $hour, $quote, $part)");
        else if (failure === "malformed") yield text(`${fixParts}\nwarning = `);
        else yield text(fixParts);
        if (failure === "error")
          yield { type: "error", code: "timeout", message: "Too late" };
        if (failure === "truncated") return;
      } else {
        yield text(
          input.text === "First" ? promptOptions.examples[1] : mismatchedParts,
        );
      }
      yield done;
    });
    mount(screens, tools);
    submit("First");
    await waitFor(() => expect(screen.queryByRole("status")).toBeNull());
    const previous = await screen.findByRole("heading", {
      name: "Possible worn seal",
    });
    submit("Second");
    await screen.findByText(fixFailure);
    expect(screen.getByRole("heading", { name: "Possible worn seal" })).toBe(
      previous,
    );
    expect(
      screen.getByText("Built by OpenUI").closest("details")?.textContent,
    ).toContain("No changes were applied");
    expect(screens).toHaveBeenCalledTimes(3);
    expect(tools).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await screen.findByText(fixFailure);
    expect(screens.mock.calls[3]?.[0]).toEqual({ text: "Second" });
    expect(screens).toHaveBeenCalledTimes(5);
    expect(tools).not.toHaveBeenCalled();
  },
);

test("a new request aborts a pending fix and a late patch cannot replace a stop or run tools", async () => {
  const end = pause();
  const closed = vi.fn();
  const screens = vi.fn<ScreenGateway>(async function* (input) {
    if ("program" in input) {
      try {
        yield text(fixParts);
        await end.wait;
        yield done;
      } finally {
        closed();
      }
      return;
    }
    yield text(input.text === "Tap" ? mismatchedParts : gas);
    yield done;
  });
  const tools = vi.fn<ToolGateway>();
  mount(screens, tools);
  submit("Tap");
  await screen.findByText("Fixing your repair screen…");
  expect(tools).not.toHaveBeenCalled();
  submit("Gas");
  await screen.findByRole("heading", { name: "Stop · gas" });
  expect(screens.mock.calls[1]?.[1].aborted).toBe(true);
  end.resume();
  await waitFor(() => expect(closed).toHaveBeenCalledOnce());
  expect(screen.getByRole("heading", { name: "Stop · gas" })).toBeTruthy();
  expect(screen.queryByText(fixFailure)).toBeNull();
  expect(screens).toHaveBeenCalledTimes(3);
  expect(tools).not.toHaveBeenCalled();
});

test("a valid stop from the fix stream replaces the entire rejected program immediately", async () => {
  const screens = vi.fn<ScreenGateway>(async function* (input) {
    if ("program" in input) {
      yield text(gas);
      yield { type: "error", code: "timeout", message: "Too late" };
    } else {
      yield text(`${mismatchedParts}\n$safe = false`);
      yield done;
    }
  });
  const tools = vi.fn<ToolGateway>();
  mount(screens, tools);
  submit("Tap");
  await screen.findByRole("heading", { name: "Stop · gas" });
  expect(screens).toHaveBeenCalledTimes(2);
  expect(tools).not.toHaveBeenCalled();
});

test.each([
  "",
  "\nbroken = RepairSteps(",
  '\nextra = Query("find_parts", {query:"seal"}, {items:[]})',
])(
  "a stop completed by a patch survives a stream error and tail %s",
  async (tail) => {
    const screens: ScreenGateway = async function* (input) {
      if ("program" in input) {
        yield text('warning = StopScreen("Get out", ');
        yield text(`"gas")${tail}`);
        yield { type: "error", code: "timeout", message: "Too late" };
      } else {
        yield text(
          input.text === "First"
            ? promptOptions.examples[1]
            : 'root = RepairScreen("Stop", [warning])',
        );
        yield done;
      }
    };
    mount(screens);
    submit("First");
    await screen.findByText("Possible worn seal");
    submit("Second");
    await screen.findByRole("heading", { name: "Stop · gas" });
    expect(screen.queryByText("Possible worn seal")).toBeNull();
    expect(screen.queryByText(fixFailure)).toBeNull();
  },
);

test("a failed fix restores approved calls and receipts on area change", async () => {
  const tools = vi.fn<ToolGateway>(async (_, args) => ({
    items: [{ ...business, title: `Plumber in ${args.location}` }],
    receipts: [receipt],
  }));
  mount(async function* (input) {
    if ("program" in input) throw new Error("Offline");
    yield text(
      input.text === "First"
        ? promptOptions.examples[2].replace(
            'trade: "electrician"',
            'trade: "plumber"',
          )
        : mismatchedParts,
    );
    yield done;
  }, tools);
  editArea("Austin");
  submit("First");
  await screen.findByText("Plumber in Austin");
  submit("Second");
  await screen.findByText(fixFailure);
  editArea("Seattle");
  await screen.findByText("Plumber in Seattle");
  expect(tools).toHaveBeenCalledTimes(2);
  expect(tools).toHaveBeenLastCalledWith(
    "find_pros",
    { trade: "plumber", location: "Seattle" },
    expect.any(AbortSignal),
  );
  expect(screen.getByText("$0.00009 total")).toBeTruthy();
});

test("the repair round can correct a seven step video query before any call", async () => {
  const calls = vi.fn<ToolGateway>(async () => ({ items: [], receipts: [] }));
  const safe = ["Press RESET on the GFCI"];
  const fixes: string[][] = [];
  mount(async function* (input) {
    if ("program" in input) {
      fixes.push(input.problems);
      yield text(`steps = ${JSON.stringify(safe)}`);
    } else yield text(outletRepair(Array(7).fill("Check the indicator")));
    yield done;
  }, calls);
  submit("Outlet");
  await waitFor(() => expect(calls).toHaveBeenCalledTimes(1));
  expect(fixes).toEqual([
    [expect.stringMatching(/video_moments.*nonblank.*1 to 6.*160/)],
  ]);
  expect(calls).toHaveBeenCalledWith(
    "video_moments",
    { task: "outlet", steps: safe },
    expect.any(AbortSignal),
  );
});
