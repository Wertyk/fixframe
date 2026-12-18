import { type Receipt, receiptTotal } from "../domain/session";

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
  if (endpoint.startsWith("/homedepot/")) return "Home Depot";
  if (endpoint.startsWith("/walmart/")) return "Walmart";
  if (endpoint === "/google/maps") return "Google Maps";
  if (endpoint === "/serp/google-local-finder") return "Google Local Finder";
  return provider;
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
    ...removed.map((line) => `- ${line}`),
    ...added.map((line) => `+ ${line}`),
  ].join("\n");
}

export function Details({
  program,
  beforeFix,
  fixFailed,
  receipts,
}: {
  program?: string;
  beforeFix?: string;
  fixFailed?: boolean;
  receipts: Receipt[];
}) {
  const confirmed = receiptTotal(receipts.filter((item) => !item.estimated));
  const estimated = receipts.filter((item) => item.estimated);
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
              <code>{changedLines(beforeFix, program)}</code>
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
      {program && (
        <details>
          <summary>
            Data from Monid{" "}
            <span>
              {estimated.length
                ? `${cost(confirmed)} confirmed · ${cost(receiptTotal(estimated))} estimated`
                : `${cost(confirmed)} total`}
            </span>
          </summary>
          {receipts.length === 0 && <p>No receipts for this screen.</p>}
          <ol>
            {Array.from(receipts.entries(), ([index, receipt]) => (
              <li key={index}>
                <strong>
                  {source(receipt)}
                  {receipt.ok ? "" : " unavailable"} ·{" "}
                  {cost(receipt.micro_dollars)}
                  {receipt.estimated && " estimated"}
                </strong>
                <span>
                  {receipt.ms} ms · {receipt.cached ? "Cached" : "Not cached"}
                  {receipt.shared && " · Shared"}
                </span>
                <code>
                  {receipt.provider} {receipt.endpoint}
                </code>
              </li>
            ))}
          </ol>
        </details>
      )}
    </div>
  );
}
