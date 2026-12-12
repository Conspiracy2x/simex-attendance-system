import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

export interface PlaceResult {
  id: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
}

const input = z.object({
  query: z.string().trim().min(2).max(120),
  near: z.tuple([z.number().min(-90).max(90), z.number().min(-180).max(180)]).nullable(),
});
const location = z.object({
  place_id: z.string().min(1),
  name: z.string().optional(),
  address_line1: z.string().optional(),
  formatted: z.string().min(1),
  lat: z.number().min(-90).max(90),
  lon: z.number().min(-180).max(180),
});
const responseBody = z.object({ results: z.array(z.unknown()) });
const unavailable = "Place search is not available right now. Enter GPS coordinates instead.";

export const searchPlaces = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((value) => input.parse(value))
  .handler(async ({ context, data }): Promise<{ results: PlaceResult[]; error: string | null }> => {
    const apiKey = process.env["GEOAPIFY_API_KEY"];
    const { data: allowed, error } = await context.supabase.rpc("can_manage_construction_sites");
    if (!apiKey || error || !allowed) return { results: [], error: unavailable };

    const [latitude, longitude] = data.near ?? [23.8103, 90.4125];
    const url = new URL("https://api.geoapify.com/v1/geocode/search");
    url.search = new URLSearchParams({
      text: data.query,
      limit: "5",
      format: "json",
      filter: "countrycode:bd",
      bias: `proximity:${longitude},${latitude}`,
      apiKey,
    }).toString();

    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(6_000) });
      if (!response.ok) return { results: [], error: unavailable };
      const parsed = responseBody.safeParse(await response.json());
      if (!parsed.success) return { results: [], error: unavailable };
      const seen = new Set<string>();
      const results: PlaceResult[] = [];
      for (const candidate of parsed.data.results.slice(0, 5)) {
        const result = location.safeParse(candidate);
        if (!result.success || seen.has(result.data.place_id)) continue;
        const place = result.data;
        seen.add(place.place_id);
        results.push({
          id: place.place_id,
          name: place.name || place.address_line1 || place.formatted,
          address: place.formatted,
          latitude: place.lat,
          longitude: place.lon,
        });
      }
      return { results, error: null };
    } catch {
      return { results: [], error: unavailable };
    }
  });
