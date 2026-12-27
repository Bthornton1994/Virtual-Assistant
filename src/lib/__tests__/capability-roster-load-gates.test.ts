import { beforeEach, describe, expect, it, vi } from "vitest";
import { frozenWorkCellExecutorKeys, loadCapabilityRoster } from "@/lib/capability-registry";
import { createFakeDb, type FakeDb } from "./fake-supabase";

let db: FakeDb | null;
vi.mock("@/lib/supabase/server", () => ({ supabaseServer: async () => db }));

const frozenKeys = frozenWorkCellExecutorKeys();

function implementationRow(overrides: {
  capability?: Record<string, unknown>;
  profile?: Record<string, unknown>;
  qualification_status?: string;
  qualification_version?: string;
  evidence_summary?: string;
  suspended_at?: string | null;
} = {}) {
  return {
    qualification_status: overrides.qualification_status ?? "qualified",
    qualification_version: overrides.qualification_version ?? "v1",
    evidence_summary: overrides.evidence_summary ?? "owns the gate",
    suspended_at: overrides.suspended_at ?? null,
    capabilities: {
      key: "deterministic_catalog_validation",
      status: "active",
      ...overrides.capability,
    },
    executor_profiles: {
      key: "catalog-evidence-validator-v1",
      executor_kind: "deterministic",
      status: "active",
      ...overrides.profile,
    },
  };
}

function failingSelectDb(message: string): FakeDb {
  const fake = createFakeDb();
  fake.from = () =>
    ({
      select() {
        return this;
      },
      then(
        ok?: (v: { data: unknown; error: { message: string } | null }) => unknown,
        bad?: (e: unknown) => unknown,
      ) {
        return Promise.resolve({ data: null, error: { message } }).then(ok as never, bad as never);
      },
    }) as never;
  return fake;
}

beforeEach(() => {
  db = createFakeDb({ executor_capabilities: [] });
});

describe("capability roster load fail-closed gates", () => {
  it("does not invent implementations when persistence is missing", async () => {
    db = null;
    await expect(loadCapabilityRoster()).resolves.toEqual({
      applied: false,
      frozenKeys,
      implementations: [],
      error: "No persistent database is configured.",
    });
  });

  it("treats a missing table as CS-1 not applied, and other read errors as a hidden roster", async () => {
    db = failingSelectDb("relation \"executor_capabilities\" does not exist");
    await expect(loadCapabilityRoster()).resolves.toEqual({
      applied: false,
      frozenKeys,
      implementations: [],
      error: "CS-1 is not applied on this database yet.",
    });

    db = failingSelectDb("permission denied for table executor_capabilities");
    await expect(loadCapabilityRoster()).resolves.toEqual({
      applied: false,
      frozenKeys,
      implementations: [],
      error: "permission denied for table executor_capabilities",
    });
  });

  it("returns only active capabilities with qualified, unsuspended mappings from joined rows", async () => {
    db = createFakeDb({
      executor_capabilities: [
        implementationRow({
          capability: { key: "evidence_research", status: "active" },
          profile: { key: "hermes-loadout-researcher-v1", executor_kind: "agent", status: "shadow" },
          qualification_status: "pending",
          evidence_summary: "frozen prepare",
        }),
        implementationRow(),
        implementationRow({
          capability: { key: "software_repository_read", status: "proposed" },
          profile: { key: "some-reader", executor_kind: "agent", status: "shadow" },
          qualification_status: "qualified",
          evidence_summary: "must not appear",
        }),
        implementationRow({
          capability: { key: "public_web_retrieval", status: "active" },
          profile: { key: "public-web-researcher-v1", executor_kind: "tool", status: "active" },
          qualification_status: "qualified",
          suspended_at: "2026-08-26T00:00:00.000Z",
          evidence_summary: "suspended mapping",
        }),
      ],
    });

    const loaded = await loadCapabilityRoster();
    expect(loaded.applied).toBe(true);
    expect(loaded.error).toBeNull();
    expect(loaded.frozenKeys).toEqual(frozenKeys);
    expect(loaded.implementations.map((row) => row.executorKey)).toEqual(["catalog-evidence-validator-v1"]);
    expect(loaded.implementations[0]).toMatchObject({
      capabilityKey: "deterministic_catalog_validation",
      capabilityStatus: "active",
      qualificationStatus: "qualified",
      suspendedAt: null,
    });
  });
});
