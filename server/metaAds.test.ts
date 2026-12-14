import { describe, expect, it, } from "vitest";
import { aggregateSnapshots, conversionMetricsFor, getConnectionStatus, getDashboard, listAccounts } from "./metaAds";

describe("meta dashboard backend", () => {
  it("does not double-count aliases of the same form conversion", () => {
    const metrics = conversionMetricsFor({ actions: [
      { action_type: "lead", value: "18" },
      { action_type: "onsite_conversion.lead_grouped", value: "18" },
    ] });
    expect(metrics.formLeads).toBe(18);
    expect(metrics.results).toBe(18);
  });
  it("returns period-specific snapshots in live mode or deterministic snapshots in fallback mode", async () => {
    const last7d = await getDashboard("act_619705543361326", "last_7d");
    const last30d = await getDashboard("act_619705543361326", "last_30d");
    const last90d = await getDashboard("act_619705543361326", "last_90d");

    expect(last7d.periodLabel).toBe("Últimos 7 dias");
    expect(last30d.periodLabel).toBe("Últimos 30 dias");
    expect(last90d.periodLabel).toBe("Últimos 90 dias");
    for (const campaign of last7d.campaigns) expect(campaign.results ?? 0).toBe(campaign.formLeads ?? 0);
    for (const campaign of last30d.campaigns) expect(campaign.results ?? 0).toBe(campaign.formLeads ?? 0);
    if (last7d.source === "meta_graph_api") {
      expect(last30d.source).toBe("meta_graph_api");
      expect(last90d.source).toBe("meta_graph_api");
      expect(last7d.connection).toBe("live");
    } else {
      expect(last7d.hasData).toBe(true);
      expect(last7d.campaigns[0]?.amountSpent).toBe(514.4);
      expect(last30d.campaigns[0]?.amountSpent).toBe(1744.76);
      expect(last90d.campaigns[0]?.amountSpent).toBe(3533.48);
      expect(last7d.campaigns[0]?.amountSpent).not.toBe(last30d.campaigns[0]?.amountSpent);
    }
  }, 30000);

  (process.env.RUN_META_LIVE_TESTS === "1" ? it : it.skip)("queries the exact custom date range and preserves it in the snapshot", async () => {
    const custom = await getDashboard("act_619705543361326", "custom", true, { since: "2026-09-01", until: "2026-09-21" });
    expect(custom.period).toBe("custom");
    expect(custom.dateRange).toEqual({ since: "2026-09-01", until: "2026-09-21" });
    expect(custom.periodLabel).toBe("01/09/2026 – 21/09/2026");
    expect(["meta_graph_api", "snapshot"]).toContain(custom.source);
  }, 30000);

  it("rejects an invalid custom range", async () => {
    await expect(getDashboard("act_619705543361326", "custom", false, { since: "2026-09-22", until: "2026-09-21" })).rejects.toThrow("intervalo personalizado");
  });

  it("exposes connected accounts and a valid response for accounts without recent insights", async () => {
    expect((await listAccounts()).length).toBeGreaterThan(1);
    const empty = await getDashboard("act_638681331483144", "last_30d");
    expect(empty.campaigns).toBeInstanceOf(Array);
    if (empty.source === "snapshot") expect(empty.hasData).toBe(false);
  }, 30000);

  it("aggregates multiple account snapshots into Todas as contas", async () => {
    const first = await getDashboard("act_619705543361326", "last_30d");
    const second = await getDashboard("act_638681331483144", "last_30d");
    const aggregate = aggregateSnapshots([first, second], "last_30d");
    expect(aggregate.accountId).toBe("__all__");
    expect(aggregate.accountName).toBe("Todas as contas");
    expect(aggregate.periodLabel).toBe("Últimos 30 dias");
    expect(aggregate.campaigns).toBeInstanceOf(Array);
    expect(aggregate.campaigns.reduce((sum, item) => sum + item.amountSpent, 0)).toBeGreaterThanOrEqual(0);
  }, 30000);

  it("reports a clear connection state", async () => {
    const status = await getConnectionStatus();
    expect(["snapshot", "live", "error"]).toContain(status.state);
    expect(typeof status.configured).toBe("boolean");
  });
});
