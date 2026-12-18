import { createParser, Renderer } from "@openuidev/react-lang";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import reasons from "../../domain/reasons.json";
import { library, promptOptions } from "./library";
import { part } from "./schemas";

afterEach(cleanup);

const parser = createParser(library.toJSONSchema(), library.root);
const [repair, diagnosis, outlet, stop] = promptOptions.examples;
const emptyItems = async () => ({ items: [] });

test("the prompt examples parse cleanly and cover the whole library", () => {
  const components = new Set<string>();
  for (const example of promptOptions.examples) {
    const { meta, root } = parser.parse(example);
    expect(meta).toMatchObject({
      errors: [],
      unresolved: [],
      orphaned: [],
      incomplete: false,
    });
    expect(root?.typeName).toBe("RepairScreen");
    if (!root || !Array.isArray(root.props.children)) throw new Error(example);
    components.add(root.typeName);
    for (const child of root.props.children) {
      expect(child.type).toBe("element");
      components.add(child.typeName);
    }
  }
  expect(components).toEqual(new Set(Object.keys(library.components)));
});

test("the full repair lists all six components in display order", () => {
  const children = parser.parse(repair).root?.props.children;
  expect(
    Array.isArray(children) && children.map((child) => child.typeName),
  ).toEqual([
    "Diagnosis",
    "SafetyGate",
    "RepairSteps",
    "PartsList",
    "DiyOrPro",
    "ProList",
  ]);
});

test("a dead outlet after reset shows an explanation and electricians only", async () => {
  const find_pros = vi.fn(emptyItems);
  render(
    <Renderer
      library={library}
      response={outlet}
      toolProvider={{ find_pros }}
    />,
  );
  await waitFor(() => expect(find_pros).toHaveBeenCalledTimes(1));
  expect(find_pros).toHaveBeenCalledWith({ trade: "electrician" });
  expect(screen.getByText(/requires an electrician/)).toBeTruthy();
  expect(screen.getByText("Electricians near you")).toBeTruthy();
  expect(screen.queryByText("Repair steps")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("only a matching step can play, and unticking closes the player", async () => {
  const video_moments = vi.fn(async (_args: Record<string, unknown>) => ({
    items: [
      {
        step: 2,
        video: "test-clip",
        second: 37,
        end: 67,
        title: "Grip",
        quote: "Keep it straight.",
      },
    ],
  }));
  const provider = {
    video_moments,
    find_parts: emptyItems,
    find_pros: emptyItems,
  };
  const onStateUpdate = vi.fn();
  const view = render(
    <Renderer
      library={library}
      response={repair}
      toolProvider={provider}
      isStreaming
    />,
  );
  expect(video_moments).not.toHaveBeenCalled();
  view.rerender(
    <Renderer
      library={library}
      response={repair}
      toolProvider={provider}
      onStateUpdate={onStateUpdate}
    />,
  );
  await waitFor(() => expect(video_moments).toHaveBeenCalledTimes(1));
  const steps = screen
    .getByText("Hold the broken pull", { selector: ".step-text" })
    .closest("ol");
  expect(steps?.getAttribute("aria-disabled")).toBe("true");
  expect(
    screen
      .getAllByRole("listitem")
      .map((item) => item.querySelector(".step-text")?.textContent),
  ).toEqual(video_moments.mock.calls[0]?.[0].steps);
  expect(screen.queryByRole("button", { name: /Play/ })).toBeNull();
  const first = screen.getByLabelText("The door is supported");
  fireEvent.click(first);
  expect(steps?.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(screen.getByLabelText("Fingers are clear of the hinges"));
  expect(screen.queryByRole("button", { name: /Play/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /Seat a screwdriver/ }));
  const play = await screen.findByRole("button", { name: "Play from 0:37" });
  expect(play.closest(".step-panel")?.textContent).toContain(
    "Seat a screwdriver",
  );
  expect(steps?.getAttribute("aria-disabled")).toBe("false");
  expect(onStateUpdate).toHaveBeenCalledWith(
    expect.objectContaining({ $safe: true }),
  );
  fireEvent.click(play);
  expect(screen.getByTitle("Grip").getAttribute("src")).toBe(
    "https://www.youtube-nocookie.com/embed/test-clip?start=37&end=67",
  );
  expect(screen.getByText("Keep it straight.")).toBeTruthy();
  fireEvent.click(first);
  expect(steps?.getAttribute("aria-disabled")).toBe("true");
  expect(screen.queryByTitle("Grip")).toBeNull();
  expect(screen.queryByRole("button", { name: /Play/ })).toBeNull();
  expect(onStateUpdate).toHaveBeenLastCalledWith(
    expect.objectContaining({ $safe: false }),
  );
  expect(video_moments).toHaveBeenCalledTimes(1);
});

test("a generated true value cannot skip the checklist", () => {
  render(
    <Renderer
      library={library}
      response={
        'root = RepairScreen("X", [SafetyGate("general", ["Check"], $safe), RepairSteps(["Action"], [], $safe)])\n$safe = true'
      }
    />,
  );
  expect(screen.getByRole("list").getAttribute("aria-disabled")).toBe("true");
});

const oakPull = {
  id: "oak",
  title: "Pull",
  brand: "Oak",
  price: 15,
  currency: "USD",
  url: "https://example.org",
  image: "",
  store: "Walmart",
};
const pinePull = { ...oakPull, id: "pine", brand: "Pine", price: 4 };

test("the parts schema excludes fixed devices before display and comparison", () => {
  for (const title of [
    "15A GFCI outlet",
    "GFCI",
    "AFCI",
    "GFI",
    "Receptacle",
    "Breaker",
    "Dimmer",
  ])
    expect(part.safeParse({ ...oakPull, title }).success, title).toBe(false);
  for (const title of ["Plug-in GFCI outlet tester", "Plug-in night light"])
    expect(part.safeParse({ ...oakPull, title }).success, title).toBe(true);
});

test("part, quote and hour change the verdict without calling the host or repeating a query", async () => {
  const onAction = vi.fn();
  const onStateUpdate = vi.fn();
  const find_parts = vi.fn(async () => ({ items: [oakPull, pinePull] }));
  const find_pros = vi.fn(async () => ({ items: [] }));
  render(
    <Renderer
      library={library}
      response={repair}
      toolProvider={{ find_parts, find_pros, video_moments: emptyItems }}
      onAction={onAction}
      onStateUpdate={onStateUpdate}
    />,
  );
  await screen.findByRole("radio", { name: /Oak Pull/, checked: true });
  expect(screen.getByText(/DIY \$/).textContent).toContain("DIY $15 ·");
  expect(screen.queryByText(/DIY saves|cheaper|Same either way/)).toBeNull();
  const quote = screen.getByLabelText("The quote you got (USD)");
  fireEvent.change(quote, { target: { value: "25" } });
  expect(screen.getByText("DIY saves $10")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Your hour is worth (USD)"), {
    target: { value: "20" },
  });
  expect(screen.getByText("A pro is $10 cheaper")).toBeTruthy();
  fireEvent.click(screen.getByText("Pine Pull"));
  expect(onStateUpdate).toHaveBeenLastCalledWith(
    expect.objectContaining({ $part: "pine" }),
  );
  expect(screen.getByRole("radio", { checked: true })).toBe(
    screen.getByRole("radio", { name: /Pine Pull/ }),
  );
  expect(screen.getByText(/DIY \$/).textContent).toContain("DIY $24 ·");
  expect(screen.getByText("DIY saves $1")).toBeTruthy();
  fireEvent.change(quote, { target: { value: "" } });
  expect(screen.queryByText(/DIY saves|cheaper|Same either way/)).toBeNull();
  expect(onAction).not.toHaveBeenCalled();
  expect(find_parts).toHaveBeenCalledTimes(1);
  expect(find_pros).toHaveBeenCalledTimes(1);
});

test("a stale part id selects and prices the first item in new results", async () => {
  const find_parts = vi
    .fn()
    .mockResolvedValueOnce({ items: [oakPull, pinePull] })
    .mockResolvedValueOnce({
      items: [{ ...oakPull, brand: "Brass", price: 18 }],
    });
  const provider = {
    find_parts,
    find_pros: emptyItems,
    video_moments: emptyItems,
  };
  const props = {
    library,
    toolProvider: provider,
    initialState: { $part: "pine" },
  };
  const view = render(<Renderer {...props} response={repair} />);
  await screen.findByRole("radio", { name: /Pine Pull/, checked: true });
  expect(screen.getByText(/DIY \$/).textContent).toContain("DIY $4 ·");
  view.rerender(
    <Renderer
      {...props}
      response={repair.replace(
        "replacement cabinet pull",
        "brass cabinet pull",
      )}
    />,
  );
  await screen.findByRole("radio", { name: /Brass Pull/, checked: true });
  expect(screen.getByText(/DIY \$/).textContent).toContain("DIY $18 ·");
});

test("diagnosis choices send the tapped text to the host", () => {
  const onAction = vi.fn();
  render(
    <Renderer library={library} response={diagnosis} onAction={onAction} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "At the spout" }));
  expect(onAction).toHaveBeenCalledWith(
    expect.objectContaining({ humanFriendlyMessage: "At the spout" }),
  );
});

test("a stop screen is the whole visible answer", () => {
  render(<Renderer library={library} response={stop} />);
  expect(screen.getByRole("alert").textContent).toContain(
    "call a licensed electrician",
  );
  expect(screen.getAllByRole("heading")).toHaveLength(1);
});

test("the stop warning takes precedence even if the model adds repair content", () => {
  const mixed = stop.replace(
    "[warning]",
    '[Diagnosis("Issue", "Evidence"), warning]',
  );
  render(<Renderer library={library} response={mixed} />);
  expect(screen.getByRole("alert").textContent).toContain(
    "call a licensed electrician",
  );
  expect(screen.queryByText("Issue")).toBeNull();
});

const clip = {
  step: 1,
  title: "Grip",
  video: "clip",
  second: 7,
  end: 37,
  quote: "Hold still",
};
const videoProvider = { video_moments: async () => ({ items: [clip] }) };

test("pending and rejected replacement queries cannot show old clips, prices or verdicts", async () => {
  let reject = () => {};
  const pending = new Promise<never>((_, fail) => {
    reject = () => fail(new Error("Unavailable"));
  });
  const props = {
    library,
    initialState: { $quote: 25 },
    toolProvider: {
      video_moments: vi
        .fn()
        .mockResolvedValueOnce({ items: [clip] })
        .mockReturnValue(pending),
      find_parts: vi
        .fn()
        .mockResolvedValueOnce({ items: [oakPull] })
        .mockReturnValue(pending),
      find_pros: emptyItems,
    },
  };
  const view = render(<Renderer {...props} response={repair} />);
  fireEvent.click(screen.getByLabelText("The door is supported"));
  fireEvent.click(screen.getByLabelText("Fingers are clear of the hinges"));
  await screen.findByRole("button", { name: /Play from/ });
  await screen.findByText("DIY saves $10");
  const next = repair
    .replace("Hold the broken pull", "Brace the pull")
    .replace("replacement cabinet pull", "drawer pull");
  function expectNoStaleResults() {
    expect(
      screen.getByText("Brace the pull", { selector: ".step-text" }),
    ).toBeTruthy();
    expect(
      screen.queryByText(/Grip|Oak Pull|\$15|DIY \$|DIY saves|cheaper/),
    ).toBeNull();
  }
  view.rerender(<Renderer {...props} response={next} />);
  expect(view.container.querySelector('[aria-busy="true"]')).toBeTruthy();
  expectNoStaleResults();
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await act(async () => reject());
    expect(view.container.querySelector('[aria-busy="false"]')).toBeTruthy();
    expectNoStaleResults();
  } finally {
    errors.mockRestore();
  }
});

const plan = `plan = RepairSteps(steps, clips.items, $safe)
steps = ["Check alignment", "Check alignment", "Test the pull"]
clips = Query("video_moments", {task: "pull", steps: steps}, {items: []})`;
const gated = `root = RepairScreen("Pull", [gate, plan])
gate = SafetyGate("general", ["Ready"], $safe)
${plan}`;

test("instructions stay visible but only completed gates can enable videos", async () => {
  const response =
    gated.replace("[gate, plan]", "[gate, second, plan]") +
    '\nsecond = SafetyGate("electricity", ["Dry", "Unplugged", "Cool"], $safe)';
  render(
    <Renderer
      library={library}
      response={response}
      toolProvider={videoProvider}
    />,
  );
  expect(screen.getByText("Test the pull")).toBeTruthy();
  expect(
    await screen.findByText(/Videos unlock after the safety checks/),
  ).toBeTruthy();
  const ticks = screen.getAllByRole<HTMLInputElement>("checkbox");
  fireEvent.click(screen.getByLabelText("Ready"));
  expect(ticks.map((box) => box.checked)).toEqual([true, false, false, false]);
  expect(screen.getByRole("list").getAttribute("aria-disabled")).toBe("true");
  for (const box of ticks.slice(1)) fireEvent.click(box);
  fireEvent.click(await screen.findByRole("button", { name: /Play from/ }));
  fireEvent.click(screen.getByLabelText("Dry"));
  expect(screen.queryByTitle("Grip")).toBeNull();
  expect(screen.queryByRole("button", { name: /Play from/ })).toBeNull();
});

test.each(["[]", '[" "]', '["Dry", "Dry"]'])(
  "invalid checks %s cannot unlock videos",
  (checks) => {
    const response = gated.replace('["Ready"]', checks);
    render(
      <Renderer
        library={library}
        response={response}
        toolProvider={videoProvider}
      />,
    );
    for (const box of screen.queryAllByRole("checkbox")) fireEvent.click(box);
    expect(screen.getByRole("list").getAttribute("aria-disabled")).toBe("true");
  },
);

test.each(["[[warn]]", '[RepairScreen("Inner", [warn])]'])(
  "a stop inside %s replaces the entire repair",
  (nested) => {
    const response =
      gated.replace("[gate, plan]", `[gate, plan, ${nested}]`) +
      '\nwarn = StopScreen("Gas leak", "gas")';
    render(<Renderer library={library} response={response} />);
    expect(screen.getByRole("alert").textContent).toContain("Leave now");
    expect(screen.queryByText("Pull")).toBeNull();
    expect(screen.queryByText("Repair steps")).toBeNull();
    expect(screen.queryByRole("checkbox")).toBeNull();
  },
);

test.each([true, false])(
  "a changed plan unmounts the original player (streaming %s)",
  async (isStreaming) => {
    const props = { library, toolProvider: videoProvider };
    const view = render(<Renderer {...props} response={gated} />);
    fireEvent.click(screen.getByLabelText("Ready"));
    fireEvent.click(await screen.findByRole("button", { name: /Play from/ }));
    const frame = screen.getByTitle("Grip");
    const response = gated.replace(
      '"Check alignment", "Check alignment", "Test the pull"',
      '"Test the pull", "Inspect", "Finish"',
    );
    view.rerender(
      <Renderer {...props} response={response} isStreaming={isStreaming} />,
    );
    expect(frame.isConnected).toBe(false);
    view.rerender(<Renderer {...props} response={response} />);
    expect(screen.queryByText("Close video")).toBeNull();
    fireEvent.click(screen.getByLabelText("Ready"));
    expect(screen.queryByTitle("Grip")).toBeNull();
    expect(screen.getByRole("list").getAttribute("aria-disabled")).toBe("true");
  },
);

const comparison = `root = RepairScreen("Pull", [parts, choice])
parts = PartsList(found.items, $part)
choice = DiyOrPro(found.items, $quote, $hour, $part)
found = Query("find_parts", {query: "pull"}, {items: []})`;

function compareItems(items: unknown[], initialState = {}) {
  const props = {
    library,
    initialState,
    toolProvider: { find_parts: async () => ({ items, failure: null }) },
  };
  return render(<Renderer {...props} response={comparison} />);
}

test.each([null, -1, 1000000.001, 1e307, Number.NaN, Number.POSITIVE_INFINITY])(
  "a missing or invalid price (%s) cannot produce a verdict",
  async (price) => {
    compareItems([{ ...oakPull, price }], { $quote: 25 });
    expect(await screen.findByText("Oak Pull")).toBeTruthy();
    expect(screen.getAllByText(/price unavailable/i).length).toBeGreaterThan(0);
    expect(
      screen.queryByText(/DIY \$|DIY saves|cheaper|Same either way/),
    ).toBeNull();
  },
);

test("empty results explain why no comparison is available", async () => {
  compareItems([], { $quote: 25 });
  expect(await screen.findByText(/no parts/i)).toBeTruthy();
  expect(
    screen.queryByText(/DIY \$|DIY saves|cheaper|Same either way/),
  ).toBeNull();
});

test("only parts in the comparison currency are offered and inputs show it", async () => {
  compareItems([
    { ...oakPull, price: 100 },
    { ...pinePull, price: 95, currency: "EUR" },
  ]);
  await screen.findByText("Oak Pull");
  expect(screen.getAllByRole("radio")).toHaveLength(1);
  expect(screen.getByLabelText(/Your hour is worth.*USD/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText(/The quote you got.*USD/), {
    target: { value: "98" },
  });
  expect(screen.getByText("A pro is $2 cheaper")).toBeTruthy();
});

test("the list and verdict round half up from decimal amounts", async () => {
  compareItems([{ ...oakPull, price: 2.675 }]);
  await screen.findByText("Oak Pull");
  expect(screen.getByText("$2.68")).toBeTruthy();
  expect(screen.getByText(/DIY \$/).textContent).toContain("DIY $2.68 ·");
  fireEvent.change(screen.getByLabelText(/The quote you got/), {
    target: { value: "2.67" },
  });
  expect(screen.getByText("A pro is $0.01 cheaper")).toBeTruthy();
  fireEvent.change(screen.getByLabelText(/The quote you got/), {
    target: { value: "2.675" },
  });
  expect(screen.getByText("Same either way")).toBeTruthy();
});

test.each([
  { $hour: -100, $quote: 1 },
  { $quote: 1e307, $hour: 2e306 },
  { $quote: -1 },
])("invalid bound amounts %o cannot produce a verdict", async (state) => {
  compareItems([oakPull], state);
  await screen.findByText("Oak Pull");
  expect(screen.queryByText(/DIY saves|cheaper|Same either way/)).toBeNull();
});

test("reordering alternatives keeps the selected id and its price", async () => {
  const basic = { ...pinePull, price: 10 };
  const premium = { ...oakPull, price: 50 };
  const find_parts = vi
    .fn()
    .mockResolvedValueOnce({ items: [basic, premium] })
    .mockResolvedValueOnce({ items: [premium, basic] });
  const props = {
    library,
    toolProvider: { find_parts },
    initialState: { $quote: 25 },
  };
  const view = render(<Renderer {...props} response={comparison} />);
  fireEvent.click(await screen.findByText("Oak Pull"));
  expect(screen.getByText("A pro is $25 cheaper")).toBeTruthy();
  view.rerender(
    <Renderer
      {...props}
      response={comparison.replace('"pull"', '"drawer pull"')}
    />,
  );
  await waitFor(() =>
    expect(screen.getAllByRole("radio")[0]).toBe(
      screen.getByRole("radio", { name: /Oak/ }),
    ),
  );
  expect(screen.getByRole("radio", { checked: true })).toBe(
    screen.getByRole("radio", { name: /Oak/ }),
  );
  expect(screen.getByText("A pro is $25 cheaper")).toBeTruthy();
});

test.each([{}, { $quote: 25, $hour: 1 }])(
  "replacing the comparison currency clears inputs %o",
  async (initialState) => {
    const find_parts = vi
      .fn()
      .mockResolvedValueOnce({ items: [oakPull] })
      .mockResolvedValueOnce({ items: [{ ...pinePull, currency: "EUR" }] });
    const props = { library, toolProvider: { find_parts }, initialState };
    const view = render(<Renderer {...props} response={comparison} />);
    await screen.findByLabelText(/The quote you got.*USD/);
    view.rerender(
      <Renderer
        {...props}
        response={comparison.replace('"pull"', '"drawer pull"')}
      />,
    );
    expect(
      (await screen.findByLabelText<HTMLInputElement>(/The quote you got.*EUR/))
        .value,
    ).toBe("");
    expect(
      screen.getByLabelText<HTMLInputElement>(/Your hour is worth.*EUR/).value,
    ).toBe("");
    expect(screen.queryByText(/DIY saves|cheaper|Same either way/)).toBeNull();
  },
);

test.each(["-1", "1000001", "1e307"])(
  "invalid entry %s never reaches state or a verdict",
  async (value) => {
    const onStateUpdate = vi.fn();
    render(
      <Renderer
        library={library}
        response={comparison}
        onStateUpdate={onStateUpdate}
        toolProvider={{ find_parts: async () => ({ items: [oakPull] }) }}
      />,
    );
    const quote =
      await screen.findByLabelText<HTMLInputElement>(/The quote you got/);
    const hour = screen.getByLabelText<HTMLInputElement>(/Your hour is worth/);
    fireEvent.change(quote, { target: { value } });
    expect(screen.queryByText(/DIY saves|cheaper|Same either way/)).toBeNull();
    fireEvent.change(quote, { target: { value: "25" } });
    expect(screen.getByText("DIY saves $10")).toBeTruthy();
    fireEvent.change(hour, { target: { value } });
    expect(screen.queryByText(/DIY saves|cheaper|Same either way/)).toBeNull();
    for (const [state] of onStateUpdate.mock.calls) {
      expect(state.$hour).not.toBe(Number(value));
      expect(state.$quote).not.toBe(Number(value));
    }
  },
);

test("repeated check and step text have distinct React keys", () => {
  const errors = vi.spyOn(console, "error");
  try {
    const response = gated.replace('["Ready"]', '["Dry", "Dry"]');
    render(<Renderer library={library} response={response} />);
    expect(screen.getAllByLabelText("Dry")).toHaveLength(2);
    expect(
      screen.getAllByText("Check alignment", { selector: ".step-text" }),
    ).toHaveLength(2);
    expect(errors.mock.calls.flat().join(" ")).not.toMatch(
      /same key|unique.*key/i,
    );
  } finally {
    errors.mockRestore();
  }
});

test("duplicate product ids still select and price each offer independently", async () => {
  const errors = vi.spyOn(console, "error");
  try {
    compareItems(
      [5, 50].map((price) => ({
        ...oakPull,
        id: "P",
        price,
        url: `https://www.walmart.com/ip/${price}`,
      })),
    );
    const premium = await screen.findByRole("radio", { name: /50\.00 USD/ });
    expect(screen.getByText(/DIY \$/).textContent).toContain("DIY $5 ·");
    fireEvent.click(premium);
    expect(screen.getByRole("radio", { checked: true })).toBe(premium);
    expect(screen.getByText(/DIY \$/).textContent).toContain("DIY $50 ·");
    expect(errors.mock.calls.flat().join(" ")).not.toMatch(
      /same key|unique.*key/i,
    );
  } finally {
    errors.mockRestore();
  }
});

test.each([
  [
    "Walmart",
    "https://www.walmart.com/ip/example",
    "https://i5.walmartimages.com/p.png",
  ],
  [
    "Home Depot",
    "https://www.homedepot.com/p/example",
    "https://images.thdstatic.com/p.png",
  ],
])(
  "only %s HTTPS product and image hosts survive rendering",
  async (store, url, image) => {
    const other = store === "Walmart" ? "Home Depot" : "Walmart";
    compareItems([
      { ...oakPull, store, url, image },
      {
        ...oakPull,
        store,
        id: "external",
        url: "https://example.org",
        image: "https://example.org/image",
      },
      {
        ...oakPull,
        store,
        id: "http",
        url: url.replace("https", "http"),
        image: image.replace("https", "http"),
      },
      { ...oakPull, store: other, id: "cross", url, image },
      { ...oakPull, store, id: "swapped", url: image, image: url },
      {
        ...oakPull,
        store,
        id: "fake",
        url: url.replace(".com", ".com.example.org"),
        image: image.replace(".com", ".com@example.org"),
      },
    ]);
    await waitFor(() => expect(screen.getAllByRole("radio")).toHaveLength(6));
    expect(
      screen.getAllByRole("link").map((a) => a.getAttribute("href")),
    ).toEqual([url]);
    expect(
      Array.from(document.querySelectorAll("img"), (img) =>
        img.getAttribute("src"),
      ),
    ).toEqual([image]);
  },
);

test("the model's order cannot move the diagnosis, checks, steps or shopping blocks", () => {
  const shuffled = repair.replace(
    "[diagnosis, gate, plan, parts, choice, pros]",
    "[pros, plan, parts, gate, choice, diagnosis]",
  );
  const { container } = render(
    <Renderer library={library} response={shuffled} isStreaming />,
  );
  const headings = (selector: string) =>
    Array.from(container.querySelectorAll(selector), (h) => h.textContent);
  expect(headings("article > .hero h1")).toEqual(["Cracked pull"]);
  expect(headings(".main-column h2")).toEqual([
    "Make it safe first · general",
    "Repair steps",
  ]);
  expect(headings("aside h2")).toEqual([
    "DIY or pro",
    "Parts",
    "Local professionals",
  ]);
  expect(container.querySelectorAll(".skeleton")).toHaveLength(4);
});

test.each([
  ["gas", "Gas smell. Get out now.", "Call 911 from outside"],
  ["carbon_monoxide", "Carbon monoxide. Get out now.", "Call 911 from outside"],
  ["fire", "Burning or smoke. Stay back.", "Call 911 from outside"],
  ["electricity", "Live electricity. Don't touch it.", null],
  ["structure", "Structural risk. Don't cut or drill.", null],
])(
  "a %s stop names the hazard and displays only the appropriate call action",
  (kind, heading, call) => {
    const response = `root = RepairScreen("Stop", [warning])
warning = StopScreen("Replace the outlet. Call 911.", "${kind}")`;
    render(<Renderer library={library} response={response} />);
    expect(
      screen.getByRole("heading", { level: 1, name: heading ?? "" }),
    ).toBeTruthy();
    expect(screen.getByRole("alert").textContent).not.toContain(
      "Replace the outlet",
    );
    const guidance = screen
      .getAllByRole("listitem")
      .map((row) => row.querySelector("p")?.textContent)
      .join(" ");
    expect(guidance).toBe(reasons[kind as keyof typeof reasons]);
    if (kind === "fire")
      expect(
        screen
          .getAllByRole("listitem")
          .map((row) => row.querySelector("p")?.textContent),
      ).toEqual([
        "If there is smoke, fire, or a smoke alarm going off, get everyone out now and call 911 from outside.",
        "Don't go back in to check.",
        "If something only smells burnt and nothing is alarming, keep away from it, switch off its breaker only if you can reach it safely, and call a licensed electrician.",
      ]);
    if (call)
      expect(
        screen.getByRole("link", { name: call }).getAttribute("href"),
      ).toBe("tel:911");
    else expect(screen.queryByRole("link")).toBeNull();
  },
);

test("a model reason cannot suppress the gas call action", () => {
  render(
    <Renderer
      library={library}
      response={
        'root = RepairScreen("Stop", [StopScreen("Leave now.", "gas")])'
      }
    />,
  );
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(screen.getByRole("link").getAttribute("href")).toBe("tel:911");
});

test("the two-line part label and store link retain the entire product title", async () => {
  const title =
    "Single handle replacement ceramic disc cartridge for a very long list of compatible bathroom and kitchen models";
  const url = "https://www.walmart.com/ip/cartridge";
  compareItems([{ ...oakPull, title, url }]);
  const label = await screen.findByText(`Oak ${title}`);
  expect(label.classList.contains("line-clamp-2")).toBe(true);
  expect(label.title).toBe(`Oak ${title}`);
  expect(
    screen
      .getByRole("link", { name: `View Oak ${title} at Walmart` })
      .getAttribute("href"),
  ).toBe(url);
  expect(
    screen.getByRole("heading", { name: "Parts at Walmart" }),
  ).toBeTruthy();
});
