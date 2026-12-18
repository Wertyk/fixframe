import type { AreaStorage } from "../application/ports";

const key = "fixframe.area";

export const browserArea: AreaStorage = {
  read() {
    try {
      return localStorage.getItem(key) ?? "";
    } catch {
      return "";
    }
  },
  write(area) {
    try {
      if (area) localStorage.setItem(key, area);
      else localStorage.removeItem(key);
    } catch {
      // Private browsing may disable storage. Keep the current in-memory selection.
    }
  },
};
