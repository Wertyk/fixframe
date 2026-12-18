import { createParser, Renderer } from "@openuidev/react-lang";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { library, promptOptions } from "./library";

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
  expect(screen.getByText("Local professionals")).toBeTruthy();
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
  const steps = screen.getByText("Hold the broken pull").closest("ol");
  expect(steps?.getAttribute("aria-disabled")).toBe("true");
  expect(
    screen.getAllByRole("listitem").map((item) => item.textContent),
  ).toEqual(video_moments.mock.calls[0]?.[0].steps);
  expect(screen.queryByRole("button")).toBeNull();
  const first = screen.getByLabelText("The door is supported");
  fireEvent.click(first);
  expect(steps?.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(screen.getByLabelText("Fingers are clear of the hinges"));
  const play = await screen.findByRole("button");
  expect(play.closest("li")?.textContent).toContain("Seat a screwdriver");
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
  expect(screen.queryByRole("button")).toBeNull();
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
  expect(screen.getByText(/DIY cost/).textContent).toContain("15.00 USD");
  expect(screen.queryByText(/costs less|cost the same/)).toBeNull();
  const quote = screen.getByLabelText("Pro quote (USD)");
  fireEvent.change(quote, { target: { value: "25" } });
  expect(screen.getByText("Doing it yourself costs less.")).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Value of one hour (USD)"), {
    target: { value: "20" },
  });
  expect(screen.getByText("Hiring a pro costs less.")).toBeTruthy();
  fireEvent.click(screen.getByText("Pine Pull"));
  expect(onStateUpdate).toHaveBeenLastCalledWith(
    expect.objectContaining({ $part: "pine" }),
  );
  expect(screen.getByRole("radio", { checked: true })).toBe(
    screen.getByRole("radio", { name: /Pine Pull/ }),
  );
  expect(screen.getByText(/DIY cost/).textContent).toContain("24.00 USD");
  expect(screen.getByText("Doing it yourself costs less.")).toBeTruthy();
  fireEvent.change(quote, { target: { value: "" } });
  expect(screen.queryByText(/costs less|cost the same/)).toBeNull();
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
  expect(screen.getByText(/DIY cost/).textContent).toContain("4.00 USD");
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
  expect(screen.getByText(/DIY cost/).textContent).toContain("18.00 USD");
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
  expect(screen.getByRole("alert").textContent).toContain("Sparks");
  expect(screen.getAllByRole("heading")).toHaveLength(1);
});

test("the stop warning takes precedence even if the model adds repair content", () => {
  const mixed = stop.replace(
    "[warning]",
    '[Diagnosis("Issue", "Evidence"), warning]',
  );
  render(<Renderer library={library} response={mixed} />);
  expect(screen.getByRole("alert").textContent).toContain("Sparks");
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
    screen.getByText(/Videos unlock after the safety checks/),
  ).toBeTruthy();
  const ticks = screen.getAllByRole<HTMLInputElement>("checkbox");
  fireEvent.click(screen.getByLabelText("Ready"));
  expect(ticks.map((box) => box.checked)).toEqual([true, false, false, false]);
  expect(screen.getByRole("list").getAttribute("aria-disabled")).toBe("true");
  for (const box of ticks.slice(1)) fireEvent.click(box);
  fireEvent.click(await screen.findByText(/Play/));
  fireEvent.click(screen.getByLabelText("Dry"));
  expect(screen.queryByTitle("Grip")).toBeNull();
  expect(screen.queryByText(/Play/)).toBeNull();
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
    expect(screen.getByRole("alert").textContent).toContain("Gas leak");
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
    fireEvent.click(await screen.findByText(/Play/));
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
    expect(screen.queryByText(/DIY cost|costs less|cost the same/)).toBeNull();
  },
);

test("empty results explain why no comparison is available", async () => {
  compareItems([], { $quote: 25 });
  expect(await screen.findByText(/no parts/i)).toBeTruthy();
  expect(screen.queryByText(/DIY cost|costs less|cost the same/)).toBeNull();
});

test("only parts in the comparison currency are offered and inputs show it", async () => {
  compareItems([
    { ...oakPull, price: 100 },
    { ...pinePull, price: 95, currency: "EUR" },
  ]);
  await screen.findByText("Oak Pull");
  expect(screen.getAllByRole("radio")).toHaveLength(1);
  expect(screen.getByLabelText(/Value of one hour.*USD/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText(/Pro quote.*USD/), {
    target: { value: "98" },
  });
  expect(screen.getByText("Hiring a pro costs less.")).toBeTruthy();
});

test("the list and verdict round half up from decimal amounts", async () => {
  compareItems([{ ...oakPull, price: 2.675 }]);
  await screen.findByText("Oak Pull");
  expect(screen.getAllByText("2.68 USD")).toHaveLength(2);
  expect(screen.getByText(/DIY cost/).textContent).toContain("2.68 USD");
  fireEvent.change(screen.getByLabelText(/Pro quote/), {
    target: { value: "2.67" },
  });
  expect(screen.getByText("Hiring a pro costs less.")).toBeTruthy();
  fireEvent.change(screen.getByLabelText(/Pro quote/), {
    target: { value: "2.675" },
  });
  expect(screen.getByText("Both cost the same.")).toBeTruthy();
});

test.each([
  { $hour: -100, $quote: 1 },
  { $quote: 1e307, $hour: 2e306 },
  { $quote: -1 },
])("invalid bound amounts %o cannot produce a verdict", async (state) => {
  compareItems([oakPull], state);
  await screen.findByText("Oak Pull");
  expect(screen.queryByText(/costs less|cost the same/)).toBeNull();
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
  expect(screen.getByText("Hiring a pro costs less.")).toBeTruthy();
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
  expect(screen.getByText("Hiring a pro costs less.")).toBeTruthy();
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
    await screen.findByLabelText(/Pro quote.*USD/);
    view.rerender(
      <Renderer
        {...props}
        response={comparison.replace('"pull"', '"drawer pull"')}
      />,
    );
    expect(
      (await screen.findByLabelText<HTMLInputElement>(/Pro quote.*EUR/)).value,
    ).toBe("");
    expect(
      screen.getByLabelText<HTMLInputElement>(/Value of one hour.*EUR/).value,
    ).toBe("");
    expect(screen.queryByText(/costs less|cost the same/)).toBeNull();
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
    const quote = await screen.findByLabelText<HTMLInputElement>(/Pro quote/);
    const hour = screen.getByLabelText<HTMLInputElement>(/Value of one hour/);
    fireEvent.change(quote, { target: { value } });
    expect(screen.queryByText(/costs less|cost the same/)).toBeNull();
    fireEvent.change(quote, { target: { value: "25" } });
    expect(screen.getByText("Doing it yourself costs less.")).toBeTruthy();
    fireEvent.change(hour, { target: { value } });
    expect(screen.queryByText(/costs less|cost the same/)).toBeNull();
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
    expect(screen.getAllByText("Check alignment")).toHaveLength(2);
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
    expect(screen.getByText(/DIY cost/).textContent).toContain("5.00 USD");
    fireEvent.click(premium);
    expect(screen.getByRole("radio", { checked: true })).toBe(premium);
    expect(screen.getByText(/DIY cost/).textContent).toContain("50.00 USD");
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
