import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthzError, DomainError, type Actor } from "@/lib/domain";

const supabaseServer = vi.fn();

vi.mock("@/lib/supabase/server", () => ({
  supabaseServer: () => supabaseServer(),
}));

import {
  freezeWorkCellInputManifest,
  getRunWorkCell,
  ingestCatalogEvidencePacket,
  listExecutorProfiles,
  runNativePublicWebPrepare,
  runWorkCellValidation,
} from "@/lib/work-cell";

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
const manager = actor({ id: "manager-1", role: "ops_manager", organizationId: null });
const demoManager = actor({ id: "demo-manager", role: "ops_manager", organizationId: null, source: "demo" });
const demoOperator = actor({
  id: "demo-operator",
  role: "operator",
  organizationId: null,
  operatorId: "op-demo",
  source: "demo",
});

const freezeInput = {
  market: "US",
  expectedProductIds: ["ks-sbd-7mm"],
  inputRecords: [{ productId: "ks-sbd-7mm", record: { name: "SBD 7mm Knee Sleeves" } }],
  prepareExecutorKey: "hermes-loadout-researcher-v1",
  reviewExecutorKey: "grok-loadout-reviewer-v1",
};

describe("work-cell persist write RBAC gates", () => {
  beforeEach(() => {
    supabaseServer.mockReset();
    supabaseServer.mockRejectedValue(new Error("clients must not open Supabase"));
  });

  it("does not open persistence when leftover clients try to freeze, ingest, or validate", async () => {
    await expect(freezeWorkCellInputManifest(owner, "run-1", freezeInput)).rejects.toBeInstanceOf(AuthzError);
    await expect(freezeWorkCellInputManifest(member, "run-1", freezeInput)).rejects.toBeInstanceOf(AuthzError);
    await expect(ingestCatalogEvidencePacket(owner, "run-1", { raw: "{}" })).rejects.toBeInstanceOf(AuthzError);
    await expect(runNativePublicWebPrepare(member, "run-1")).rejects.toBeInstanceOf(AuthzError);
    await expect(runWorkCellValidation(owner, "run-1")).rejects.toBeInstanceOf(AuthzError);
    expect(supabaseServer).not.toHaveBeenCalled();
  });

  it("does not let leftover operators freeze, ingest, or validate", async () => {
    await expect(freezeWorkCellInputManifest(operator, "run-1", freezeInput)).rejects.toBeInstanceOf(AuthzError);
    await expect(ingestCatalogEvidencePacket(operator, "run-1", { raw: "{}" })).rejects.toBeInstanceOf(AuthzError);
    await expect(runNativePublicWebPrepare(operator, "run-1")).rejects.toBeInstanceOf(AuthzError);
    await expect(runWorkCellValidation(operator, "run-1")).rejects.toBeInstanceOf(AuthzError);
    expect(supabaseServer).not.toHaveBeenCalled();
  });

  it("does not open persistence when leftover demo managers try to freeze", async () => {
    await expect(freezeWorkCellInputManifest(demoManager, "run-1", freezeInput)).rejects.toBeInstanceOf(DomainError);
    await expect(freezeWorkCellInputManifest(demoManager, "run-1", freezeInput)).rejects.toThrow(
      /persistent Supabase workspace/,
    );
    expect(supabaseServer).not.toHaveBeenCalled();
  });
});

describe("work-cell persist read RBAC gates", () => {
  beforeEach(() => {
    supabaseServer.mockReset();
    supabaseServer.mockRejectedValue(new Error("clients must not open Supabase"));
  });

  it("does not let leftover clients read a work-cell bundle or executor roster", async () => {
    await expect(getRunWorkCell(owner, "run-1")).rejects.toBeInstanceOf(AuthzError);
    await expect(getRunWorkCell(member, "run-1")).rejects.toBeInstanceOf(AuthzError);
    await expect(listExecutorProfiles(owner)).rejects.toBeInstanceOf(AuthzError);
    expect(supabaseServer).not.toHaveBeenCalled();
  });

  it("does not open persistence when leftover demo operators try to read", async () => {
    await expect(getRunWorkCell(demoOperator, "run-1")).rejects.toBeInstanceOf(DomainError);
    await expect(listExecutorProfiles(demoOperator)).rejects.toBeInstanceOf(DomainError);
    expect(supabaseServer).not.toHaveBeenCalled();
  });

  it("lets leftover operators past the read role gate, then fails closed without a Supabase client", async () => {
    supabaseServer.mockReset();
    supabaseServer.mockResolvedValue(null);
    await expect(getRunWorkCell(operator, "run-1")).rejects.toBeInstanceOf(DomainError);
    await expect(listExecutorProfiles(operator)).rejects.toThrow(/requires Supabase/);
    expect(supabaseServer).toHaveBeenCalled();
  });

  it("lets leftover managers past the write role gate, then fails closed without a Supabase client", async () => {
    supabaseServer.mockReset();
    supabaseServer.mockResolvedValue(null);
    await expect(freezeWorkCellInputManifest(manager, "run-1", freezeInput)).rejects.toThrow(/requires Supabase/);
    expect(supabaseServer).toHaveBeenCalled();
  });
});
