import { and, eq } from "drizzle-orm";
import type { Database } from "@/db";
import { itineraryItems, tripOperations, trips, tripVersions } from "@/db/schema";
import {
  applyOperations,
  operationSummary,
  type TripOperation,
  type TripSnapshot,
} from "./operations";
import { loadTrip } from "./serialize";

/**
 * Atomic trip writes.
 *
 * Every mutation (ownership check, idempotency replay, revision check, item
 * rewrite, version snapshot and operation log) runs inside ONE database
 * transaction. The trips row is locked with SELECT ... FOR UPDATE so
 * concurrent writers for the same trip serialize instead of overwriting each
 * other; any failure mid-way rolls the whole change back.
 */

export type TripWriteOutcome =
  | { kind: "applied"; summary: string }
  | { kind: "replay" }
  | { kind: "conflict"; currentRevision: number };

export type RestoreOutcome =
  | { kind: "applied"; summary: string }
  | { kind: "conflict"; currentRevision: number };

type ItemRow = typeof itineraryItems.$inferInsert;

function itemValues(tripId: string, days: TripSnapshot["days"]): ItemRow[] {
  return days.flatMap((day) =>
    (day.items || []).map((item, position) => ({
      id: String(item.id || crypto.randomUUID()),
      tripId,
      dayId: day.id,
      placeId: typeof item.placeId === "string" ? item.placeId : null,
      type: String(item.type || "自由活动"),
      title: String(item.title || "未命名安排"),
      startTime: String(item.startTime || "09:00"),
      durationMinutes: Number(item.durationMinutes || 60),
      position: typeof item.position === "number" ? item.position : position,
      notes: String(item.notes || ""),
      locked: Boolean(item.locked),
      lockTime: Boolean(item.lockTime),
      sourceType: String(item.sourceType || "user_added"),
      cost: item.cost == null ? null : Number(item.cost),
      metadataJson: JSON.stringify(item.metadata || {}),
    })),
  );
}

async function rewriteItems(
  tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
  tripId: string,
  values: ItemRow[],
) {
  await tx.delete(itineraryItems).where(eq(itineraryItems.tripId, tripId));
  const chunkSize = 50;
  for (let index = 0; index < values.length; index += chunkSize)
    await tx.insert(itineraryItems).values(values.slice(index, index + chunkSize));
}

export async function applyTripOperations(
  db: Database,
  params: {
    tripId: string;
    userId: string;
    baseRevision: number;
    idempotencyKey: string;
    operations: TripOperation[];
  },
): Promise<TripWriteOutcome> {
  const { tripId, userId, baseRevision, idempotencyKey, operations } = params;
  return db.transaction(async (tx) => {
    const locked = (
      await tx
        .select()
        .from(trips)
        .where(and(eq(trips.id, tripId), eq(trips.userId, userId)))
        .for("update")
        .limit(1)
    )[0];
    if (!locked) throw new Error("TRIP_NOT_FOUND");
    const prior = (
      await tx
        .select()
        .from(tripOperations)
        .where(
          and(
            eq(tripOperations.tripId, tripId),
            eq(tripOperations.idempotencyKey, idempotencyKey),
          ),
        )
        .limit(1)
    )[0];
    if (prior?.resultRevision) return { kind: "replay" };
    if (locked.revision !== baseRevision)
      return { kind: "conflict", currentRevision: locked.revision };
    const current = await loadTrip(tripId, tx);
    if (!current) throw new Error("TRIP_NOT_FOUND");
    const result = applyOperations(
      current as unknown as TripSnapshot,
      operations,
    );
    const summary = operationSummary(operations);
    const now = new Date().toISOString();
    await rewriteItems(tx, tripId, itemValues(tripId, result.days));
    const updated = await tx
      .update(trips)
      .set({
        revision: result.revision,
        budgetTotal: result.budgetTotal ?? null,
        updatedAt: now,
      })
      .where(
        and(
          eq(trips.id, tripId),
          eq(trips.userId, userId),
          eq(trips.revision, locked.revision),
        ),
      )
      .returning({ id: trips.id });
    if (!updated.length) throw new Error("REVISION_CONFLICT");
    await tx.insert(tripVersions).values({
      id: crypto.randomUUID(),
      tripId,
      revision: result.revision,
      label: summary,
      snapshotJson: JSON.stringify(result),
      createdBy: userId,
    });
    await tx.insert(tripOperations).values({
      id: crypto.randomUUID(),
      tripId,
      baseRevision: locked.revision,
      resultRevision: result.revision,
      status: "applied",
      summary,
      operationsJson: JSON.stringify(operations),
      idempotencyKey,
      createdBy: userId,
    });
    return { kind: "applied", summary };
  });
}

export async function restoreTripVersion(
  db: Database,
  params: {
    tripId: string;
    userId: string;
    baseRevision: number;
    versionId: string;
  },
): Promise<RestoreOutcome> {
  const { tripId, userId, baseRevision, versionId } = params;
  return db.transaction(async (tx) => {
    const locked = (
      await tx
        .select()
        .from(trips)
        .where(and(eq(trips.id, tripId), eq(trips.userId, userId)))
        .for("update")
        .limit(1)
    )[0];
    if (!locked) throw new Error("TRIP_NOT_FOUND");
    if (locked.revision !== baseRevision)
      return { kind: "conflict", currentRevision: locked.revision };
    const version = (
      await tx
        .select()
        .from(tripVersions)
        .where(and(eq(tripVersions.id, versionId), eq(tripVersions.tripId, tripId)))
        .limit(1)
    )[0];
    if (!version) throw new Error("VERSION_NOT_FOUND");
    const snapshot = JSON.parse(version.snapshotJson) as TripSnapshot;
    const nextRevision = locked.revision + 1;
    const restored = {
      ...snapshot,
      ...locked,
      revision: nextRevision,
      budgetTotal: snapshot.budgetTotal ?? null,
      days: snapshot.days || [],
    };
    const label = `回退至版本 ${version.revision}`;
    await rewriteItems(tx, tripId, itemValues(tripId, restored.days));
    const updated = await tx
      .update(trips)
      .set({
        revision: nextRevision,
        budgetTotal: snapshot.budgetTotal ?? null,
        updatedAt: new Date().toISOString(),
      })
      .where(
        and(
          eq(trips.id, tripId),
          eq(trips.userId, userId),
          eq(trips.revision, locked.revision),
        ),
      )
      .returning({ id: trips.id });
    if (!updated.length) throw new Error("REVISION_CONFLICT");
    await tx.insert(tripVersions).values({
      id: crypto.randomUUID(),
      tripId,
      revision: nextRevision,
      label,
      snapshotJson: JSON.stringify(restored),
      createdBy: userId,
    });
    await tx.insert(tripOperations).values({
      id: crypto.randomUUID(),
      tripId,
      baseRevision: locked.revision,
      resultRevision: nextRevision,
      status: "applied",
      summary: label,
      operationsJson: JSON.stringify([
        { type: "restore_version", versionId: version.id },
      ]),
      idempotencyKey: crypto.randomUUID(),
      createdBy: userId,
    });
    return { kind: "applied", summary: label };
  });
}