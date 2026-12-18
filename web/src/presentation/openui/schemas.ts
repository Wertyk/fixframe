import { z } from "zod";

export const moment = z.object({
  step: z.number(),
  video: z.string(),
  second: z.int().nonnegative(),
  end: z.int().positive(),
  title: z.string(),
  quote: z.string(),
});

export const part = z.object({
  id: z.string(),
  title: z.string(),
  brand: z.string().nullable(),
  price: z.number(),
  currency: z.string(),
  url: z.string(),
  image: z.string().nullable(),
  store: z.enum(["Walmart", "Home Depot"]),
});

export const pro = z.object({
  id: z.string(),
  title: z.string(),
  rating: z.number().min(0).max(5).nullable(),
  reviews: z.int().nonnegative().nullable(),
  phone: z.string().nullable(),
  url: z.string().nullable(),
  address: z.string().nullable(),
});

export const results = {
  find_parts: part.array(),
  video_moments: moment.array(),
  find_pros: pro.array(),
};
