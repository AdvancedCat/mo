export interface ArchViolation {
  rule: string;
  file: string;
  line: number;
  message: string;
  why: string;
  fix: string;
}

export interface ArchCheckResult {
  checkedFiles: number;
  violations: ArchViolation[];
  ok: boolean;
}

export declare const LAYER_DEPENDENCY_POLICY: Record<
  string,
  { allowed: string[]; why: string; fix: string }
>;

export declare function classifySrcPath(
  relPath: string,
): { layer: string; canonical: string } | null;

export declare function isTargetAllowed(
  targetCanonical: string,
  targetLayer: string,
  allowed: string[],
): boolean;

export declare function resolveRelativeImport(
  fromRelPath: string,
  specifier: string,
): string | null;

export declare function checkSourceFile(relPath: string, sourceText: string): ArchViolation[];

export declare function checkArchitecture(repoRoot: string): ArchCheckResult;
