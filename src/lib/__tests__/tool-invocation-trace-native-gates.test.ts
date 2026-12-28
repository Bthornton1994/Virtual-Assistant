import { describe, expect, it } from "vitest";
import {
  createExecutionContext,
  type AssignmentSnapshot,
  type DelegationSpecSnapshot,
  type ExecutionContext,
} from "@/lib/execution-context";
import {
  buildNativeToolTrace,
  recordNativePublicReadCycle,
} from "@/lib/tool-invocation-trace";

const HASH = "a".repeat(64);
const NOW = "2026-08-25T20:01:00Z";
const DONE = "2026-08-25T20:01:10Z";

function spec(overrides: Partial<DelegationSpecSnapshot> = {}): DelegationSpecSnapshot {
  return {
    specKey: "catalog-integrity-spec",
    specVersion: "delegation-spec/v1",
    actionClass: "prepare_only",
    allowedToolClasses: ["public_read", "artifact_read", "artifact_write"],
    forbiddenToolClasses: ["external_message_send", "sensitive_action", "credential_use"],
    requiresHumanApproval: false,
    mayOwnAuthoritativeState: false,
    ...overrides,
  };
}

function assignment(): AssignmentSnapshot {
  return {
    runId: "run-001",
    assignmentId: "assignment-001",
    capabilityKey: "public_web_retrieval",
    executorKey: "delegation-cloud-public-web-researcher-v1",
    inputArtifactRefs: [
      {
        artifactId: "input-001",
        schemaVersion: "catalog-input/v1",
        contentHash: HASH,
      },
    ],
    outputContract: {
      schemaVersion: "catalog-evidence-packet/v1",
      artifactKind: "candidate_evidence",
    },
    executorConfigurationSnapshot: {
      executorKey: "delegation-cloud-public-web-researcher-v1",
      executorKind: "agent",
      provider: "delegation-cloud",
      protocolVersion: "delegation-cloud-public-web-prepare/v1",
      modelId: null,
      configHash: null,
    },
    createdAt: "2026-08-25T20:00:00Z",
    deadline: "2026-08-25T21:00:00Z",
  };
}

function context(overrides: Partial<DelegationSpecSnapshot> = {}): ExecutionContext {
  const built = createExecutionContext(spec(overrides), assignment());
  expect(built.ok).toBe(true);
  if (!built.ok) throw new Error(built.failures.join("; "));
  return built.value;
}

describe("native public-read cycle gates", () => {
  it("records an allowed fetch when public_read is inside the envelope", () => {
    const current = context();
    const recorded = recordNativePublicReadCycle({
      context: current,
      invocationId: "invocation-001",
      toolKey: "public-https-fetch",
      invokedAt: NOW,
      completedAt: DONE,
      fetchResult: "fetched",
    });
    expect(recorded.ok).toBe(true);
    if (!recorded.ok) throw new Error(recorded.failures.join(" "));
    expect(recorded.value.invocation.status).toBe("allowed");
    expect(recorded.value.invocation.failureCode).toBeNull();
    expect(recorded.value.outcome).toEqual({ invocationId: "invocation-001", result: "fetched" });
  });

  it("records blocked_preflight when public_read is outside the envelope", () => {
    const current = context({
      allowedToolClasses: ["artifact_read", "artifact_write"],
      forbiddenToolClasses: ["public_read", "external_message_send", "sensitive_action", "credential_use"],
    });
    const recorded = recordNativePublicReadCycle({
      context: current,
      invocationId: "invocation-002",
      toolKey: "public-https-fetch",
      invokedAt: NOW,
      completedAt: DONE,
      fetchResult: "blocked_preflight",
    });
    expect(recorded.ok).toBe(true);
    if (!recorded.ok) throw new Error(recorded.failures.join(" "));
    expect(recorded.value.invocation.status).toBe("blocked");
    expect(recorded.value.invocation.failureCode).toBe("tool_class_not_authorized");
    expect(recorded.value.outcome.result).toBe("blocked_preflight");
  });

  it("refuses to label an unauthorized fetch as fetched or fetch_failed", () => {
    const current = context({
      allowedToolClasses: ["artifact_read", "artifact_write"],
      forbiddenToolClasses: ["public_read", "external_message_send", "sensitive_action", "credential_use"],
    });
    const fetched = recordNativePublicReadCycle({
      context: current,
      invocationId: "invocation-003",
      toolKey: "public-https-fetch",
      invokedAt: NOW,
      completedAt: DONE,
      fetchResult: "fetched",
    });
    expect(fetched.ok).toBe(false);
    expect(fetched.ok ? "" : fetched.failures.join(" ")).toMatch(/outside the execution context envelope/);

    const failed = recordNativePublicReadCycle({
      context: current,
      invocationId: "invocation-004",
      toolKey: "public-https-fetch",
      invokedAt: NOW,
      completedAt: DONE,
      fetchResult: "fetch_failed",
    });
    expect(failed.ok).toBe(false);
  });

  it("refuses to record blocked_preflight for an authorized public_read", () => {
    const current = context();
    const recorded = recordNativePublicReadCycle({
      context: current,
      invocationId: "invocation-005",
      toolKey: "public-https-fetch",
      invokedAt: NOW,
      completedAt: DONE,
      fetchResult: "blocked_preflight",
    });
    expect(recorded.ok).toBe(false);
    expect(recorded.ok ? "" : recorded.failures.join(" ")).toMatch(/cannot be recorded as blocked_preflight/);
  });
});

describe("native tool-trace assembly gates", () => {
  it("sets dcExecutedTools only when an allowed invocation is present", () => {
    const current = context();
    const fetched = recordNativePublicReadCycle({
      context: current,
      invocationId: "invocation-001",
      toolKey: "public-https-fetch",
      invokedAt: NOW,
      completedAt: DONE,
      fetchResult: "fetched",
    });
    expect(fetched.ok).toBe(true);
    if (!fetched.ok) throw new Error(fetched.failures.join(" "));

    const withTools = buildNativeToolTrace({
      assignmentId: current.assignmentId,
      envelopeHash: HASH,
      contextHash: current.contextHash,
      invocations: [fetched.value.invocation],
      outcomes: [fetched.value.outcome],
    });
    expect(withTools.productionClass).toBe("native_tool_execution");
    expect(withTools.dcExecutedTools).toBe(true);
    expect(withTools.externalAgentToolUse).toBe("not_applicable");

    const empty = buildNativeToolTrace({
      assignmentId: current.assignmentId,
      envelopeHash: HASH,
      contextHash: current.contextHash,
      invocations: [],
      outcomes: [],
    });
    expect(empty.dcExecutedTools).toBe(false);
    expect(empty.externalAgentToolUse).toBe("not_applicable");
  });

  it("does not treat a blocked invocation as Delegation Cloud tool execution", () => {
    const current = context({
      allowedToolClasses: ["artifact_read", "artifact_write"],
      forbiddenToolClasses: ["public_read", "external_message_send", "sensitive_action", "credential_use"],
    });
    const blocked = recordNativePublicReadCycle({
      context: current,
      invocationId: "invocation-006",
      toolKey: "public-https-fetch",
      invokedAt: NOW,
      completedAt: DONE,
      fetchResult: "blocked_preflight",
    });
    expect(blocked.ok).toBe(true);
    if (!blocked.ok) throw new Error(blocked.failures.join(" "));

    const trace = buildNativeToolTrace({
      assignmentId: current.assignmentId,
      envelopeHash: HASH,
      contextHash: current.contextHash,
      invocations: [blocked.value.invocation],
      outcomes: [blocked.value.outcome],
    });
    expect(trace.dcExecutedTools).toBe(false);
    expect(trace.invocations[0]?.status).toBe("blocked");
  });
});
