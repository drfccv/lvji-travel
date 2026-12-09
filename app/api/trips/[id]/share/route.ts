import { and, desc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { shareLinks, trips } from "@/db/schema";
import { requireRequestUser } from "@/lib/auth/request-user";
import { apiError } from "@/lib/http/api-error";
import {
  newShareToken,
  shareTokenHash,
  SHARE_DEFAULT_DAYS,
  SHARE_MAX_DAYS,
} from "@/lib/trips/share";

async function assertOwnedTrip(request: Request, id: string) {
  const user = await requireRequestUser(request);
  const owned = await getDb()
    .select({ id: trips.id })
    .from(trips)
    .where(and(eq(trips.id, id), eq(trips.userId, user.id)))
    .limit(1);
  if (!owned.length) throw new Error("TRIP_NOT_FOUND");
  return user;
}

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    await assertOwnedTrip(request, id);
    const links = await getDb()
      .select({
        id: shareLinks.id,
        createdAt: shareLinks.createdAt,
        expiresAt: shareLinks.expiresAt,
        revokedAt: shareLinks.revokedAt,
      })
      .from(shareLinks)
      .where(eq(shareLinks.tripId, id))
      .orderBy(desc(shareLinks.createdAt));
    return Response.json({ links });
  } catch (error) {
    return apiError(error, "SHARE_READ_FAILED");
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    await assertOwnedTrip(request, id);
    const body = (await request.json().catch(() => ({}))) as {
      expiresInDays?: number;
    };
    const days = Math.min(
      SHARE_MAX_DAYS,
      Math.max(1, Number(body.expiresInDays) || SHARE_DEFAULT_DAYS),
    );
    const token = newShareToken();
    const linkId = crypto.randomUUID();
    const createdAt = new Date().toISOString();
    const expiresAt = new Date(Date.now() + days * 86400000).toISOString();
    await getDb()
      .insert(shareLinks)
      .values({
        id: linkId,
        tripId: id,
        tokenHash: shareTokenHash(token),
        expiresAt,
      });
    return Response.json(
      { link: { id: linkId, createdAt, expiresAt, revokedAt: null }, token },
      { status: 201 },
    );
  } catch (error) {
    return apiError(error, "SHARE_CREATE_FAILED");
  }
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const { id } = await context.params;
    await assertOwnedTrip(request, id);
    const linkId =
      new URL(request.url).searchParams.get("linkId") ||
      ((await request.json().catch(() => ({}))) as { linkId?: string }).linkId;
    if (!linkId)
      return Response.json({ error: "SHARE_LINK_ID_REQUIRED" }, { status: 400 });
    const revoked = await getDb()
      .update(shareLinks)
      .set({ revokedAt: new Date().toISOString() })
      .where(and(eq(shareLinks.id, linkId), eq(shareLinks.tripId, id)))
      .returning({ id: shareLinks.id });
    if (!revoked.length) throw new Error("SHARE_LINK_NOT_FOUND");
    return Response.json({ ok: true });
  } catch (error) {
    return apiError(error, "SHARE_REVOKE_FAILED");
  }
}