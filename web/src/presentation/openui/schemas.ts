import { z } from "zod";
import { allowedPart } from "../../domain/electrical.ts";
import { allowedAction } from "../../domain/safety.ts";

const safeText = z.string().refine(allowedAction, "Unsafe tool text.");

export const moment = z
  .object({
    step: z.number(),
    video: z.string(),
    second: z.int().nonnegative(),
    end: z.int().positive(),
    title: safeText,
    quote: safeText.refine(
      (text) =>
        Array.from(text).length <= 200 && text.trim().split(/\s+/).length <= 30,
      "Video quotes must be at most 30 words and 200 characters.",
    ),
  })
  .refine(
    ({ second, end }) => second < end,
    "Expected a positive playback window.",
  );

export const part = z.object({
  id: z.string(),
  title: safeText.refine(allowedPart, "Fixed electrical equipment."),
  brand: safeText.nullable(),
  price: z.number(),
  currency: safeText,
  url: z.string(),
  image: z.string().nullable(),
  store: z.enum(["Walmart", "Home Depot"]),
});

export const pro = z.object({
  id: z.string(),
  title: safeText,
  rating: z.number().min(0).max(5).nullable(),
  reviews: z.int().nonnegative().nullable(),
  phone: safeText.nullable(),
  url: z.string().nullable(),
  address: safeText.nullable(),
});

export const results = {
  find_parts: part.array(),
  video_moments: moment.array(),
  find_pros: pro.array(),
};
