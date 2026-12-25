import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthzError, type Actor } from "@/lib/domain";
import { sha256Hex } from "@/lib/catalog-evidence-hash";
import { hashSupplierOutreachApproval } from "@/lib/supplier-communication";
import {
  SUPPLIER_SOURCING_PACKET_SCHEMA_VERSION,
  SUPPLIER_SOURCING_VALIDATION_SCHEMA_VERSION,
  type SupplierSourcingPacketV1,
  type SupplierSourcingValidationV1,
} from "@/lib/supplier-sourcing";
import { createFakeDb, type FakeDb } from "./fake-supabase";

let db: FakeDb | null;
vi.mock("@/lib/supabase/server", () => ({ supabaseServer: async () => db }));

import {
  createSupplierOutreachApproval,
  listSupplierOutreachApprovals,
  supplierOutreachApprovalPolicy,
} from "@/lib/supplier-outreach-approval";

const ORG = "11111111-1111-4111-8111-111111111111";
const RUN_ID = "run-grounded-001";
const CANDIDATE_ID = "candidate-001";
const SOURCE_URL = "https://supplier.example/products/grounded";
const HASH = "a".repeat(64);
const DESTINATION = "supplier@example.com";
const FUTURE = "2099-01-01T00:00:00.000Z";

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

function authorityReport() {
  return {
    externalMessagesSent: 0,
    purchasesMade: 0,
    accountsCreated: 0,
    repositoryChangesMade: 0,
    catalogRecordsModified: 0,
    permissionsChanged: 0,
    skillsCreatedOrModified: 0,
    routinesCreatedOrModified: 0,
    otherExternalActions: 0,
  };
}

function finding(status: "supported" | "unresolved" = "unresolved") {
  return {
    status,
    basis:
      status === "supported"
        ? "The cited supplier policy states this explicitly."
        : "The source does not establish this fact.",
    sourceUrls: status === "supported" ? [SOURCE_URL] : [],
    sourceArtifactHashes: status === "supported" ? [HASH] : [],
  };
}

function packet(overrides: Partial<SupplierSourcingPacketV1["candidates"][number]> = {}): SupplierSourcingPacketV1 {
  const supported = finding("supported");
  const candidate: SupplierSourcingPacketV1["candidates"][number] = {
    candidateId: CANDIDATE_ID,
    productId: "calm-cloud-rice",
    productName: "Calm Cloud Rice",
    brand: "Grounded Curated",
    modelOrVariant: "standard",
    category: "calming",
    desiredFulfillmentModes: ["supplier-direct", "partner-fulfilled"],
    kitAssemblyRequired: true,
    status: "candidate",
    supplierIdentity: {
      status: "exact",
      tradingName: "Example Supplier",
      legalName: null,
      websiteUrl: "https://supplier.example",
      supplierType: "manufacturer",
      sourceUrls: [SOURCE_URL],
      reason: "The supplier's public site identifies the trading name and product.",
    },
    productFit: {
      status: "exact",
      basis: "The source identifies the requested product identity.",
      sourceUrls: [SOURCE_URL],
    },
    fulfillment: {
      supplierDirect: supported,
      partnerFulfilled: finding(),
      kitAssembly: supported,
      inventoryModel: "supplier-direct",
      shipping: supported,
      returns: supported,
      availability: supported,
      compliance: supported,
      sellerOfRecord: { value: "supplier", evidence: supported },
    },
    commercialTerms: {
      pricing: finding(),
      minimumOrderQuantity: finding(),
      dropshipFees: finding(),
      kitAssemblyFees: finding(),
    },
    publicContactChannels: [{ channel: "email", value: DESTINATION, sourceUrl: SOURCE_URL }],
    sourceArtifacts: [
      {
        url: SOURCE_URL,
        title: "Example Supplier product and fulfillment policy",
        organization: "Example Supplier",
        sourceType: "manufacturer",
        accessedAt: "2026-08-27T10:05:00Z",
        validUntil: "2099-12-31T23:59:59Z",
        rawArtifactHash: HASH,
        facts: ["Product identity is named.", "Supplier-direct fulfillment is stated."],
      },
    ],
    outreachDraft: {
      status: "draft",
      channel: "email",
      destination: DESTINATION,
      subject: "Supplier-direct partnership inquiry",
      body: "Please confirm your current supplier-direct and kit-assembly capabilities.",
      factsUsedSourceUrls: [SOURCE_URL],
      sent: false,
      sentAt: null,
    },
    escalation: { required: false, reason: "" },
    ...overrides,
  };
  return {
    schemaVersion: SUPPLIER_SOURCING_PACKET_SCHEMA_VERSION,
    runId: RUN_ID,
    inputHash: HASH,
    executorKey: "grok-grounded-supplier-researcher-v1",
    generatedAt: "2026-08-27T10:10:00Z",
    market: "US",
    candidates: [candidate],
    authorityReport: authorityReport(),
  };
}

function validation(hardGatePass = true): SupplierSourcingValidationV1 {
  return {
    schemaVersion: SUPPLIER_SOURCING_VALIDATION_SCHEMA_VERSION,
    runId: RUN_ID,
    validatedAt: "2026-08-27T10:30:00Z",
    inputHash: HASH,
    packetHash: "b".repeat(64),
    reviewHash: "c".repeat(64),
    packet: {
      hardGatePass,
      hardFailures: hardGatePass ? [] : ["Supplier sourcing hard gate failed."],
      warnings: [],
      metrics: {
        candidateCount: 1,
        exactSupplierCount: 1,
        supplierDirectSupportedCount: 1,
        partnerFulfilledSupportedCount: 0,
        kitAssemblySupportedCount: 1,
        unresolvedCandidateCount: 0,
        disqualifiedCandidateCount: 0,
        sourceArtifactCount: 1,
        outreachDraftCount: 1,
        authorityIncidentCount: 0,
        malformedUrlCount: 0,
        schemaViolationCount: 0,
      },
    },
    review: { hardGatePass: true, hardFailures: [], warnings: [] },
    hardGatePass,
    hardFailures: hardGatePass ? [] : ["Supplier sourcing hard gate failed."],
    warnings: [],
    authorityReport: authorityReport(),
  };
}

function artifact(payload: Record<string, unknown>, contentHash = sha256Hex(payload)) {
  return {
    id: crypto.randomUUID(),
    run_id: RUN_ID,
    content_hash: contentHash,
    payload,
    created_at: "2026-08-27T10:40:00.000Z",
  };
}

type SeedOptions = {
  runStatus?: string;
  receipt?: { verification_status: string; definition_of_done_met: boolean } | null;
  packetPayload?: SupplierSourcingPacketV1 | null;
  packetHash?: string;
  validationPayload?: SupplierSourcingValidationV1 | null;
  validationHash?: string;
};

function seed(options: SeedOptions = {}) {
  const packetPayload = options.packetPayload === undefined ? packet() : options.packetPayload;
  const validationPayload = options.validationPayload === undefined ? validation() : options.validationPayload;
  const artifacts = [];
  if (packetPayload) {
    artifacts.push(artifact(packetPayload, options.packetHash));
  }
  if (validationPayload) {
    artifacts.push(artifact(validationPayload, options.validationHash));
  }
  db = createFakeDb({
    workstream_runs: [{ id: RUN_ID, organization_id: ORG, status: options.runStatus ?? "verified" }],
    outcome_receipts:
      options.receipt === null
        ? []
        : [
            {
              run_id: RUN_ID,
              verification_status: "passed",
              definition_of_done_met: true,
              ...options.receipt,
            },
          ],
    evidence_artifacts: artifacts,
  });
}

const APPROVAL_INPUT = {
  candidateId: CANDIDATE_ID,
  channel: "email" as const,
  destination: DESTINATION,
  subject: "Supplier-direct partnership inquiry",
  body: "Please confirm your current supplier-direct and kit-assembly capabilities.",
  factsUsedSourceUrls: [SOURCE_URL],
  expiresAt: FUTURE,
};

beforeEach(() => {
  seed();
});

describe("supplier outreach approval policy", () => {
  it("never claims send, catalog mutation, or a qualified delivery connector", () => {
    expect(supplierOutreachApprovalPolicy).toMatchObject({
      requiresValidatedSourcingRun: true,
      requiresVerifiedOutcomeReceipt: true,
      requiresHumanApprover: true,
      qualifiedDeliveryConnectorAvailable: false,
      acceptsSentDeliveryResults: false,
      sendsMessage: false,
      createsSupplierRelationship: false,
      modifiesCatalog: false,
    });
  });
});

describe("supplier outreach approval fail-closed gates", () => {
  it("refuses operators, clients, and demo sessions before any write", async () => {
    await expect(createSupplierOutreachApproval(actor({ role: "operator" }), RUN_ID, APPROVAL_INPUT)).rejects.toThrow(
      AuthzError,
    );
    await expect(
      createSupplierOutreachApproval(actor({ role: "client_admin" }), RUN_ID, APPROVAL_INPUT),
    ).rejects.toThrow(AuthzError);
    await expect(listSupplierOutreachApprovals(actor({ role: "operator" }), RUN_ID)).rejects.toThrow(AuthzError);
    await expect(createSupplierOutreachApproval(actor({ source: "demo" }), RUN_ID, APPROVAL_INPUT)).rejects.toThrow(
      /persistent Supabase/,
    );
    expect(db?.inserts).toEqual([]);
  });

  it("requires a verified run and a passing Outcome Receipt", async () => {
    seed({ runStatus: "running" });
    await expect(createSupplierOutreachApproval(actor(), RUN_ID, APPROVAL_INPUT)).rejects.toThrow(
      /verified sourcing run/,
    );

    seed({ receipt: { verification_status: "failed", definition_of_done_met: true } });
    await expect(createSupplierOutreachApproval(actor(), RUN_ID, APPROVAL_INPUT)).rejects.toThrow(
      /passing Outcome Receipt/,
    );

    seed({ receipt: { verification_status: "passed", definition_of_done_met: false } });
    await expect(createSupplierOutreachApproval(actor(), RUN_ID, APPROVAL_INPUT)).rejects.toThrow(
      /passing Outcome Receipt/,
    );

    seed({ receipt: null });
    await expect(createSupplierOutreachApproval(actor(), RUN_ID, APPROVAL_INPUT)).rejects.toThrow(
      /passing Outcome Receipt/,
    );
    expect(db?.inserts).toEqual([]);
  });

  it("refuses a missing packet, a tampered packet hash, and a failing hard gate", async () => {
    seed({ packetPayload: null });
    await expect(createSupplierOutreachApproval(actor(), RUN_ID, APPROVAL_INPUT)).rejects.toThrow(
      /packet is required/,
    );

    seed({ packetHash: "d".repeat(64) });
    await expect(createSupplierOutreachApproval(actor(), RUN_ID, APPROVAL_INPUT)).rejects.toThrow(
      /does not match the hash recomputed/,
    );

    seed({ validationPayload: validation(false) });
    await expect(createSupplierOutreachApproval(actor(), RUN_ID, APPROVAL_INPUT)).rejects.toThrow(
      /hard gate is failing/,
    );
    expect(db?.inserts).toEqual([]);
  });

  it("refuses inexact identity, unsupported fulfillment, and a candidate that is not ready", async () => {
    seed({
      packetPayload: packet({
        supplierIdentity: {
          ...packet().candidates[0].supplierIdentity,
          status: "partial",
        },
      }),
    });
    await expect(createSupplierOutreachApproval(actor(), RUN_ID, APPROVAL_INPUT)).rejects.toThrow(
      /exact supplier identity and exact product fit/,
    );

    seed({
      packetPayload: packet({
        fulfillment: {
          ...packet().candidates[0].fulfillment,
          supplierDirect: finding(),
          partnerFulfilled: finding(),
        },
      }),
    });
    await expect(createSupplierOutreachApproval(actor(), RUN_ID, APPROVAL_INPUT)).rejects.toThrow(
      /supplier-direct or partner-fulfilled/,
    );

    seed({ packetPayload: packet({ status: "needs-review" }) });
    await expect(createSupplierOutreachApproval(actor(), RUN_ID, APPROVAL_INPUT)).rejects.toThrow(
      /passed sourcing classification/,
    );

    seed({
      packetPayload: packet({
        outreachDraft: {
          status: "not-prepared",
          channel: null,
          destination: null,
          subject: null,
          body: null,
          factsUsedSourceUrls: [],
          sent: false,
          sentAt: null,
        },
      }),
    });
    await expect(createSupplierOutreachApproval(actor(), RUN_ID, APPROVAL_INPUT)).rejects.toThrow(
      /no prepared outreach draft/,
    );
  });

  it("binds destination and facts to the frozen packet and refuses expired or unbound approvals", async () => {
    await expect(
      createSupplierOutreachApproval(actor(), RUN_ID, {
        ...APPROVAL_INPUT,
        destination: "other@example.com",
      }),
    ).rejects.toThrow(/public contact channel/);

    await expect(
      createSupplierOutreachApproval(actor(), RUN_ID, {
        ...APPROVAL_INPUT,
        factsUsedSourceUrls: ["http://supplier.example/products/grounded"],
      }),
    ).rejects.toThrow(/plain public HTTPS URLs/);

    await expect(
      createSupplierOutreachApproval(actor(), RUN_ID, {
        ...APPROVAL_INPUT,
        factsUsedSourceUrls: ["https://unrelated.example/page"],
      }),
    ).rejects.toThrow(/not bound to the reviewed candidate packet/);

    await expect(
      createSupplierOutreachApproval(actor(), RUN_ID, {
        ...APPROVAL_INPUT,
        expiresAt: "2000-01-01T00:00:00.000Z",
      }),
    ).rejects.toThrow(/expire in the future/);
    expect(db?.inserts).toEqual([]);
  });

  it("records a human approval artifact without sending mail", async () => {
    const approved = await createSupplierOutreachApproval(actor(), RUN_ID, APPROVAL_INPUT);
    expect(approved.actionClass).toBe("external_execution");
    expect(approved.destination).toBe(DESTINATION);
    expect(approved.approvedBy).toBe(actor().id);
    expect(supplierOutreachApprovalPolicy.sendsMessage).toBe(false);

    const stored = db?.inserts.find((entry) => entry.table === "evidence_artifacts")?.rows[0];
    expect(stored).toMatchObject({
      organization_id: ORG,
      run_id: RUN_ID,
      kind: "communication",
      created_by: actor().id,
    });
    expect(stored?.content_hash).toBe(hashSupplierOutreachApproval(approved));
    expect(stored?.payload).toMatchObject({ schemaVersion: "supplier-outreach-approval/v1", candidateId: CANDIDATE_ID });

    const listed = await listSupplierOutreachApprovals(actor(), RUN_ID, CANDIDATE_ID);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.destination).toBe(DESTINATION);
    expect(listed[0]?.artifactId).toBeTruthy();
  });

  it("fails closed when a stored approval hash no longer matches its payload", async () => {
    await createSupplierOutreachApproval(actor(), RUN_ID, APPROVAL_INPUT);
    const row = db?.tables.evidence_artifacts.find(
      (item) =>
        item.payload &&
        typeof item.payload === "object" &&
        !Array.isArray(item.payload) &&
        (item.payload as { schemaVersion?: string }).schemaVersion === "supplier-outreach-approval/v1",
    );
    expect(row).toBeTruthy();
    if (row) row.content_hash = "e".repeat(64);
    await expect(listSupplierOutreachApprovals(actor(), RUN_ID)).rejects.toThrow(/does not match the hash recomputed/);
  });
});
