import { getDb } from "@/db";
import { requireRequestUser } from "@/lib/auth/request-user";
import { apiError } from "@/lib/http/api-error";
import { applyTripOperations } from "@/lib/trips/commit";
import { operationRequestSchema } from "@/lib/trips/operations";
import { loadTrip } from "@/lib/trips/serialize";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const user = await requireRequestUser(request);
    const { id } = await context.params;
    const parsed = operationRequestSchema.safeParse(await request.json());
    if (!parsed.success)
      return Response.json(
        { error: "OPERATION_INPUT_INVALID", issues: parsed.error.issues },
        { status: 400 },
      );
    const outcome = await applyTripOperations(getDb(), {
      tripId: id,
      userId: user.id,
      baseRevision: parsed.data.baseRevision,
      idempotencyKey: parsed.data.idempotencyKey,
      operations: parsed.data.operations,
    });
    if (outcome.kind === "conflict")
      return Response.json(
        { error: "REVISION_CONFLICT", currentRevision: outcome.currentRevision },
        { status: 409 },
      );
    const trip = await loadTrip(id);
    if (outcome.kind === "replay")
      return Response.json({ trip, idempotentReplay: true });
    return Response.json({ trip, summary: outcome.summary });
  } catch (error) {
    return apiError(error, "OPERATION_APPLY_FAILED");
  }
}