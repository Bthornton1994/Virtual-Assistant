import { describe, expect, it } from "vitest";
import { AuthzError, type Actor } from "@/lib/domain";
import { recordWorkCellPerformanceObservations } from "@/lib/work-cell-ledger-persistence";

const RUN_ID = "run-cell-001";

function actor(overrides: Partial<Actor> = {}): Actor {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    email: "ops@example.com",
    name: "Ops",
    role: "ops_manager",
    organizationId: "org_northline",
    operatorId: "op_maya",
    source: "supabase",
    ...overrides,
  };
}

describe("work-cell ledger persistence fail-closed gates", () => {
  it("refuses operators and demo sessions before any observation write", async () => {
    await expect(recordWorkCellPerformanceObservations(actor({ role: "operator" }), RUN_ID)).rejects.toThrow(AuthzError);
    await expect(
      recordWorkCellPerformanceObservations(actor({ role: "client_admin", operatorId: null }), RUN_ID),
    ).rejects.toThrow(AuthzError);
    await expect(recordWorkCellPerformanceObservations(actor({ source: "demo" }), RUN_ID)).rejects.toThrow(
      /persistent Supabase workspace/,
    );
  });
});
