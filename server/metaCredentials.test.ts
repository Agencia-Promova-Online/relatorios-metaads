import { describe, expect, it, } from "vitest";
import { ENV } from "./_core/env";
import { getStoredMetaAccessToken } from "./metaSettings";
import { getDashboard, listAccounts } from "./metaAds";

const liveMetaTest = process.env.RUN_META_LIVE_TESTS === "1" ? it : it.skip;

describe("Meta Graph API credentials (opt-in; requires valid Meta token and isolated DB)", () => {
  liveMetaTest("authenticates against the lightweight /me endpoint without exposing the token", async () => {
    const accessToken = await getStoredMetaAccessToken();
    expect(accessToken).toBeTruthy();
    const version = ENV.metaGraphApiVersion || "v26.0";
    const url = new URL(`https://graph.facebook.com/${version}/me`);
    url.searchParams.set("fields", "id");
    url.searchParams.set("access_token", accessToken);
    const response = await fetch(url);
    const body = await response.json() as { id?: string; error?: { message?: string } };
    expect(response.ok, body.error?.message ?? `Meta returned ${response.status}`).toBe(true);
    expect(body.id).toBeTruthy();
  }, 15000);

  liveMetaTest("discovers ad accounts and returns a live dashboard snapshot", async () => {
    const accounts = await listAccounts();
    expect(accounts.length).toBeGreaterThan(0);
    expect(accounts[0]?.source).toBe("meta_graph_api");
    const snapshot = await getDashboard(accounts[0].id, "last_7d", true);
    expect(snapshot.source).toBe("meta_graph_api");
    expect(snapshot.connection).toBe("live");
    expect(snapshot.lastSyncedAt).toBeTruthy();
  }, 30000);
});
