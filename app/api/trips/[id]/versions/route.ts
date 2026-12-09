import { and, desc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { trips, tripVersions } from "@/db/schema";
import { requireRequestUser } from "@/lib/auth/request-user";
import { apiError } from "@/lib/http/api-error";
import { restoreTripVersion } from "@/lib/trips/commit";
import { loadTrip } from "@/lib/trips/serialize";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireRequestUser(request);
    const { id } = await context.params;
    const owned = await getDb()
      .select({ id: trips.id })
      .from(trips)
      .where(and(eq(trips.id, id), eq(trips.userId, user.id)))
      .limit(1);
    if (!owned.length) throw new Error("TRIP_NOT_FOUND");
    const versions = await getDb()
      .select({
        id: tripVersions.id,
        revision: tripVersions.revision,
        label: tripVersions.label,
        createdAt: tripVersions.createdAt,
      })
      .from(tripVersions)
      .where(eq(tripVersions.tripId, id))
      .orderBy(desc(tripVersions.revision));
    return Response.json({ versions });
  } catch (error) {
    return apiError(error, "VERSIONS_READ_FAILED");
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireRequestUser(request);
    const { id } = await context.params;
    const body = (await request.json()) as {
      versionId?: string;
      baseRevision?: number;
    };
    if (!body.versionId || typeof body.baseRevision !== "number")
      return Response.json({ error: "RESTORE_INPUT_INVALID" }, { status: 400 });
    const outcome = await restoreTripVersion(getDb(), {
      tripId: id,
      userId: user.id,
      baseRevision: body.baseRevision,
      versionId: body.versionId,
    });
    if (outcome.kind === "conflict")
      return Response.json(
        { error: "REVISION_CONFLICT", currentRevision: outcome.currentRevision },
        { status: 409 },
      );
    return Response.json({ trip: await loadTrip(id), summary: outcome.summary });
  } catch (error) {
    return apiError(error, "VERSION_RESTORE_FAILED");
  }
}