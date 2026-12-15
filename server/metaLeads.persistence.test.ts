import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { metaLeadAccounts, metaLeadEvents, metaLeadForms, metaLeadPages, metaLeads, metaLeadWebhookJobs } from "../drizzle/schema";
import { closeDb, getDb } from "./db";
import { handleMetaLeadWebhook, openLeadRecord, persistConnections, saveLead } from "./metaLeads";

describe.skipIf(process.env.MANUS_DB_INTEGRATION !== "1")("Meta Leads persistence (isolated database only)", () => {
  const suffix = randomUUID();
  const ownerOpenId = `integration-${suffix}`;
  const pageId = `page-${suffix}`;
  const leadIds = [`lead-a-${suffix}`, `lead-b-${suffix}`];
  const assetPageIds = [`asset-page-direct-${suffix}`, `asset-page-business-${suffix}`];
  const assetAccountIds = [`asset-account-direct-${suffix}`, `asset-account-business-${suffix}`];
  let db: Awaited<ReturnType<typeof getDb>>;

  beforeAll(async () => {
    db = await getDb();
    if (!db) throw new Error("DATABASE_URL ausente: execute este teste apenas via manus-webdev-test.");
    await db.insert(metaLeadPages).values({ ownerOpenId, pageId, name: "Página de integração", encryptedAccessToken: "test-only-encrypted-token", tokenLast4: "test" });
  });

  afterAll(async () => {
    if (db) {
      await db.delete(metaLeadWebhookJobs).where(eq(metaLeadWebhookJobs.pageId, pageId));
      await db.delete(metaLeadEvents).where(and(eq(metaLeadEvents.ownerOpenId, ownerOpenId), inArray(metaLeadEvents.sourceMetaLeadId, leadIds)));
      const rows = await db.select({ id: metaLeads.id }).from(metaLeads).where(and(eq(metaLeads.ownerOpenId, ownerOpenId), inArray(metaLeads.metaLeadId, leadIds)));
      if (rows.length) await db.delete(metaLeadEvents).where(and(eq(metaLeadEvents.ownerOpenId, ownerOpenId), inArray(metaLeadEvents.leadId, rows.map(row => row.id))));
      await db.delete(metaLeads).where(and(eq(metaLeads.ownerOpenId, ownerOpenId), inArray(metaLeads.metaLeadId, leadIds)));
      await db.delete(metaLeadForms).where(eq(metaLeadForms.ownerOpenId, ownerOpenId));
      await db.delete(metaLeadAccounts).where(eq(metaLeadAccounts.ownerOpenId, ownerOpenId));
      await db.delete(metaLeadPages).where(eq(metaLeadPages.ownerOpenId, ownerOpenId));
    }
    await closeDb();
  });

  it("persists every discovered Page and ad account under the OAuth owner", async () => {
    const previousAppId = process.env.META_APP_ID;
    const previousAppSecret = process.env.META_APP_SECRET;
    process.env.META_APP_ID = "123456789012345";
    process.env.META_APP_SECRET = "test-only-app-secret-1234567890";
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
      const path = new URL(String(input)).pathname.replace(/^\/v\d+\.\d+\//, "");
      if (path === "me/accounts") return json({ data: [{ id: assetPageIds[0], name: "Página direta de teste", access_token: "test-page-token-direct" }] });
      if (path === "me/adaccounts") return json({ data: [{ id: assetAccountIds[0], name: "Conta direta de teste" }] });
      if (path === "me/businesses") return json({ data: [{ id: "integration-business", name: "Portfólio de integração" }] });
      if (path === "integration-business/owned_pages") return json({ data: [{ id: assetPageIds[1], name: "Página empresarial de teste", access_token: "test-page-token-business" }] });
      if (path === "integration-business/client_pages" || path === "integration-business/client_ad_accounts") return json({ data: [] });
      if (path === "integration-business/owned_ad_accounts") return json({ data: [{ id: assetAccountIds[1], name: "Conta empresarial de teste" }] });
      if (path.endsWith("/subscribed_apps")) return json({ success: true });
      if (path.endsWith("/leadgen_forms")) return json({ data: [] });
      return new Response(JSON.stringify({ error: { message: `Unexpected Graph path: ${path}` } }), { status: 404 });
    });
    try {
      const summary = await persistConnections(ownerOpenId, "test-user-access-token");
      expect(summary).toMatchObject({ accounts: 2, accountsSaved: 2, pages: 2, pagesSaved: 2, pagesFailed: 0, webhooksActive: 2, warnings: [] });
      const savedPages = await db!.select().from(metaLeadPages).where(and(eq(metaLeadPages.ownerOpenId, ownerOpenId), inArray(metaLeadPages.pageId, assetPageIds)));
      const savedAccounts = await db!.select().from(metaLeadAccounts).where(and(eq(metaLeadAccounts.ownerOpenId, ownerOpenId), inArray(metaLeadAccounts.accountId, assetAccountIds)));
      expect(savedPages.map(row => row.pageId).sort()).toEqual([...assetPageIds].sort());
      expect(savedPages.every(row => row.webhookSubscribed)).toBe(true);
      expect(savedAccounts.map(row => row.accountId).sort()).toEqual([...assetAccountIds].sort());
    } finally {
      fetchMock.mockRestore();
      if (previousAppId === undefined) delete process.env.META_APP_ID;
      else process.env.META_APP_ID = previousAppId;
      if (previousAppSecret === undefined) delete process.env.META_APP_SECRET;
      else process.env.META_APP_SECRET = previousAppSecret;
    }
  });

  it("keeps distinct submissions with the same email, original conversion times, and one received event per Meta lead ID", async () => {
    const firstTime = "2026-12-01T10:00:00.000Z";
    const secondTime = "2026-12-02T11:30:00.000Z";
    await saveLead(ownerOpenId, pageId, { id: leadIds[0]!, form_id: "form-first", created_time: firstTime, field_data: [{ name: "email", values: ["Natanael@Example.com"] }, { name: "name", values: ["Natanael"] }] });
    await saveLead(ownerOpenId, pageId, { id: leadIds[1]!, form_id: "form-second", created_time: secondTime, field_data: [{ name: "email", values: ["natanael@example.com"] }, { name: "name", values: ["Natanael"] }] });
    await Promise.all([
      saveLead(ownerOpenId, pageId, { id: leadIds[0]!, form_id: "form-first", created_time: firstTime, field_data: [{ name: "email", values: ["natanael@example.com"] }] }),
      saveLead(ownerOpenId, pageId, { id: leadIds[0]!, form_id: "form-first", created_time: firstTime, field_data: [{ name: "email", values: ["natanael@example.com"] }] }),
    ]);

    const rows = await db!.select().from(metaLeads).where(and(eq(metaLeads.ownerOpenId, ownerOpenId), inArray(metaLeads.metaLeadId, leadIds)));
    expect(rows).toHaveLength(2);
    expect(rows.map(row => row.metaLeadId).sort()).toEqual([...leadIds].sort());
    expect(new Set(rows.map(row => row.contactKey)).size).toBe(1);
    expect(new Set(rows.map(row => row.metaCreatedAt.toISOString())).size).toBe(2);
    const details = await openLeadRecord(ownerOpenId, rows[0]!.id);
    const received = details.events.filter(event => event.type === "received");
    expect(received).toHaveLength(2);
    expect(received.map(event => event.details).join(" ")).toContain("form-first");
    expect(received.map(event => event.details).join(" ")).toContain("form-second");
    expect(received.map(event => event.createdAt).sort()).toEqual([firstTime, secondTime].sort());
  });

  it("persists Webhook jobs before acknowledgement and deduplicates redelivery by Page and lead ID", async () => {
    const payload = { object: "page", entry: [{ id: pageId, changes: [
      { field: "leadgen", value: { leadgen_id: leadIds[0], form_id: "form-first", created_time: 1_796_124_000 } },
      { field: "leadgen", value: { leadgen_id: leadIds[1], form_id: "form-second", created_time: 1_796_124_100 } },
    ] }] };
    const first = await handleMetaLeadWebhook(payload);
    const retry = await handleMetaLeadWebhook(payload);
    const jobs = await db!.select().from(metaLeadWebhookJobs).where(eq(metaLeadWebhookJobs.pageId, pageId));
    expect(first).toEqual({ received: true, queued: 2 });
    expect(retry).toEqual({ received: true, queued: 2 });
    expect(jobs).toHaveLength(2);
    expect(jobs.map(job => job.metaLeadId).sort()).toEqual([...leadIds].sort());
  });
});
