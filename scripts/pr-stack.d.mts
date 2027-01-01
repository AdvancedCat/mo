export interface VerifierStatus {
  status: "FRESH" | "STALE" | "MISSING";
  verdict: "PASS" | "PASS+NOTES" | "FAIL" | null;
  recordedSha: string | null;
}

export interface CheckSummary {
  passed: string[];
  pending: string[];
  failed: string[];
  advisoryFailed: string[];
}

export interface PRNode {
  number: number;
  title?: string;
  url?: string;
  isDraft?: boolean;
  baseRefName: string;
  headRefName: string;
  headRefOid?: string;
  mergeable?: string;
  reviewDecision?: string;
  body?: string;
  comments?: Array<{ body?: string }>;
  statusCheckRollup?: Array<Record<string, unknown>>;
}

export interface PRReadiness {
  ready: boolean;
  blockers: string[];
  warnings: string[];
  checks: CheckSummary;
  verifier: VerifierStatus;
}

export declare function parseVerifierVerdict(
  texts: string[],
  expectedHeadSha: string,
): VerifierStatus;

export declare function summarizeChecks(
  rollup?: Array<Record<string, unknown>>,
  opts?: { strictMacos?: boolean },
): CheckSummary;

export declare function buildPRStacks(
  prs: PRNode[],
  defaultBranch?: string,
): { stacks: PRNode[][]; orphans: PRNode[] };

export declare function evaluatePRReadiness(
  pr: PRNode,
  opts?: { allowNotes?: boolean; strictMacos?: boolean },
): PRReadiness;

export declare function resolveGhBin(env?: NodeJS.ProcessEnv): string;

export declare function formatGhError(err: unknown, ghBin?: string): string;

export declare function planBottomUpMerge(
  stackChain: PRNode[],
  opts?: { allowNotes?: boolean; strictMacos?: boolean },
): {
  landable: Array<{ pr: PRNode; evaluation: PRReadiness }>;
  blockedAt: { pr: PRNode; evaluation: PRReadiness } | null;
  skippedAbove: Array<{ pr: PRNode; evaluation: PRReadiness }>;
};
