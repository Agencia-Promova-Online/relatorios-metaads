import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { buildMetaLeadOAuthUrl, callbackUrl, getLeadContact, listGraphPages, mergeMetaPages, saveMetaAppCredentials, verifyMetaWebhookSignature } from "./metaLeads";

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
  });

  it("uses config_id in Login for Business without a conflicting scope list", () => {
    const result = new URL(buildMetaLeadOAuthUrl("app-123", "https://crm.example/api/meta-leads/oauth/callback", "random-state", "business-config"));
    expect(result.searchParams.get("config_id")).toBe("business-config");
    expect(result.searchParams.get("scope")).toBeNull();
    expect(result.searchParams.get("override_default_response_type")).toBe("true");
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
