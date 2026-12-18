import { allowedPart } from "../domain/electrical";
import { allowedAction } from "../domain/safety";
import { type Receipt, receiptTotal } from "../domain/session";
import { Skeleton, seconds } from "./Build";

const dollars = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 0,
  maximumFractionDigits: 6,
});

function cost(microDollars: number) {
  return dollars.format(microDollars / 1_000_000);
}

function source({ endpoint, provider }: Receipt) {
  if (endpoint.includes("youtube/search")) return "YouTube search";
  if (endpoint.includes("youtube-subtitles")) return "Subtitles";
  if (endpoint.startsWith("/homedepot/")) return "Home Depot";
  if (endpoint.startsWith("/walmart/")) return "Walmart";
  if (endpoint === "/google/maps") return "Google Maps";
  if (endpoint === "/serp/google-local-finder") return "Google Local Finder";
  return allowedAction(provider) ? provider : "Provider";
}

const removedInstruction = "[removed: unsafe instruction]";

// Inspect literals independently so a warning in one string cannot authorize
// another. Comments and orphaned statements need the same check as live props.
function displaySource(source: string) {
  return source.replace(
    /(\bquery\s*:\s*)?"(?:\\.|[^"\\])*"|(?:#|\/\/)[^\n]*/g,
    (raw: string, query?: string) => {
      if (!query && !raw.startsWith('"'))
        return allowedAction(raw) ? raw : removedInstruction;
      const prefix = query ?? "";
      try {
        const text: string = JSON.parse(raw.slice(prefix.length));
        if (allowedAction(text) && (!query || allowedPart(text))) return raw;
      } catch {
        // A dropped malformed string cannot be checked reliably.
      }
      return prefix + JSON.stringify(removedInstruction);
    },
  );
}

function changedLines(before: string, after: string) {
  const lines = (program: string) =>
    program.split("\n").filter((line) => line.trim());
  const removed = lines(before);
  const added: string[] = [];
  for (const line of lines(after)) {
    const index = removed.indexOf(line);
    if (index === -1) added.push(line);
    else removed.splice(index, 1);
  }
  return [
    ...removed.map(
      (line) => `- ${allowedAction(line) ? line : removedInstruction}`,
    ),
    ...added.map((line) => `+ ${line}`),
  ].join("\n");
}

export function Details({
  program: raw,
  beforeFix,
  fixFailed,
}: {
  program?: string;
  beforeFix?: string;
  fixFailed?: boolean;
}) {
  const program = raw && displaySource(raw);
  return (
    <div className="screen-details">
      <details>
        <summary>Built by OpenUI</summary>
        {fixFailed && (
          <p>The latest repair round failed. No changes were applied.</p>
        )}
        {program && beforeFix !== undefined && (
          <>
            <p>One repair round changed these lines on the displayed screen.</p>
            <pre>
              <code>{changedLines(displaySource(beforeFix), program)}</code>
            </pre>
            <p>Final program</p>
          </>
        )}
        {program && (
          <pre>
            <code>{program}</code>
          </pre>
        )}
      </details>
    </div>
  );
}

export function Receipts({
  receipts,
  loading,
}: {
  receipts: Receipt[];
  loading: boolean;
}) {
  const confirmed = receiptTotal(receipts.filter((item) => !item.estimated));
  const estimated = receipts.filter((item) => item.estimated);
  return (
    <section className="receipts">
      <div className="section-title">
        <h2>
          {receipts.some((r) => r.earlier)
            ? "Data from Monid across screens"
            : "Data from Monid for this screen"}
        </h2>
        <span className="mono text-safe">
          {estimated.length
            ? `${cost(confirmed)} confirmed · ${cost(receiptTotal(estimated))} estimated`
            : `${cost(confirmed)} total`}
        </span>
      </div>
      {!receipts.length &&
        (loading ? (
          <Skeleton label="Waiting for receipts" rows={1} />
        ) : (
          <p>No receipts for this screen.</p>
        ))}
      <ol className="mono">
        {Array.from(receipts.entries(), ([index, receipt]) => (
          <li
            key={index}
            title={
              allowedAction(receipt.endpoint) ? receipt.endpoint : undefined
            }
          >
            <strong>
              {source(receipt)}
              {!receipt.ok && " unavailable"}
            </strong>{" "}
            {receipt.provider} ·{" "}
            {receipt.cached
              ? "cached"
              : receipt.micro_dollars || !receipt.ok
                ? cost(receipt.micro_dollars)
                : "free"}
            {receipt.estimated && " estimated"}
            {" · "}
            {receipt.ms < 1000 ? `${receipt.ms}\u00a0ms` : seconds(receipt.ms)}
            {receipt.shared && " · Shared"}
            {receipt.earlier && " · earlier screen"}
          </li>
        ))}
      </ol>
    </section>
  );
}
