/** update-as-one.mjs 的最小类型镜像（供 test/ 直接 import；不参与构建）。 */
export function rootEntriesToMirror(repo: string): string[];
export function scratchFilesOf(dir: string): string[];
export function mirrorInstalled(
  repo: string,
  installed: string,
  deps?: { mirror?: (src: string, dest: string) => void; log?: (s: string) => void },
): string[];
export function scratchResidueCheck(
  installed: string,
  deps?: { say?: (s: string) => void; failed?: () => void },
): boolean;
