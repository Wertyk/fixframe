import {
  defineComponent,
  reactive,
  type StateField,
  useIsStreaming,
  useStateField,
  useTriggerAction,
} from "@openuidev/react-lang";
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useState,
} from "react";
import { z } from "zod";
import {
  compareCosts,
  formatCents,
  maxAmount,
  toCents,
  validAmount,
} from "../../domain/repair";
import { ScreenContext, Skeleton } from "../Build";
import { useLookup } from "./lookup";
import { part, pro } from "./schemas";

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

function money(cents: number, currency: string) {
  const value = formatCents(cents);
  return currency === "USD"
    ? `$${value.replace(/\.00$/, "")}`
    : `${value}\u00a0${currency}`;
}

export const PartsList = defineComponent({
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
    const { isLoading, failure, current } = useLookup(statementId);
    const { items, selected, field } = usePartSelection(
      streaming || !current ? [] : results,
      part,
    );
    const group = useId();
    const showImages = useContext(ScreenContext)?.showPartImages ?? true;
    useEffect(() => {
      if (
        !streaming &&
        field.isReactive &&
        selected &&
        selected.id !== field.value
      )
        field.setValue(selected.id);
    }, [streaming, field, selected]);
    const store = items.every((item) => item.store === items[0]?.store)
      ? items[0]?.store
      : null;
    return (
      <section className="repair-card parts">
        <h2>{store ? `Parts at ${store}` : "Parts"}</h2>
        {streaming || (isLoading && !items.length) ? (
          <Skeleton label="Searching for parts" />
        ) : !items.length ? (
          <p>{failure ?? "No matching parts found."}</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th scope="col">Part</th>
                <th scope="col">Price</th>
              </tr>
            </thead>
            <tbody>
              {items.map((item) => {
                const name = [item.brand, item.title].filter(Boolean).join(" ");
                const cents = toCents(item.price);
                const price =
                  cents === null
                    ? "Price unavailable"
                    : money(cents, item.currency);
                const shop = storefronts[item.store];
                return (
                  <tr key={item.id}>
                    <td>
                      <label className="part-row">
                        <input
                          type="radio"
                          name={group}
                          checked={item === selected}
                          aria-label={`${name} · ${cents === null ? price : `${formatCents(cents)} ${item.currency}`} · ${item.store}`}
                          onChange={() => field.setValue(item.id)}
                        />
                        {showImages &&
                          shop?.image &&
                          item.image?.startsWith(shop.image) && (
                            <img
                              src={item.image}
                              alt=""
                              loading="lazy"
                              onError={(event) => {
                                event.currentTarget.hidden = true;
                              }}
                            />
                          )}
                        <span>
                          <span
                            className="part-title line-clamp-2"
                            title={name}
                          >
                            {name}
                          </span>
                          {!store && (
                            <span className="text-muted">{item.store}</span>
                          )}
                        </span>
                      </label>
                    </td>
                    <td className="mono">
                      {shop?.product && item.url?.startsWith(shop.product) ? (
                        <a
                          href={item.url}
                          title={name}
                          aria-label={`View ${name} at ${item.store}`}
                        >
                          {price}
                          <svg viewBox="0 0 24 24" aria-hidden="true">
                            <path d="M6 18 18 6M7 6h11v11" />
                          </svg>
                        </a>
                      ) : (
                        price
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </section>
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
    <label className="amount">
      {label}
      <input
        type="number"
        min="0"
        max={maxAmount}
        step="any"
        aria-invalid={invalid}
        className="mono"
        inputMode="decimal"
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
  const price = (value: number | null) =>
    value === null ? "—" : money(value, currency);
  const difference =
    diyCents !== null && quoteCents !== null
      ? Math.abs(quoteCents - diyCents)
      : null;
  let message = "Enter your quote";
  if (partCents === null) message = "Part price unavailable.";
  else if (diyCents === null || (quote.value != null && quoteCents === null))
    message = "Check your amounts";
  else if (verdict === "diy") message = `DIY saves ${price(difference)}`;
  else if (verdict === "pro") message = `A pro is ${price(difference)} cheaper`;
  else if (verdict === "equal") message = "Same either way";
  return (
    <>
      <p>Your quote, your hour, the part you picked. Code does the math.</p>
      <div aria-live="polite">
        <div className="verdict" data-verdict={verdict}>
          {message}
        </div>
        {diyCents !== null && (
          <div className="mono totals">
            DIY {price(diyCents)} · pro {price(quoteCents)}
          </div>
        )}
      </div>
      <Amount
        label={`The quote you got (${currency})`}
        input={quote}
        cents={quoteCents}
      />
      <Amount
        label={`Your hour is worth (${currency})`}
        input={hour}
        cents={hourCents}
      />
    </>
  );
}

export const DiyOrPro = defineComponent({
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
    const { isLoading, failure, current } = useLookup(statementId);
    const { selected } = usePartSelection(
      streaming || !current ? [] : parts,
      part,
    );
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
      <section className="repair-card comparison">
        <h2>DIY or pro</h2>
        {(streaming || (isLoading && !selected) || changed) && (
          <Skeleton label="Loading part prices" rows={2} />
        )}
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
    <li>
      <strong>{title}</strong>
      <p>
        {rating === null ? (
          "No rating available"
        ) : (
          <>
            <svg className="star" viewBox="0 0 24 24" aria-hidden="true">
              <path d="m12 2 3 6.5 7 1-5 5 1 7-6-3.5-6 3.5 1-7-5-5 7-1z" />
            </svg>{" "}
            {rating}
          </>
        )}
        {reviews !== null &&
          ` · ${reviews}\u00a0${reviews === 1 ? "review" : "reviews"}`}
      </p>
      {address && <p className="address">{address}</p>}
      <div className="flex flex-wrap gap-2">
        {number && /^\+?\d+$/.test(number) && (
          <a
            className="option-button"
            title={phone ?? undefined}
            href={`tel:${number}`}
          >
            Call
          </a>
        )}
        {url?.startsWith("https://") && (
          <a className="option-button" href={url}>
            Website
          </a>
        )}
      </div>
    </li>
  );
}

export const ProList = defineComponent({
  name: "ProList",
  description: "Show find_pros result.items.",
  props: z.object({ items: z.array(pro) }),
  component: function ProList({ statementId, props: { items } }) {
    const streaming = useIsStreaming();
    const { queryId, trade, isLoading, failure, lookupArea } =
      useLookup(statementId);
    const area = useContext(Area);
    const retained = useContext(ScreenContext)?.retained;
    const trigger = useTriggerAction();
    useLayoutEffect(() => {
      // The area is supplied by the host, outside OpenUI's query key.
      // Compare with the last dispatch, even if the area changed while hidden.
      if (
        area &&
        queryId &&
        !streaming &&
        !retained &&
        !isLoading &&
        lookupArea !== undefined &&
        lookupArea !== area
      )
        trigger("", undefined, {
          steps: [{ type: "run", statementId: queryId, refType: "query" }],
        });
    }, [area, queryId, streaming, retained, isLoading, lookupArea, trigger]);
    return (
      <section className="repair-card pros">
        <h2>
          {trade === "plumber"
            ? "Plumbers near you"
            : trade === "electrician"
              ? "Electricians near you"
              : "Local professionals"}
        </h2>
        {(streaming || (area && isLoading)) && (
          <Skeleton label="Looking for local pros" />
        )}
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
