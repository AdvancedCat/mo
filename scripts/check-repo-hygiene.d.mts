export function validateCommitHeader(header: string): string[];
export function validateCommitMessage(message: string): string[];
export function isForbiddenTrackedPath(relPath: string): boolean;
export function findLocalAbsolutePaths(
  value: unknown,
  jsonPath?: string,
): Array<{ path: string; match: string }>;
