import { requireRequestUser } from "@/lib/auth/request-user";
import { apiError } from "@/lib/http/api-error";
import { applyOperations, operationRequestSchema, operationSummary, type TripSnapshot } from "@/lib/trips/operations";
import { loadTrip } from "@/lib/trips/serialize";
import { validateTripSnapshot } from "@/lib/trips/validate";

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireRequestUser(request);
    const { id } = await context.params;
    const current = await loadTrip(id);
    if (!current || current.userId !== user.id) throw new Error("TRIP_NOT_FOUND");
    const parsed = operationRequestSchema.safeParse(await request.json());
    if (!parsed.success) return Response.json({ error: "OPERATION_INPUT_INVALID", issues: parsed.error.issues }, { status: 400 });
    if (current.revision !== parsed.data.baseRevision) return Response.json({ error: "REVISION_CONFLICT", currentRevision: current.revision }, { status: 409 });
    const preview = applyOperations(current as unknown as TripSnapshot, parsed.data.operations);
    const issues = validateTripSnapshot(preview as unknown as Parameters<typeof validateTripSnapshot>[0]);
    return Response.json({ preview, summary: operationSummary(parsed.data.operations), issues, requiresConfirmation: true });
  } catch (error) {
    return apiError(error, "PREVIEW_FAILED");
  }
}