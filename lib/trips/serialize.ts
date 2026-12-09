import { asc, eq } from "drizzle-orm";
import { getDb, type Database } from "@/db";
import { itineraryItems, places, routeSegments, tripDays, trips } from "@/db/schema";

/** Anything that can run drizzle queries: the pool-backed db or a transaction. */
export type TripExecutor = Pick<Database, "select" | "insert" | "update" | "delete">;

export async function loadTrip(tripId: string, db: TripExecutor = getDb()) {
  const trip = (await db.select().from(trips).where(eq(trips.id, tripId)).limit(1))[0];
  if (!trip) return null;
  const days = await db.select().from(tripDays).where(eq(tripDays.tripId, tripId)).orderBy(asc(tripDays.dayIndex));
  const items = await db.select().from(itineraryItems).where(eq(itineraryItems.tripId, tripId)).orderBy(asc(itineraryItems.position));
  const placeRows = await db.select().from(places);
  const routes = await db.select().from(routeSegments).where(eq(routeSegments.tripId, tripId));
  const placeMap = new Map(placeRows.map(p => [p.id, p]));
  return { ...trip, constraints: JSON.parse(trip.constraintsJson), days: days.map(day => ({ ...day, weather: day.weatherJson ? JSON.parse(day.weatherJson) : null, summary: JSON.parse(day.summaryJson), items: items.filter(item => item.dayId === day.id).map(item => ({ ...item, metadata: JSON.parse(item.metadataJson), place: item.placeId ? placeMap.get(item.placeId) || null : null })), routes: routes.filter(route => route.dayId === day.id).map(route => ({ ...route, details: JSON.parse(route.detailsJson), geometry: route.geometryJson ? JSON.parse(route.geometryJson) : null })) })) };
}

export type LoadedTrip = NonNullable<Awaited<ReturnType<typeof loadTrip>>>;