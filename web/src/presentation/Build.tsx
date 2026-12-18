import { createContext, useContext, useLayoutEffect } from "react";
import type { BuildTiming, Receipt, RepairInput } from "../domain/session";

export const ScreenContext = createContext<{
  session: number;
  input: RepairInput;
  receipts?: Receipt[];
  beforeFix?: string;
  showPartImages?: boolean;
  retained?: boolean;
  timing: BuildTiming;
  blocksRendered: (session: number, names: string[]) => void;
} | null>(null);

export function seconds(ms: number) {
  return `${(ms / 1000).toFixed(1)}\u00a0s`;
}

export function BuildChip({
  timing,
  recorded,
}: {
  timing: BuildTiming;
  recorded: boolean;
}) {
  const first = timing.blocks[0];
  return (
    <span className="live-chip">
      <span>
        {recorded ? "Recorded" : "Built live by OpenUI"}
        {first && ` · first\u00a0block\u00a0${seconds(first.ms)}`}
        {timing.doneMs !== undefined &&
          ` · whole\u00a0screen\u00a0${seconds(timing.doneMs)}`}
      </span>
    </span>
  );
}

export function BuildProgress({ names }: { names: string[] }) {
  const screen = useContext(ScreenContext);
  useLayoutEffect(() => {
    screen?.blocksRendered(screen.session, names);
  }, [screen, names]);
  if (!screen || screen.timing.doneMs !== undefined) return null;
  return (
    <section className="repair-card build" role="status">
      <div className="section-title">
        <h2>Building your screen</h2>
        <span className="mono text-muted">OpenUI</span>
      </div>
      {Array.from(screen.timing.blocks.entries(), ([index, { name, ms }]) => (
        <div className="build-row mono" key={index}>
          {name}
          <span className="text-safe">{seconds(ms)}</span>
        </div>
      ))}
    </section>
  );
}

export function Skeleton({
  label,
  rows = 3,
}: {
  label: string;
  rows?: number;
}) {
  return (
    <div className="skeleton" aria-busy="true">
      <span className="sr-only">{label}</span>
      {Array.from(Array(rows).keys(), (index) => (
        <div key={index} />
      ))}
    </div>
  );
}
