import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthzError, DomainError, type Actor } from "@/lib/domain";

const supabaseServer = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  supabaseServer: () => supabaseServer(),
}));

import {
  assignTwlPrepareProofWorker,
  attachTwlPrepareProofPrEvidence,
} from "@/lib/twl-prepare-proof-run";

function actor(overrides: Partial<Actor> & Pick<Actor, "id" | "role">): Actor {
  return {
    email: `${overrides.id}@delegation.cloud`,
    name: overrides.id,
    organizationId: overrides.organizationId ?? "org-northline",
    operatorId: overrides.operatorId ?? null,
    source: "supabase",
    ...overrides,
  };
}

const owner = actor({ id: "owner-1", role: "client_admin" });
const member = actor({ id: "member-1", role: "client_member" });
const operator = actor({
  id: "operator-1",
  role: "operator",
  organizationId: null,
  operatorId: "op-1",
});
const demoOperator = actor({
  id: "demo-operator",
  role: "operator",
  organizationId: null,
  operatorId: "op-demo",
  source: "demo",
});
const demoManager = actor({ id: "demo-manager", role: "ops_manager", organizationId: null, source: "demo" });

const prTarget = { owner: "Bthornton1994", repo: "three-white-lights", pullNumber: 35 };

describe("TWL prepare-proof run assign and attach RBAC gates", () => {
  beforeEach(() => {
    supabaseServer.mockReset();
    supabaseServer.mockRejectedValue(new Error("clients must not open Supabase"));
  });

  it("does not open persistence when leftover clients try to assign a worker or attach a public PR", async () => {
    await expect(assignTwlPrepareProofWorker(owner, "run-1", { workerKind: "shadow" })).rejects.toBeInstanceOf(
      AuthzError,
    );
    await expect(assignTwlPrepareProofWorker(member, "run-1", { workerKind: "shadow" })).rejects.toBeInstanceOf(
      AuthzError,
    );
    await expect(attachTwlPrepareProofPrEvidence(owner, "run-1", prTarget)).rejects.toBeInstanceOf(AuthzError);
    await expect(attachTwlPrepareProofPrEvidence(member, "run-1", prTarget)).rejects.toBeInstanceOf(AuthzError);
    expect(supabaseServer).not.toHaveBeenCalled();
  });

  it("does not open persistence when leftover demo operators or managers try to assign or attach", async () => {
    await expect(assignTwlPrepareProofWorker(demoOperator, "run-1", { workerKind: "shadow" })).rejects.toBeInstanceOf(
      DomainError,
    );
    await expect(assignTwlPrepareProofWorker(demoManager, "run-1", { workerKind: "shadow" })).rejects.toThrow(
      /demo mode is read-only/,
    );
    await expect(attachTwlPrepareProofPrEvidence(demoOperator, "run-1", prTarget)).rejects.toBeInstanceOf(DomainError);
    await expect(attachTwlPrepareProofPrEvidence(demoManager, "run-1", prTarget)).rejects.toThrow(
      /demo mode is read-only/,
    );
    expect(supabaseServer).not.toHaveBeenCalled();
  });

  it("lets leftover operators past the assign role gate, then fails closed without a Supabase client", async () => {
    supabaseServer.mockReset();
    supabaseServer.mockResolvedValue(null);
    await expect(assignTwlPrepareProofWorker(operator, "run-1", { workerKind: "shadow" })).rejects.toThrow(
      /require Supabase/,
    );
    expect(supabaseServer).toHaveBeenCalled();
  });
});
