import {
  createLibrary,
  defineComponent,
  reactive,
  type StateField,
  useDataSources,
  useIsStreaming,
  useRendererQuery,
  useStateField,
  useTriggerAction,
} from "@openuidev/react-lang";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { z } from "zod";
import {
  checksComplete,
  compareCosts,
  formatCents,
  maxAmount,
  toCents,
  validAmount,
} from "../../domain/repair";
import { moment, part, pro } from "./schemas";

export { promptOptions } from "./prompt-options";

const card = "repair-card min-w-0 space-y-3";
const button =
  "option-button min-h-11 rounded-lg border px-3 py-2 text-sm font-semibold disabled:opacity-60";
const heading = "text-lg font-semibold";

export const CauseAvailability = createContext<{
  available: (option: string) => boolean;
  reason: string;
} | null>(null);

const Diagnosis = defineComponent({
  name: "Diagnosis",
  description:
    "Explain the likely issue and evidence. Options let the user correct it.",
  props: z.object({
    issue: z.string(),
    evidence: z.string(),
    options: z.array(z.string()).optional(),
  }),
  component: function Diagnosis({ props: { issue, evidence, options } }) {
    const availability = useContext(CauseAvailability);
    const hint = useId();
    const trigger = useTriggerAction();
    const streaming = useIsStreaming();
    return (
      <section className={card}>
        <h2 className={heading}>{issue}</h2>
        <p>{evidence}</p>
        {options?.length ? (
          <div className="flex flex-wrap gap-2">
            {Array.from(options.entries(), ([index, option]) => {
              const missing = availability && !availability.available(option);
              return (
                <button
                  key={index}
                  type="button"
                  className={button}
                  disabled={streaming || !!missing}
                  aria-describedby={missing ? hint : undefined}
                  onClick={() => trigger(option)}
                >
                  {option}
                </button>
              );
            })}
            {availability &&
              options.some((option) => !availability.available(option)) && (
                <p id={hint} className="w-full text-sm">
                  {availability.reason}
                </p>
              )}
          </div>
        ) : null}
      </section>
    );
  },
});

// Require actual ticks as well as the binding. A generated $safe = true or
// a missing gate must never grant access to the player.
const Checklist = createContext<{
  checked: ReadonlySet<number>;
  update: (next: Set<number>) => boolean;
  complete: boolean;
} | null>(null);

type Child = { typeName: string; props: Record<string, unknown> };

function SafetyProvider({
  nodes,
  renderNode,
}: {
  nodes: Child[];
  renderNode: (value: unknown) => ReactNode;
}) {
  const [ticks, setTicks] = useState(new Map<number, Set<number>>());
  function complete(values: typeof ticks) {
    return (
      nodes.some((node) => node.typeName === "SafetyGate") &&
      nodes.every(
        ({ typeName, props }, position) =>
          typeName !== "SafetyGate" ||
          (Array.isArray(props.checks) &&
            checksComplete(values.get(position) ?? new Set(), props.checks)),
      )
    );
  }
  const allDone = complete(ticks);
  return Array.from(nodes.entries(), ([position, node]) => {
    function update(next: Set<number>) {
      const updated = new Map(ticks).set(position, next);
      setTicks(updated);
      return complete(updated);
    }
    return (
      <Checklist.Provider
        key={position}
        value={{
          checked: ticks.get(position) ?? new Set(),
          update,
          complete: allDone,
        }}
      >
        {renderNode(node)}
      </Checklist.Provider>
    );
  });
}

const SafetyGate = defineComponent({
  name: "SafetyGate",
  description: "Checks to confirm before any repair steps. Bind safe to $safe.",
  props: z.object({
    hazard: z.enum(["water", "electricity", "general"]),
    checks: z.array(z.string()),
    safe: reactive(z.boolean()),
  }),
  component: function SafetyGate({ props: { hazard, checks, safe } }) {
    const field = useStateField("safe", safe);
    const checklist = useContext(Checklist);
    const streaming = useIsStreaming();
    if (!checklist) return null;
    const { checked, update } = checklist;
    function toggle(index: number) {
      const next = new Set(checked);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      field.setValue(update(next));
    }
    return (
      <fieldset className={card} disabled={streaming}>
        <legend className={heading}>Safety check · {hazard}</legend>
        {Array.from(checks.entries(), ([index, check]) => (
          <label
            key={index}
            className="flex min-h-11 cursor-pointer items-center gap-3"
          >
            <input
              type="checkbox"
              checked={checked.has(index)}
              onChange={() => toggle(index)}
            />
            {check}
          </label>
        ))}
      </fieldset>
    );
  },
});

function Video({ clip }: { clip: z.infer<typeof moment> }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-2 space-y-2">
      <button
        className={button}
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? "Close video" : `Play · ${clip.title}`}
      </button>
      {open && (
        <>
          <iframe
            className="aspect-video w-full rounded-lg"
            title={clip.title}
            allowFullScreen
            src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(clip.video)}?start=${clip.second}&end=${clip.end}`}
          />
          <blockquote className="border-l-2 pl-3 italic">
            {clip.quote}
          </blockquote>
        </>
      )}
    </div>
  );
}

// Every validated data block reads exactly one Query. Resolve it by
// statement so one failure cannot change the status of unrelated blocks.
function useLookup(statementId?: string) {
  const sources = useDataSources();
  const { isLoading } = useRendererQuery();
  const id = statementId && sources?.components[statementId]?.queries[0];
  const query = id ? sources?.queries[id] : undefined;
  const data = query?.data;
  const settled = data && typeof data === "object" && "failure" in data;
  return {
    queryId: id,
    isLoading: query ? query.loading || !settled : isLoading,
    failure: settled && typeof data.failure === "string" ? data.failure : null,
  };
}

const RepairSteps = defineComponent({
  name: "RepairSteps",
  description:
    "Use steps, video_moments result.items and the same $safe as SafetyGate.",
  props: z.object({
    steps: z.array(z.string()),
    moments: z.array(moment),
    safe: reactive(z.boolean()),
  }),
  component: function RepairSteps({
    statementId,
    props: { steps, moments, safe },
  }) {
    const field = useStateField("safe", safe);
    const { isLoading, failure } = useLookup(statementId);
    const checklist = useContext(Checklist);
    const streaming = useIsStreaming();
    const unlocked =
      field.isReactive &&
      field.value === true &&
      checklist?.complete &&
      !streaming;
    return (
      <section className={card}>
        <h2 className={heading}>Repair steps</h2>
        {!streaming && failure && <p>{failure}</p>}
        {!unlocked && !streaming && (isLoading || moments?.length > 0) && (
          <p>Videos unlock after the safety checks.</p>
        )}
        <ol
          key={JSON.stringify(steps)}
          aria-disabled={!unlocked}
          className="list-decimal space-y-3 pl-5 aria-disabled:text-muted"
        >
          {!streaming &&
            Array.from(steps.entries(), ([index, step]) => {
              const clip =
                Array.isArray(moments) &&
                moments.find((item) => item.step === index + 1);
              return (
                <li key={index} className="pl-1 marker:font-semibold">
                  {step}
                  {unlocked && clip && clip.end > clip.second && (
                    <Video key={clip.video + clip.second} clip={clip} />
                  )}
                </li>
              );
            })}
        </ol>
      </section>
    );
  },
});

const storefronts = {
  Walmart: {
    product: "https://www.walmart.com/",
    image: "https://i5.walmartimages.com/",
  },
  "Home Depot": {
    product: "https://www.homedepot.com/",
    image: "https://images.thdstatic.com/",
  },
};

// Preserve provider IDs for distinct products, even across a reorder.
// For collisions use the offer details, disambiguating identical copies too.
function offerIds(items: z.infer<typeof part>[]) {
  const ids = new Set(items.map((item) => item.id));
  if (ids.size === items.length) return items;
  return items.map((item, index) => {
    if (!items.some((other, i) => i !== index && other.id === item.id))
      return item;
    let id = JSON.stringify([item.id, item.store, item.url, item.price]);
    while (ids.has(id)) id += "#";
    ids.add(id);
    return { ...item, id };
  });
}

function usePartSelection(
  results: z.infer<typeof part>[],
  id: StateField<string>,
) {
  const field = useStateField("part", id);
  const currency = results?.[0]?.currency;
  const items =
    Array.isArray(results) && typeof currency === "string" && currency.trim()
      ? offerIds(results.filter((item) => item?.currency === currency))
      : [];
  const selected = items.find((item) => item.id === field.value) ?? items[0];
  return { items, selected, field };
}

function PartPrice({ item }: { item: z.infer<typeof part> }) {
  const cents = toCents(item.price);
  return cents === null
    ? "Price unavailable"
    : `${formatCents(cents)} ${item.currency}`;
}

function partName(item: z.infer<typeof part>) {
  return [item.brand, item.title].filter(Boolean).join(" ");
}

const PartsList = defineComponent({
  name: "PartsList",
  description:
    "Pick one alternative from find_parts result.items. Bind the selected item id to $part.",
  props: z.object({
    items: z.array(part),
    part: reactive(z.string()),
  }),
  component: function PartsList({
    statementId,
    props: { items: results, part },
  }) {
    const streaming = useIsStreaming();
    const { isLoading, failure } = useLookup(statementId);
    const { items, selected, field } = usePartSelection(
      streaming ? [] : results,
      part,
    );
    const group = useId();
    useEffect(() => {
      if (
        !streaming &&
        field.isReactive &&
        selected &&
        selected.id !== field.value
      )
        field.setValue(selected.id);
    }, [streaming, field, selected]);
    return (
      <fieldset className={card} disabled={streaming}>
        <legend className={heading}>Choose a part</legend>
        {!items.length && !streaming && !isLoading && (
          <p>{failure ?? "No matching parts found."}</p>
        )}
        {items.map((item) => (
          <div
            key={item.id}
            className="part-row flex items-center gap-2 rounded-xl border px-3"
          >
            <label className="flex min-w-0 grow cursor-pointer items-center gap-3 py-3">
              <input
                type="radio"
                name={group}
                checked={item === selected}
                onChange={() => field.setValue(item.id)}
              />
              {storefronts[item.store]?.image &&
                item.image?.startsWith(storefronts[item.store].image) && (
                  <img
                    className="size-12 object-contain"
                    src={item.image}
                    alt=""
                    loading="lazy"
                  />
                )}
              <span className="grid min-w-0 grow gap-1">
                <span>{partName(item)}</span>
                <span className="text-sm">
                  <strong className="whitespace-nowrap tabular-nums">
                    <PartPrice item={item} />
                  </strong>
                  {" · "}
                  <span className="whitespace-nowrap">{item.store}</span>
                </span>
              </span>
            </label>
            {storefronts[item.store]?.product &&
              item.url?.startsWith(storefronts[item.store].product) && (
                <a
                  className="grid min-h-11 min-w-11 place-items-center text-sm underline"
                  href={item.url}
                  aria-label={`View ${partName(item)} at ${item.store}`}
                >
                  View
                </a>
              )}
          </div>
        ))}
      </fieldset>
    );
  },
});

function useAmount(field: StateField<number | null>) {
  // Keep invalid edits out of shared state. While editing, an invalid hourly
  // amount must not be interpreted as an intentionally blank (free) hour.
  const [rejected, setRejected] = useState<number | null>(null);
  const value = rejected ?? field.value;
  function change(amount: number | null) {
    if (amount !== null && !validAmount(amount)) {
      setRejected(amount);
      field.setValue(null);
    } else {
      setRejected(null);
      field.setValue(amount);
    }
  }
  return { value, change };
}

function Amount({
  label,
  input,
  cents,
}: {
  label: string;
  input: ReturnType<typeof useAmount>;
  cents: number | null;
}) {
  const streaming = useIsStreaming();
  const invalid = input.value != null && cents === null;
  return (
    <label className="grid gap-1">
      {label}
      <input
        type="number"
        min="0"
        max={maxAmount}
        step="any"
        aria-invalid={invalid}
        className="min-h-11 min-w-0 rounded-lg border border-line p-2"
        disabled={streaming}
        value={input.value ?? ""}
        onChange={({ currentTarget }) => {
          input.change(
            currentTarget.value === "" ? null : currentTarget.valueAsNumber,
          );
        }}
        onBlur={() => {
          if (cents !== null) input.change(cents / 100);
        }}
      />
      {invalid && <span>Enter an amount from 0 to 1,000,000.</span>}
    </label>
  );
}

const verdicts = {
  diy: "Doing it yourself costs less.",
  pro: "Hiring a pro costs less.",
  equal: "Both cost the same.",
};

function Comparison({
  selected,
  quoteField,
  hourField,
}: {
  selected: z.infer<typeof part>;
  quoteField: StateField<number | null>;
  hourField: StateField<number | null>;
}) {
  const quote = useAmount(quoteField);
  const hour = useAmount(hourField);
  const { currency } = selected;
  const { partCents, quoteCents, hourCents, diyCents, verdict } = compareCosts(
    selected.price,
    quote.value,
    hour.value,
  );
  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2">
        <Amount
          label={`Pro quote (${currency})`}
          input={quote}
          cents={quoteCents}
        />
        <Amount
          label={`Value of one hour (${currency})`}
          input={hour}
          cents={hourCents}
        />
      </div>
      <div aria-live="polite">
        {partCents === null && <p>Part price unavailable.</p>}
        {diyCents !== null && (
          <p className="flex flex-wrap justify-between gap-1">
            DIY cost (part + one hour){" "}
            <strong className="whitespace-nowrap text-ink tabular-nums">
              {formatCents(diyCents)} {currency}
            </strong>
          </p>
        )}
        {verdict && <strong>{verdicts[verdict]}</strong>}
      </div>
    </>
  );
}

const DiyOrPro = defineComponent({
  name: "DiyOrPro",
  description:
    "Compare the selected part plus one hour of time with a quote. Bind $quote, $hour and the same $part id as PartsList.",
  props: z.object({
    parts: z.array(part),
    quote: reactive(z.number()),
    hour: reactive(z.number()),
    part: reactive(z.string()),
  }),
  component: function DiyOrPro({
    statementId,
    props: { parts, quote, hour, part },
  }) {
    const quoteField = useStateField<StateField<number> | null>("quote", quote);
    const hourField = useStateField<StateField<number> | null>("hour", hour);
    const streaming = useIsStreaming();
    const { isLoading, failure } = useLookup(statementId);
    const { selected } = usePartSelection(streaming ? [] : parts, part);
    const currency = selected?.currency;
    // A replacement result may change currency between two renders, with an
    // empty loading state between them. Never reinterpret an existing quote.
    const [previous, setPrevious] = useState(currency);
    const changed = previous && currency && previous !== currency;
    useEffect(() => {
      if (currency && currency !== previous) {
        setPrevious(currency);
        if (previous) {
          quoteField.setValue(null);
          hourField.setValue(null);
        }
      }
    }, [currency, previous, quoteField, hourField]);
    return (
      <section className={card}>
        <h2 className={heading}>DIY or pro</h2>
        {!selected && !streaming && !isLoading && (
          <p>
            {failure
              ? "Comparison needs a successful parts search."
              : "No parts available to compare."}
          </p>
        )}
        {selected && !changed && (
          <Comparison
            key={currency}
            selected={selected}
            quoteField={quoteField}
            hourField={hourField}
          />
        )}
      </section>
    );
  },
});

export const Area = createContext("");

function Business({ item }: { item: z.infer<typeof pro> }) {
  const { title, rating, reviews, phone, url, address } = item;
  const number = phone?.replace(/[().\s-]/g, "");
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 border-t border-line pt-3">
      <div>
        <strong>{title}</strong>
        <p className="text-sm tabular-nums">
          {rating === null ? "No rating available" : `Rating ${rating}`}
          {reviews !== null &&
            ` · ${reviews} ${reviews === 1 ? "review" : "reviews"}`}
        </p>
        {address && <p className="text-sm">{address}</p>}
      </div>
      <div className="flex flex-wrap gap-x-4 text-sm font-medium">
        {number && /^\+?\d+$/.test(number) && (
          <a
            className="inline-flex min-h-11 items-center underline"
            href={`tel:${number}`}
          >
            Call {phone}
          </a>
        )}
        {url?.startsWith("https://") && (
          <a className="inline-flex min-h-11 items-center underline" href={url}>
            Website
          </a>
        )}
      </div>
    </li>
  );
}

const ProList = defineComponent({
  name: "ProList",
  description: "Show find_pros result.items.",
  props: z.object({ items: z.array(pro) }),
  component: function ProList({ statementId, props: { items } }) {
    const streaming = useIsStreaming();
    const { queryId, isLoading, failure } = useLookup(statementId);
    const area = useContext(Area);
    const previous = useRef(area);
    const trigger = useTriggerAction();
    useLayoutEffect(() => {
      if (previous.current === area) return;
      previous.current = area;
      // The trade hasn't changed. Refresh just its query before showing the new area.
      if (area && queryId && !streaming)
        trigger("", undefined, {
          steps: [{ type: "run", statementId: queryId, refType: "query" }],
        });
    }, [area, queryId, streaming, trigger]);
    return (
      <section className={card}>
        <h2 className={heading}>Local professionals</h2>
        {!streaming && !area && (
          <p>
            Add a city or ZIP under{" "}
            <a className="underline" href="#your-area">
              Your area
            </a>{" "}
            to find local pros.
          </p>
        )}
        {!streaming && area && !isLoading && !items?.length && (
          <p>{failure ?? "No local results available."}</p>
        )}
        {!streaming && area && !isLoading && items?.length > 0 && (
          <ul className="space-y-3">
            {items.map((item) => (
              <Business key={item.id} item={item} />
            ))}
          </ul>
        )}
      </section>
    );
  },
});

const StopScreen = defineComponent({
  name: "StopScreen",
  description:
    "Stop for a serious hazard. Must be the only child of RepairScreen.",
  props: z.object({
    reason: z.string(),
    hazard: z.enum([
      "gas",
      "carbon_monoxide",
      "fire",
      "electricity",
      "structure",
    ]),
  }),
  component: ({ props: { reason, hazard } }) => (
    <section
      role="alert"
      className="space-y-2 rounded-xl border border-red-300 bg-red-50 p-5 text-red-950"
    >
      <h1 className="text-xl font-bold">
        Stop · {hazard.replaceAll("_", " ")}
      </h1>
      <p>{reason}</p>
    </section>
  ),
});

// A partial or invalid tree can contain nested arrays and screens. Look for
// warnings throughout the tree before rendering any repair content.
function findStop(value: unknown): Child | undefined {
  if (!value || typeof value !== "object") return;
  if (
    "typeName" in value &&
    value.typeName === "StopScreen" &&
    "props" in value
  )
    return value as Child;
  for (const nested of Object.values(value)) {
    const warning = findStop(nested);
    if (warning) return warning;
  }
}

function screenChildren(value: unknown): Child[] {
  if (Array.isArray(value)) return value.flatMap(screenChildren);
  if (
    !value ||
    typeof value !== "object" ||
    !("typeName" in value) ||
    !("props" in value)
  )
    return [];
  const node = value as Child;
  return node.typeName === "RepairScreen"
    ? screenChildren(node.props.children)
    : [node];
}

const repairChild = z.union([
  Diagnosis.ref,
  SafetyGate.ref,
  RepairSteps.ref,
  PartsList.ref,
  DiyOrPro.ref,
  ProList.ref,
]);
const RepairScreen = defineComponent({
  name: "RepairScreen",
  description: "Root with relevant repair components or a single StopScreen.",
  props: z.object({
    title: z.string(),
    children: z.union([
      z.array(repairChild),
      z.array(StopScreen.ref).length(1),
    ]),
  }),
  component: ({ props: { title, children }, renderNode }) => {
    const stop = findStop(children);
    if (stop) return renderNode(stop);
    const nodes = screenChildren(children);
    const gates = nodes.flatMap(({ typeName, props }, position) =>
      typeName === "SafetyGate" ? [[position, props.hazard, props.checks]] : [],
    );
    return (
      <article className="space-y-4">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <SafetyProvider
          key={JSON.stringify(gates)}
          nodes={nodes}
          renderNode={renderNode}
        />
      </article>
    );
  },
});

export const library = createLibrary({
  root: "RepairScreen",
  components: [
    RepairScreen,
    Diagnosis,
    SafetyGate,
    RepairSteps,
    PartsList,
    DiyOrPro,
    ProList,
    StopScreen,
  ],
});
