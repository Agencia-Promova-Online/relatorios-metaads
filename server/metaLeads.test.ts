import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { buildMetaLeadOAuthUrl, callbackUrl, discoverBusinessAssets, extractMetaLeadWebhookEvents, getLeadContact, inspectMetaToken, listGraphPages, mergeMetaPages, saveMetaAppCredentials, verifyMetaWebhookSignature } from "./metaLeads";

describe("Meta Leads Ads integration", () => {
  it("builds the server-side OAuth URL with least required lead scopes and CSRF state", () => {
    const result = new URL(buildMetaLeadOAuthUrl("app-123", "https://crm.example/api/meta-leads/oauth/callback", "random-state"));
    expect(result.hostname).toBe("www.facebook.com");
    expect(result.searchParams.get("client_id")).toBe("app-123");
    expect(result.searchParams.get("redirect_uri")).toBe("https://crm.example/api/meta-leads/oauth/callback");
    expect(result.searchParams.get("response_type")).toBe("code");
    expect(result.searchParams.get("state")).toBe("random-state");
    expect(result.searchParams.get("scope")?.split(",")).toContain("leads_retrieval");
    expect(result.searchParams.get("scope")?.split(",")).toContain("pages_manage_metadata");
    expect(result.searchParams.get("scope")?.split(",")).toContain("ads_read");
    expect(result.searchParams.get("scope")?.split(",")).not.toContain("ads_management");
  });

  it("uses config_id in Login for Business without a conflicting scope list", () => {
    const result = new URL(buildMetaLeadOAuthUrl("app-123", "https://crm.example/api/meta-leads/oauth/callback", "random-state", "business-config"));
    expect(result.searchParams.get("config_id")).toBe("business-config");
    expect(result.searchParams.get("scope")).toBeNull();
    expect(result.searchParams.get("override_default_response_type")).toBe("true");
  });

  it("inspects token validity and appsecret_proof, reporting missing read permissions", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ data: { app_id: "app-123", is_valid: true, scopes: ["leads_retrieval", "pages_show_list"] } }), { status: 200 }));
    try {
      const result = await inspectMetaToken("user-token-for-test", "app-123", "unit-test-app-secret");
      expect(result).toMatchObject({ scopes: ["leads_retrieval", "pages_show_list"], missingScopes: ["business_management", "ads_read", "pages_manage_metadata", "pages_read_engagement"] });
      const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
      expect(url.pathname).toContain("/debug_token");
      expect(url.searchParams.get("input_token")).toBe("user-token-for-test");
      expect(url.searchParams.get("appsecret_proof")).toBe(createHmac("sha256", "unit-test-app-secret").update("app-123|unit-test-app-secret").digest("hex"));
    } finally { fetchMock.mockRestore(); }
  });

  it("rejects OAuth tokens without the lead retrieval permission", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({ data: { app_id: "app-123", is_valid: true, scopes: ["pages_show_list"] } }), { status: 200 }));
    try { await expect(inspectMetaToken("user-token-for-test", "app-123", "unit-test-app-secret")).rejects.toThrow("leads_retrieval"); }
    finally { fetchMock.mockRestore(); }
  });

  it("paginates Graph API and merges duplicate Pages while keeping a usable page token", () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
      const url = String(input);
      if (url.includes("after=cursor-1")) return new Response(JSON.stringify({ data: [{ id: "p2", name: "Página 2", access_token: "page-token" }] }), { status: 200 });
      return new Response(JSON.stringify({ data: [{ id: "p1", name: "Página 1" }], paging: { next: "https://graph.facebook.com/v26.0/me/accounts?after=cursor-1" } }), { status: 200 });
    });
    return listGraphPages<{ id: string }>("me/accounts", { limit: "1" }, "test-token").then(pages => {
      expect(pages.map(page => page.id)).toEqual(["p1", "p2"]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(mergeMetaPages([{ id: "p1", name: "Página 1", tasks: ["LEADS_RETRIEVAL"] }], [{ id: "p1", access_token: "secret", permitted_tasks: ["MANAGE"] }])).toEqual([{ id: "p1", name: "Página 1", access_token: "secret", tasks: ["LEADS_RETRIEVAL", "MANAGE"] }]);
    }).finally(() => fetchMock.mockRestore());
  });

  it("discovers paginated Pages and ad accounts from direct and business portfolio edges", async () => {
    const requestedUrls: string[] = [];
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async input => {
      const url = new URL(String(input));
      const path = url.pathname.replace(/^\/v\d+\.\d+\//, "");
      requestedUrls.push(url.href);
      if (path === "me/accounts") {
        if (url.searchParams.get("after") === "pages-cursor") return json({ data: [{ id: "page-direct-2", name: "Página direta 2", access_token: "test-page-token-2" }] });
        return json({ data: [{ id: "page-shared", name: "Página compartilhada", tasks: ["LEADS_RETRIEVAL"] }], paging: { next: "https://graph.facebook.com/v26.0/me/accounts?after=pages-cursor" } });
      }
      if (path === "me/adaccounts") {
        if (url.searchParams.get("after") === "accounts-cursor") return json({ data: [{ id: "act-direct-2", name: "Conta direta 2" }] });
        return json({ data: [{ id: "act-direct-1", name: "Conta direta 1" }], paging: { next: "https://graph.facebook.com/v26.0/me/adaccounts?after=accounts-cursor" } });
      }
      if (path === "me/businesses") return json({ data: [{ id: "business-1", name: "Portfólio de teste" }] });
      if (path === "business-1/owned_pages") return json({ data: [{ id: "page-shared", access_token: "test-business-page-token", permitted_tasks: ["MANAGE"] }, { id: "page-owned", name: "Página própria", access_token: "test-owned-page-token" }] });
      if (path === "business-1/client_pages") return json({ data: [{ id: "page-client", name: "Página cliente", access_token: "test-client-page-token" }] });
      if (path === "business-1/owned_ad_accounts") return json({ data: [{ id: "act-owned", name: "Conta própria" }] });
      if (path === "business-1/client_ad_accounts") return json({ data: [{ id: "act-client", name: "Conta cliente" }] });
      return new Response(JSON.stringify({ error: { message: `Unexpected Graph path: ${path}` } }), { status: 404 });
    });
    try {
      const result = await discoverBusinessAssets("test-user-token", "test-app-secret");
      expect(result.pages.map(page => page.id).sort()).toEqual(["page-client", "page-direct-2", "page-owned", "page-shared"]);
      expect(result.accounts.map(account => account.id).sort()).toEqual(["act-client", "act-direct-1", "act-direct-2", "act-owned"]);
      expect(result.pages.find(page => page.id === "page-shared")).toMatchObject({ access_token: "test-business-page-token", tasks: ["LEADS_RETRIEVAL", "MANAGE"] });
      expect(result.warnings).toEqual([]);
      expect(requestedUrls.some(value => value.includes("/owned_pages"))).toBe(true);
      expect(requestedUrls.some(value => value.includes("/client_pages"))).toBe(true);
      expect(requestedUrls.some(value => value.includes("/owned_ad_accounts"))).toBe(true);
      expect(requestedUrls.some(value => value.includes("/client_ad_accounts"))).toBe(true);
      expect(requestedUrls.every(value => new URL(value).searchParams.has("appsecret_proof"))).toBe(true);
    } finally { fetchMock.mockRestore(); }
  });

  it("normalizes Meta field_data into contact details and retains custom answers", () => {
    const contact = getLeadContact([
      { name: "full_name", values: ["Natanael Alves"] },
      { name: "email", values: ["natanael@example.com"] },
      { name: "phone_number", values: ["+55 11 99999-0000"] },
      { name: "interesse", values: ["Imóvel rural"] },
    ]);
    expect(contact).toMatchObject({ name: "Natanael Alves", email: "natanael@example.com", phone: "+55 11 99999-0000" });
    expect(contact.fields.interesse).toBe("Imóvel rural");
  });

  it("extracts unique leadgen events while keeping distinct pages and form attribution", () => {
    const events = extractMetaLeadWebhookEvents({ object: "page", entry: [
      { id: "page-1", changes: [{ field: "leadgen", value: { leadgen_id: "lead-1", form_id: "form-a", created_time: 100 } }] },
      { id: "page-1", changes: [{ field: "leadgen", value: { leadgen_id: "lead-1", form_id: "form-a", created_time: 100 } }, { field: "leadgen", value: { leadgen_id: "lead-2", form_id: "form-b", created_time: 200 } }] },
      { id: "page-2", changes: [{ field: "leadgen", value: { leadgen_id: "lead-1", form_id: "form-c", created_time: 300 } }] },
    ] });
    expect(events).toEqual([
      { pageId: "page-1", leadId: "lead-1", formId: "form-a", adId: undefined, adgroupId: undefined, createdTime: 100 },
      { pageId: "page-1", leadId: "lead-2", formId: "form-b", adId: undefined, adgroupId: undefined, createdTime: 200 },
      { pageId: "page-2", leadId: "lead-1", formId: "form-c", adId: undefined, adgroupId: undefined, createdTime: 300 },
    ]);
    expect(extractMetaLeadWebhookEvents({ object: "user", entry: [] })).toEqual([]);
  });

  it("accepts a genuine Meta HMAC signature and rejects absent, malformed or altered bodies", () => {
    const secret = "only-a-test-secret";
    const rawBody = Buffer.from('{"object":"page","entry":[]}');
    const signature = `sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`;
    expect(verifyMetaWebhookSignature(rawBody, signature, secret)).toBe(true);
    expect(verifyMetaWebhookSignature(Buffer.from("{}"), signature, secret)).toBe(false);
    expect(verifyMetaWebhookSignature(rawBody, undefined, secret)).toBe(false);
    expect(verifyMetaWebhookSignature(rawBody, "sha256=invalid", secret)).toBe(false);
  });

  it("rejects an incorrect credential-edit password before database persistence", async () => {
    const previous = process.env.META_CREDENTIALS_EDIT_PASSWORD;
    process.env.META_CREDENTIALS_EDIT_PASSWORD = "test-only-admin-password-123";
    try {
      await expect(saveMetaAppCredentials("test-owner", { appId: "123456789", appSecret: "test-only-app-secret-value-123456", editPassword: "wrong-password-value" })).rejects.toThrow("Senha de autorização incorreta.");
    } finally {
      if (previous === undefined) delete process.env.META_CREDENTIALS_EDIT_PASSWORD;
      else process.env.META_CREDENTIALS_EDIT_PASSWORD = previous;
    }
  });

  it("uses the public HTTPS browser origin for the Meta callback and rejects localhost", () => {
    const makeRequest = (headers: Record<string, string>, host: string, secure = false) => ({ headers, secure, get: (name: string) => name.toLowerCase() === "host" ? host : headers[name.toLowerCase()] }) as never;
    expect(callbackUrl(makeRequest({ origin: "https://commandcenter.example" }, "127.0.0.1:3000"))).toBe("https://commandcenter.example/api/meta-leads/oauth/callback");
    expect(() => callbackUrl(makeRequest({ "x-forwarded-proto": "http" }, "127.0.0.1:3000"))).toThrow("origem HTTPS pública");
  });
});
