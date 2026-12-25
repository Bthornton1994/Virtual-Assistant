import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthzError, DomainError, type Actor } from "@/lib/domain";
import { createFakeDb, type FakeDb } from "./fake-supabase";

let db: FakeDb | null;
vi.mock("@/lib/supabase/server", () => ({ supabaseServer: async () => db }));

import { recoverAutonomyProfile } from "@/lib/gauntlet-recovery";

const ORG = "11111111-1111-4111-8111-111111111111";
const PROFILE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WORKSTREAM_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function actor(overrides: Partial<Actor> = {}): Actor {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    email: "ops@example.com",
    name: "Ops",
    role: "ops_manager",
    organizationId: ORG,
    operatorId: null,
    source: "supabase",
    ...overrides,
  };
}

function seedProfile(overrides: Record<string, unknown> = {}) {
  db = createFakeDb({
    workstream_autonomy_profiles: [
      {
        id: PROFILE_ID,
        organization_id: ORG,
        workstream_id: WORKSTREAM_ID,
        current_level: 2,
        state: "suspended",
        updated_at: "2026-01-01T00:00:00.000Z",
        ...overrides,
      },
    ],
    autonomy_recoveries: [],
  });
}

beforeEach(() => {
  seedProfile();
});

describe("autonomy recovery fail-closed gates", () => {
  it("refuses operators, clients, empty reasons, and demo sessions before any write", async () => {
    await expect(recoverAutonomyProfile(actor({ role: "operator" }), PROFILE_ID, "restore after review")).rejects.toThrow(
      AuthzError,
    );
    await expect(
      recoverAutonomyProfile(actor({ role: "client_admin" }), PROFILE_ID, "restore after review"),
    ).rejects.toThrow(AuthzError);
    await expect(recoverAutonomyProfile(actor(), PROFILE_ID, "   ")).rejects.toThrow(/explicit reason/);
    await expect(recoverAutonomyProfile(actor(), "", "restore after review")).rejects.toThrow(/Autonomy profile is required/);
    await expect(
      recoverAutonomyProfile(actor({ source: "demo" }), PROFILE_ID, "restore after review"),
    ).rejects.toThrow(/persistent Supabase workspace/);
    expect(db?.inserts).toEqual([]);
  });

  it("refuses a missing profile and a profile that is not suspended", async () => {
    await expect(recoverAutonomyProfile(actor(), "cccccccc-cccc-4ccc-8ccc-cccccccccccc", "restore after review")).rejects.toThrow(
      /not found/,
    );

    seedProfile({ state: "active", current_level: 1 });
    await expect(recoverAutonomyProfile(actor(), PROFILE_ID, "restore after review")).rejects.toThrow(
      /Only a suspended autonomy profile/,
    );
    expect(db?.tables.autonomy_recoveries).toEqual([]);
  });

  it("fails closed when a recovery row is written but the profile is not restored to active Level 0", async () => {
    await expect(recoverAutonomyProfile(actor(), PROFILE_ID, "restore after review")).rejects.toThrow(
      /did not restore the profile to active Level 0/,
    );
    expect(db?.inserts.some((entry) => entry.table === "autonomy_recoveries")).toBe(true);
    expect(db?.tables.workstream_autonomy_profiles[0]).toMatchObject({
      current_level: 2,
      state: "suspended",
    });
  });

  it("refuses recovery when Supabase is not configured", async () => {
    db = null;
    await expect(recoverAutonomyProfile(actor(), PROFILE_ID, "restore after review")).rejects.toThrow(DomainError);
  });
});
