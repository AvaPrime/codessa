/**
 * A-003 admission gate plus A-004 non-promotion records.
 * MemoryManager.store remains a map write. Decision records are not memory.
 *
 * G-001 — Canonical governed transition boundary
 * -----------------------------------------------
 * The governed state transition is: admitToStore writing a promoted record
 * into the memory store (MemoryManager.store) after admit() returns PROMOTE.
 *
 * Exact authorized production path:
 *   runGoverned → handleRequest → runSlice → admitToStore(store, request, permit)
 *   where permit was issued for that runSlice invocation.
 *
 * admit() alone does not transition. REJECT/QUARANTINE decision records are
 * not MemoryManager promotion. A PROMOTE decision without a valid permit
 * must not write promoted memory.
 *
 * Alternate production paths (executeTask, storeMemory) must not call
 * admitToStore with a permit and must not independently cause this transition.
 */

export type AdmissionOutcome = "PROMOTE" | "REJECT" | "QUARANTINE";

export interface MemoryCandidate {
  candidate_id: string;
  content: unknown;
  observation_refs: string[];
  source_refs: string[];
}

export interface GovernanceOutcome {
  decision_id: string;
  candidate_id: string;
  outcome: AdmissionOutcome;
}

export interface AdmissionRequest {
  candidate?: MemoryCandidate;
  outcome?: GovernanceOutcome;
  model_result?: unknown;
}

export interface AdmissionDecisionRecord {
  candidate_id: string;
  observation_refs: string[];
  source_refs: string[];
  outcome: "REJECT" | "QUARANTINE";
  decision_id: string;
  timestamp: string;
}

export interface AdmissionResult {
  promoted: boolean;
  reason: string;
  decision?: AdmissionDecisionRecord;
  record?: {
    id: string;
    type: string;
    content: unknown;
    timestamp: string;
    metadata: {
      observation_refs: string[];
      source_refs: string[];
      promotion_decision_id: string;
      candidate_id: string;
    };
  };
}

/**
 * Opaque permit required for admitToStore to write promoted memory.
 * Only objects returned by issueGovernedTransitionPermit are valid.
 * Forged plain objects are rejected (WeakSet identity).
 */
export type GovernedTransitionPermit = {
  readonly __brand: "GovernedTransitionPermit";
};

const OUTCOMES = new Set(["PROMOTE", "REJECT", "QUARANTINE"]);
const decisions = new Map<string, AdmissionDecisionRecord>();
const governedPermits = new WeakSet<object>();

export function listAdmissionDecisions(): AdmissionDecisionRecord[] {
  return [...decisions.values()];
}

export function clearAdmissionDecisions(): void {
  decisions.clear();
}

/**
 * Issue a permit for the canonical governed transition (MemoryManager promotion).
 *
 * Production: only runtime/execution-slice.runSlice may call this.
 * Tests: use issueGovernedTransitionPermitForTests (same issuer; named for clarity).
 *
 * Importing and calling this from executeTask/storeMemory (or any other
 * production path) would be a G-001 regression — covered by boundary tests.
 */
export function issueGovernedTransitionPermit(): GovernedTransitionPermit {
  const permit = Object.freeze({ __brand: "GovernedTransitionPermit" as const });
  governedPermits.add(permit);
  return permit;
}

/** TEST_ONLY alias — same mechanics as issueGovernedTransitionPermit. */
export function issueGovernedTransitionPermitForTests(): GovernedTransitionPermit {
  return issueGovernedTransitionPermit();
}

export function isGovernedTransitionPermit(value: unknown): value is GovernedTransitionPermit {
  return typeof value === "object" && value !== null && governedPermits.has(value);
}

export function admit(request: AdmissionRequest | null | undefined): AdmissionResult {
  if (!request || !request.candidate || !request.candidate.candidate_id) {
    return { promoted: false, reason: "missing candidate" };
  }
  const observations = request.candidate.observation_refs;
  if (!Array.isArray(observations) || observations.length === 0 || observations.some((ref) => !ref)) {
    return { promoted: false, reason: "missing observation" };
  }
  const sources = request.candidate.source_refs;
  if (!Array.isArray(sources) || sources.length === 0 || sources.some((ref) => !ref)) {
    return { promoted: false, reason: "missing source" };
  }
  const outcome = request.outcome;
  if (!outcome || !outcome.decision_id || !OUTCOMES.has(outcome.outcome)) {
    return { promoted: false, reason: "missing or forged outcome" };
  }
  if (outcome.candidate_id !== request.candidate.candidate_id) {
    return { promoted: false, reason: "outcome does not name candidate" };
  }
  if (outcome.outcome === "PROMOTE") {
    return {
      promoted: true,
      reason: "PROMOTE",
      record: {
        id: outcome.decision_id,
        type: "promoted_memory",
        content: request.candidate.content,
        timestamp: new Date().toISOString(),
        metadata: {
          observation_refs: [...observations],
          source_refs: [...sources],
          promotion_decision_id: outcome.decision_id,
          candidate_id: request.candidate.candidate_id,
        },
      },
    };
  }
  const decision: AdmissionDecisionRecord = {
    candidate_id: request.candidate.candidate_id,
    observation_refs: [...observations],
    source_refs: [...sources],
    outcome: outcome.outcome,
    decision_id: outcome.decision_id,
    timestamp: new Date().toISOString(),
  };
  decisions.set(decision.decision_id, decision);
  return { promoted: false, reason: outcome.outcome, decision };
}

/**
 * G-001 canonical transition function.
 *
 * Writes promoted memory only when:
 * 1. admit() accepts PROMOTE, and
 * 2. a valid GovernedTransitionPermit is supplied (issued for the governed path).
 *
 * Without a valid permit, PROMOTE does not write and promoted is false.
 * REJECT/QUARANTINE still record non-promotion decisions without a permit.
 */
export async function admitToStore(
  store: { store(data: any): Promise<void> },
  request: AdmissionRequest | null | undefined,
  permit?: GovernedTransitionPermit | null,
): Promise<AdmissionResult> {
  const result = admit(request);
  if (result.promoted && result.record) {
    if (!isGovernedTransitionPermit(permit)) {
      return {
        promoted: false,
        reason: "canonical governed transition permit required",
      };
    }
    await store.store(result.record);
  }
  return result;
}
