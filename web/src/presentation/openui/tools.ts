import type { ToolName } from "../../application/ports";
import type { Repair } from "../../application/repair";
import { results } from "./schemas";

const unavailable = {
  find_parts: "Parts search is unavailable right now.",
  video_moments: "Videos are unavailable right now.",
  find_pros: "Local search is unavailable right now.",
};

export function toolsFor(repair: Repair, session: number) {
  function tool(name: ToolName) {
    return async (args: Record<string, unknown>) => {
      const { items, error } = await repair.callTool(session, name, args);
      const data = results[name].safeParse(items);
      // OpenUI can expose the query default {items: []} before loading.
      // Only a completed lookup supplies a failure field (null on success).
      if (!error && data.success) return { items: data.data, failure: null };
      // Throwing here hides the entire OpenUI renderer, including other
      // successful queries. Keep the error on its own query result.
      return {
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
