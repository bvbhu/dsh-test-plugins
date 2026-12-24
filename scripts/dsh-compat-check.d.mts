// scripts/dsh-compat-check.mjs 的类型声明（脚本本体是 ESM JS，测试按此导入）。
export declare function parseVersion(s: string): { major: number; minor: number; patch: number; pre: string[] | null };
export declare function cmpVersion(aStr: string, bStr: string): number;
export declare function satisfies(version: string, range: string): boolean;
export declare function lowerBoundOf(range: string): string;
export declare function parseGuideSections(readme: string): { version: string; items: { item: string; summary: string }[] }[];
export declare function guideVersionsInScope(sections: { version: string }[], lowerBound: string, target: string): string[];
export declare function extractIdentifiers(text: string): string[];
export declare function collectSourceMatches(identifiers: string[], repoRoot: string): Map<string, { file: string; line: number }[]>;
