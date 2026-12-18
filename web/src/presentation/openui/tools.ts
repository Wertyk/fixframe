import type { ToolName } from "../../application/ports";
import type { Repair } from "../../application/repair";
import { matchesPart } from "../../domain/parts";
import { results } from "./schemas";

const unavailable = {
  find_parts: "Parts search is unavailable right now.",
  video_moments: "Videos are unavailable right now.",
  find_pros: "Local search is unavailable right now.",
};

// Apply the same display rules to live results and older recordings after
// validating the original text. Both parts components receive this one list.
function visibleItems(name: ToolName, items: unknown[], query: unknown) {
  if (name === "find_parts") {
    const parts = results.find_parts.safeParse(items).data;
    return parts?.filter(
      ({ title }) => typeof query === "string" && matchesPart(query, title),
    );
  }
  if (name === "video_moments") {
    const clips = results.video_moments.safeParse(items).data;
    return clips?.map((clip) => {
      const quote = clip.quote.trim();
      return quote.split(/\s+/).length >= 5 && /[.!?]["'”’)]?$/.test(quote)
        ? clip
        : { ...clip, quote: "" };
    });
  }
  return results.find_pros.safeParse(items).data;
}

export function toolsFor(repair: Repair, session: number) {
  function tool(name: ToolName) {
    return async (args: Record<string, unknown>) => {
      const {
        items,
        error,
        lookupArea: area,
      } = await repair.callTool(session, name, args);
      const data = visibleItems(name, items, args.query);
      // OpenUI can expose the query default {items: []} before loading.
      // Only a completed lookup supplies a failure field (null on success).
      // Keep the call with its answer even when OpenUI retains an old result.
      if (!error && data) return { args, area, items: data, failure: null };
      // Throwing here hides the entire OpenUI renderer, including other
      // successful queries. Keep the error on its own query result.
      return {
        args,
        area,
        items: [],
        failure:
          error?.code === "limit_reached"
            ? "Today's data budget is used up."
            : unavailable[name],
      };
    };
  }
  return {
    find_parts: tool("find_parts"),
    video_moments: tool("video_moments"),
    find_pros: tool("find_pros"),
  };
}
