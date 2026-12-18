import {
  useDataSources,
  useRendererQuery,
  useTriggerAction,
} from "@openuidev/react-lang";
import { useEffect } from "react";
import { sameArguments } from "../../domain/screen";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Every validated data block reads exactly one Query. Resolve it by
// statement so one failure cannot change the status of unrelated blocks.
export function useLookup(statementId?: string, steps?: string[]) {
  const sources = useDataSources();
  const { isLoading, errors } = useRendererQuery();
  const id = statementId && sources?.components[statementId]?.queries[0];
  const query = id ? sources?.queries[id] : undefined;
  const data = query?.data;
  const settled = isRecord(data) && "failure" in data;
  // OpenUI can return the previous result during a refetch or after a
  // rejection. The first render of a new plan even precedes the refetch.
  const args = settled && "args" in data ? data.args : query?.args;
  const matchesSteps =
    isRecord(args) &&
    (!steps || sameArguments({ steps }, { steps: args.steps }));
  const trigger = useTriggerAction();
  const returning = Boolean(steps && query?.loading && settled && matchesSteps);
  useEffect(() => {
    if (!returning || !id) return;
    // On A → B → A OpenUI reuses A's data but keeps B's loading flag.
    // Run just this statement after the renderer has applied its new args.
    // The session supplies the settled result without replaying the charge.
    queueMicrotask(() =>
      trigger("", undefined, {
        steps: [{ type: "run", statementId: id, refType: "query" }],
      }),
    );
  }, [returning, id, trigger]);
  const current =
    query &&
    !query.loading &&
    !errors.some((error) => error.statementId === id) &&
    matchesSteps &&
    isRecord(query.args) &&
    sameArguments(args, query.args);
  return {
    queryId: id,
    lookupArea: settled && "area" in data ? data.area : undefined,
    trade: isRecord(query?.args) ? query.args.trade : undefined,
    current: Boolean(current),
    isLoading: query ? query.loading || !settled : isLoading,
    failure:
      current && settled && typeof data.failure === "string"
        ? data.failure
        : null,
  };
}
