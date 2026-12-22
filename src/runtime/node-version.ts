import { writeSync } from "node:fs";

export const SUPPORTED_NODE_VERSION_RANGE = "^24.24.0";

export function isSupportedNodeVersion(version: string): boolean {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(version);
  if (!match) return false;

  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (![major, minor, patch].every(Number.isSafeInteger)) return false;

  return major === 24 && minor >= 24;
}

export function assertSupportedNodeVersion(
  version = process.versions.node,
): void {
  if (isSupportedNodeVersion(version)) return;

  throw new Error(
    `Unsupported Node.js version ${version}. Use a stable release satisfying ${SUPPORTED_NODE_VERSION_RANGE}.`,
  );
}

try {
  assertSupportedNodeVersion();
} catch (error) {
  const message =
    error instanceof Error
      ? error.message
      : "Unsupported Node.js version. Select a supported stable release.";
  try {
    writeSync(2, `${message}\n`);
  } finally {
    process.exit(1);
  }
}
