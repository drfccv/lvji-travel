import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { shareLinks } from "@/db/schema";
import { loadTrip } from "@/lib/trips/serialize";
import { shareTokenHash } from "@/lib/trips/share";
import { publicSharePayload } from "@/lib/trips/share-payload";

/** 公开只读接口：不要求身份，仅凭未撤销、未过期的令牌哈希放行。 */
export async function GET(
  _request: Request,
  context: { params: Promise<{ token: string }> },
) {
  try {
    const { token } = await context.params;
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(token))
      return Response.json({ error: "SHARE_LINK_INVALID" }, { status: 404 });
    const link = (
      await getDb()
        .select()
        .from(shareLinks)
        .where(eq(shareLinks.tokenHash, shareTokenHash(token)))
        .limit(1)
    )[0];
    const expired = link?.expiresAt
      ? Date.parse(link.expiresAt) <= Date.now()
      : false;
    if (!link || link.revokedAt || expired)
      return Response.json({ error: "SHARE_LINK_INVALID" }, { status: 404 });
    const trip = await loadTrip(link.tripId);
    if (!trip)
      return Response.json({ error: "SHARE_LINK_INVALID" }, { status: 404 });
    return Response.json(
      { trip: publicSharePayload(trip) },
      { headers: { "cache-control": "no-store" } },
    );
  } catch {
    return Response.json({ error: "SHARE_LINK_INVALID" }, { status: 404 });
  }
}