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
const GATEWAY_URL = "https://connector-gateway.lovable.dev/google_maps";
const input = z.object({
  query: z.string().trim().min(2).max(120),
  near: z.tuple([z.number().min(-90).max(90), z.number().min(-180).max(180)]).nullable(),
});
const UNAVAILABLE = "Place search is not available right now. Enter GPS coordinates instead.";

/** Finds places by address, area or name for the site map. Signed-in people only; five results at most. */
export const searchPlaces = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .inputValidator((d) => input.parse(d))
  .handler(async ({ data }): Promise<{ results: PlaceResult[]; error: string | null }> => {
    const lovableKey = process.env["LOVABLE_API_KEY"];
    const mapsKey = process.env["GOOGLE_MAPS_API_KEY"];
    if (!lovableKey || !mapsKey) {
      console.error("Place search: Google Maps connection is not configured");
      return { results: [], error: UNAVAILABLE };
    }
    const [latitude, longitude] = data.near ?? [23.8103, 90.4125];
    const response = await fetch(`${GATEWAY_URL}/places/v1/places:searchText`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${lovableKey}`,
        "X-Connection-Api-Key": mapsKey,
        "Content-Type": "application/json",
        "X-Goog-FieldMask": "places.id,places.displayName,places.formattedAddress,places.location",
      },
      body: JSON.stringify({
        textQuery: data.query,
        pageSize: 5,
        locationBias: { circle: { center: { latitude, longitude }, radius: 50000 } },
      }),
    });
    if (!response.ok) {
      console.error(`Place search failed [${response.status}]: ${await response.text()}`);
      return { results: [], error: UNAVAILABLE };
    }
    const body = (await response.json()) as {
      places?: {
        id?: string;
        displayName?: { text?: string };
        formattedAddress?: string;
        location?: { latitude?: number; longitude?: number };
      }[];
    };
    const results: PlaceResult[] = [];
    for (const p of body.places ?? []) {
      const lat = p.location?.latitude;
      const lng = p.location?.longitude;
      if (!p.id || typeof lat !== "number" || typeof lng !== "number") continue;
      results.push({
        id: p.id,
        name: p.displayName?.text ?? p.formattedAddress ?? "Place",
        address: p.formattedAddress ?? "",
        latitude: lat,
        longitude: lng,
      });
    }
    return { results, error: null };
  });
