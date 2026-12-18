export function validChecks(checks: unknown): checks is string[] {
  return (
    Array.isArray(checks) &&
    checks.length > 0 &&
    checks.every((check) => typeof check === "string" && check.trim()) &&
    new Set(checks.map((check) => check.trim())).size === checks.length
  );
}

export function checksComplete(checked: ReadonlySet<number>, checks: string[]) {
  return validChecks(checks) && checks.every((_, index) => checked.has(index));
}

export const maxAmount = 1_000_000;

export function validAmount(amount: unknown): amount is number {
  return (
    typeof amount === "number" &&
    Number.isFinite(amount) &&
    amount >= 0 &&
    amount <= maxAmount
  );
}

export function toCents(amount: unknown): number | null {
  if (!validAmount(amount)) return null;
  // Below half a cent even values formatted in exponential notation round to zero.
  if (amount < 0.005) return 0;
  // Round the decimal digits directly. Multiplying 1.005 by 100 loses the tie.
  const [whole, fraction = ""] = String(amount).split(".");
  const digits = fraction.padEnd(3, "0");
  return (
    Number(whole) * 100 +
    Number(digits.slice(0, 2)) +
    Number(digits.charAt(2) >= "5")
  );
}

export function formatCents(cents: number) {
  return (cents / 100).toFixed(2);
}

// The quote is optional. Only an omitted hourly value defaults to zero.
export function compareCosts(
  partPrice: number | null,
  quote: number | null,
  hour: number | null,
) {
  const partCents = toCents(partPrice);
  const quoteCents = toCents(quote);
  const hourCents = toCents(hour);
  const amounts = { partCents, quoteCents, hourCents };
  if (partCents === null || (hour != null && hourCents === null))
    return { ...amounts, diyCents: null, verdict: null };
  const diyCents = partCents + (hourCents ?? 0);
  if (quoteCents === null) return { ...amounts, diyCents, verdict: null };
  const difference = quoteCents - diyCents;
  const verdict = difference === 0 ? "equal" : difference > 0 ? "diy" : "pro";
  return { ...amounts, diyCents, verdict } as const;
}
