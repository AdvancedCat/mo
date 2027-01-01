export interface CheckResult {
  id: string;
  label: string;
  command: string;
  required: boolean;
  status: "pass" | "fail" | "skip";
  exitCode: number | null;
  summary: string;
}

export interface DiffScope {
  files: number;
  insertions: number;
  deletions: number;
  coreFiles: string[];
  changedPaths: string[];
  loopLines: number;
}

export interface VerifyReport {
  verdict: "PASS" | "PASS+NOTES" | "FAIL" | "INCOMPLETE";
  certifiable: boolean;
  headSha: string;
  baseRef: string;
  branch: string;
  dirtyWorktree: boolean;
  scope: DiffScope;
  checks: CheckResult[];
  notes: string[];
}

export declare const NARROW_PR_THRESHOLDS: {
  maxChangedFiles: number;
  maxChangedLines: number;
  coreLoopLineTripwire: number;
};

export declare function parseVitestSummary(output: string): {
  testFilesLine: string | null;
  testsLine: string | null;
};

export declare function parseDiffNumstat(numstatText: string): Omit<DiffScope, "loopLines">;

export declare function computeVerdict(input: {
  checks: Array<{ id: string; status: "pass" | "fail" | "skip"; required: boolean; summary: string }>;
  scope: { files: number; insertions: number; deletions: number; coreFiles: string[]; loopLines: number };
  dirtyWorktree: boolean;
}): {
  verdict: "PASS" | "PASS+NOTES" | "FAIL" | "INCOMPLETE";
  notes: string[];
  certifiable: boolean;
};

export declare function formatMarkdownReport(report: VerifyReport): string;

export declare function runVerification(
  repoRoot: string,
  opts?: { baseRef?: string; skipTests?: boolean },
): VerifyReport;
