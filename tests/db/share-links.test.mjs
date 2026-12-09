import assert from "node:assert/strict";
import test from "node:test";
import { eq } from "drizzle-orm";
import { itineraryItems, shareLinks, trips, users } from "../../db/schema.ts";
import {
  DELETE,
  GET,
  POST,
} from "../../app/api/trips/[id]/share/route.ts";
import { GET as publicGET } from "../../app/api/share/[token]/route.ts";
import { shareTokenHash } from "../../lib/trips/share.ts";
import { cleanupTrip, ensureMigrated, seedTrip, testDb } from "./helpers.mjs";

const { sql, db } = testDb();

test.after(async () => {
  await db.delete(users).where(eq(users.id, ownerId));
  await db.delete(users).where(eq(users.id, `anon_${otherId}`));
  await sql.end();
});

const anonId = crypto.randomUUID().replaceAll("-", "");
const ownerId = `anon_${anonId}`;
const otherId = crypto.randomUUID().replaceAll("-", "");

const authed = (method, url, body, identity = anonId) =>
  new Request(url, {
    method,
    headers: {
      "x-lvji-anonymous-id": identity,
      "content-type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });

const params = (value) => ({ params: Promise.resolve(value) });

async function seedSharedTrip() {
  const seeded = await seedTrip(db, { itemsPerDay: 1 });
  await db
    .update(trips)
    .set({ userId: ownerId })
    .where(eq(trips.id, seeded.tripId));
  await db
    .update(itineraryItems)
    .set({
      notes: "集合点：酒店大堂 08:30 集合",
      metadataJson: JSON.stringify({
        address: "测试路1号",
        location: "116.02,29.73",
      }),
    })
    .where(eq(itineraryItems.tripId, seeded.tripId));
  return seeded;
}

test.before(async () => {
  await ensureMigrated(db);
  await db.insert(users).values({
    id: ownerId,
    email: `${anonId}@anonymous.lvji.invalid`,
    displayName: "匿名访客",
  });
});

test("创建分享链接后公开接口返回脱敏行程，撤销后立即失效", async () => {
  const { userId: seedUserId, tripId } = await seedSharedTrip();
  try {
    const created = await POST(
      authed("POST", `http://localhost/api/trips/${tripId}/share`, {
        expiresInDays: 7,
      }),
      params({ id: tripId }),
    );
    assert.equal(created.status, 201);
    const { link, token } = await created.json();
    assert.ok(token);
    assert.ok(link.expiresAt);

    const listed = await GET(
      authed("GET", `http://localhost/api/trips/${tripId}/share`),
      params({ id: tripId }),
    );
    const { links } = await listed.json();
    assert.equal(links.length, 1);
    assert.equal("token" in links[0], false);
    assert.equal("tokenHash" in links[0], false);

    const opened = await publicGET(
      new Request(`http://localhost/api/share/${token}`),
      params({ token }),
    );
    assert.equal(opened.status, 200);
    const { trip } = await opened.json();
    assert.equal(trip.title, "原子性测试行程");
    for (const key of ["userId", "budgetTotal", "constraints"])
      assert.equal(key in trip, false);
    const item = trip.days[0].items[0];
    assert.match(item.notes, /集合/);
    assert.equal(item.address, "测试路1号");
    assert.equal(item.latitude, 29.73);
    assert.equal(item.longitude, 116.02);

    const revoked = await DELETE(
      authed(
        "DELETE",
        `http://localhost/api/trips/${tripId}/share?linkId=${link.id}`,
      ),
      params({ id: tripId }),
    );
    assert.equal(revoked.status, 200);
    const afterRevoke = await publicGET(
      new Request(`http://localhost/api/share/${token}`),
      params({ token }),
    );
    assert.equal(afterRevoke.status, 404);
    assert.equal((await afterRevoke.json()).error, "SHARE_LINK_INVALID");
  } finally {
    await cleanupTrip(db, tripId, seedUserId);
  }
});

test("过期链接与非法令牌不可读", async () => {
  const { userId: seedUserId, tripId } = await seedSharedTrip();
  try {
    const token = "expired-token-abcdef123456";
    await db.insert(shareLinks).values({
      id: crypto.randomUUID(),
      tripId,
      tokenHash: shareTokenHash(token),
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });
    const expired = await publicGET(
      new Request(`http://localhost/api/share/${token}`),
      params({ token }),
    );
    assert.equal(expired.status, 404);
    const malformed = await publicGET(
      new Request("http://localhost/api/share/short"),
      params({ token: "short" }),
    );
    assert.equal(malformed.status, 404);
  } finally {
    await cleanupTrip(db, tripId, seedUserId);
  }
});

test("其他用户不能读取或管理分享链接", async () => {
  const { userId: seedUserId, tripId } = await seedSharedTrip();
  try {
    const created = await POST(
      authed("POST", `http://localhost/api/trips/${tripId}/share`, {}),
      params({ id: tripId }),
    );
    const { link } = await created.json();
    const read = await GET(
      authed(
        "GET",
        `http://localhost/api/trips/${tripId}/share`,
        undefined,
        otherId,
      ),
      params({ id: tripId }),
    );
    assert.equal(read.status, 404);
    const remove = await DELETE(
      authed(
        "DELETE",
        `http://localhost/api/trips/${tripId}/share?linkId=${link.id}`,
        undefined,
        otherId,
      ),
      params({ id: tripId }),
    );
    assert.equal(remove.status, 404);
    const stillActive = await db
      .select()
      .from(shareLinks)
      .where(eq(shareLinks.id, link.id));
    assert.equal(stillActive[0].revokedAt, null);
  } finally {
    await cleanupTrip(db, tripId, seedUserId);
  }
});