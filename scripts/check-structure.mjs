#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ALLOWLIST_PATH = path.join(ROOT_DIR, 'scripts', 'structure-debt-allowlist.json');
const MAX_LINES = 450;
const SCAN_ROOTS = ['packages', 'apps/desktop/src', 'mobile/src', 'services/cloud/src'];
const CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.mjs']);
const SKIP_DIRS = new Set([
  'node_modules',
  'dist',
  'target',
  '.git',
  'android',
  'ios',
  '.expo',
  'build',
  'out',
  'release',
]);

function normalizeRel(p) {
  return p.split(path.sep).join('/');
}

function isProductionSourceFile(relPath) {
  const base = path.basename(relPath);
  if (
    base.endsWith('.test.ts') ||
    base.endsWith('.test.tsx') ||
    base.endsWith('.spec.ts') ||
    base.endsWith('.d.ts')
  ) {
    return false;
  }
  return CODE_EXTENSIONS.has(path.extname(base));
}

function countLines(content) {
  if (!content) return 0;
  const lines = content.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines.length;
}

function collectSourceEntries(rootDir = ROOT_DIR) {
  const entries = [];
  for (const relRoot of SCAN_ROOTS) {
    const absRoot = path.join(rootDir, relRoot);
    if (!fs.existsSync(absRoot)) continue;
    const stack = [absRoot];
    while (stack.length > 0) {
      const dir = stack.pop();
      const dirents = fs.readdirSync(dir, { withFileTypes: true });
      dirents.sort((a, b) => a.name.localeCompare(b.name));
      for (const dirent of dirents) {
        if (SKIP_DIRS.has(dirent.name)) continue;
        const fullPath = path.join(dir, dirent.name);
        if (dirent.isDirectory()) {
          stack.push(fullPath);
        } else if (dirent.isFile()) {
          const relPath = normalizeRel(path.relative(rootDir, fullPath));
          if (!isProductionSourceFile(relPath)) continue;
          entries.push({ relPath, content: fs.readFileSync(fullPath, 'utf8') });
        }
      }
    }
  }
  entries.sort((a, b) => a.relPath.localeCompare(b.relPath));
  return entries;
}

function extractImportSpecifiers(content) {
  const specs = [];
  const patterns = [
    /(?:^|\n)\s*(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
  ];
  for (const re of patterns) {
    for (const match of content.matchAll(re)) {
      if (match[1]) specs.push(match[1]);
    }
  }
  return specs;
}

const FORBIDDEN_SPECIFIERS = [
  /^@fugue\/(?:core|orchestrator|tools|providers|bridges|knowledge|trace)(?:\/|$)/,
  /(?:\.\.\/)+packages\/(?!protocol(?:\/|$)|client-core(?:\/|$))/,
];

function findCrossLayerImports(relPath, content) {
  if (!relPath.startsWith('apps/desktop/src/') && !relPath.startsWith('mobile/src/')) {
    return [];
  }
  const hits = [];
  for (const spec of extractImportSpecifiers(content)) {
    if (FORBIDDEN_SPECIFIERS.some((re) => re.test(spec))) {
      hits.push(spec);
    }
  }
  return hits;
}

function isForwardingStubScreen(relPath, content) {
  if (!/(?:^|\/)screens\/.+\.tsx$/.test(relPath)) return false;
  const nonEmpty = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('//') && !line.startsWith('/*') && !line.startsWith('*'));
  if (nonEmpty.length >= 15) return false;
  return /return\s*<\s*[A-Za-z0-9_]*Screen\b/.test(content);
}

function findUnguardedLegacyDomainLines(content) {
  const lines = content.split(/\r?\n/);
  const hits = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*(?:\/\/|\/\*|\*)/.test(line)) continue;
    if (/['"]https?:\/\/cloud\.fugue\.app\b/.test(line)) {
      if (!/\b(?:LEGACY_PLACEHOLDER|PLACEHOLDER_CLOUD_SERVER_URL)\b/.test(line)) {
        hits.push(i + 1);
      }
    }
  }
  return hits;
}

function evaluateEntries(entries, allowlist) {
  const maxLinesMap = allowlist?.maxLines ?? {};
  const knownStubs = new Set(allowlist?.knownStubs ?? []);
  const knownLegacyRefs = new Set(allowlist?.knownLegacyDomainRefs ?? []);
  const limit = allowlist?.maxLineLimit ?? MAX_LINES;

  const violations = [];
  const shrinkCandidates = [];
  let godFileCount = 0;

  for (const { relPath, content } of entries) {
    const lineCount = countLines(content);
    const allowedBudget = maxLinesMap[relPath];

    if (lineCount > limit) {
      godFileCount += 1;
      if (allowedBudget === undefined) {
        violations.push({
          rule: 'NEW_GOD_FILE',
          relPath,
          detail: `${lineCount} lines exceeds limit of ${limit} (must be split before merge)`,
        });
      } else if (lineCount > allowedBudget) {
        violations.push({
          rule: 'DEBT_REGRESSION',
          relPath,
          detail: `grew from allowlisted ${allowedBudget} lines to ${lineCount} lines`,
        });
      }
    } else if (allowedBudget !== undefined) {
      shrinkCandidates.push(`${relPath} (${lineCount} <= ${limit})`);
    }

    for (const spec of findCrossLayerImports(relPath, content)) {
      violations.push({
        rule: 'CROSS_LAYER_IMPORT',
        relPath,
        detail: `forbidden import '${spec}' (clients must only depend on @fugue/protocol or @fugue/client-core)`,
      });
    }

    if (isForwardingStubScreen(relPath, content) && !knownStubs.has(relPath)) {
      violations.push({
        rule: 'STUB_SCREEN',
        relPath,
        detail: 'thin forwarding stub screen detected (< 15 lines delegating to another *Screen)',
      });
    }

    const legacyLines = findUnguardedLegacyDomainLines(content);
    if (legacyLines.length > 0 && !knownLegacyRefs.has(relPath)) {
      violations.push({
        rule: 'UNGUARDED_LEGACY_URL',
        relPath,
        detail: `unguarded 'cloud.fugue.app' literal at line(s) ${legacyLines.join(', ')}`,
      });
    }
  }

  return {
    totalFiles: entries.length,
    godFileCount,
    allowlistCount: Object.keys(maxLinesMap).length,
    shrinkCandidates,
    violations,
  };
}

function buildAllowlist(entries) {
  const maxLines = {};
  const knownStubs = [];
  const knownLegacyDomainRefs = [];

  for (const { relPath, content } of entries) {
    const lineCount = countLines(content);
    if (lineCount > MAX_LINES) {
      maxLines[relPath] = lineCount;
    }
    if (isForwardingStubScreen(relPath, content)) {
      knownStubs.push(relPath);
    }
    if (findUnguardedLegacyDomainLines(content).length > 0) {
      knownLegacyDomainRefs.push(relPath);
    }
  }

  return {
    maxLineLimit: MAX_LINES,
    generatedAt: new Date().toISOString().slice(0, 10),
    maxLines,
    knownStubs,
    knownLegacyDomainRefs,
  };
}

function runSelfTest() {
  const emptyAllowlist = {
    maxLineLimit: MAX_LINES,
    maxLines: { 'packages/core/src/legacy.ts': 500 },
    knownStubs: [],
    knownLegacyDomainRefs: [],
  };

  const makeLines = (n) => Array.from({ length: n }, (_, i) => `export const x${i} = ${i};`).join('\n') + '\n';

  const godCheck = evaluateEntries([{ relPath: 'packages/core/src/new-bloated.ts', content: makeLines(460) }], emptyAllowlist);
  assert.equal(godCheck.violations[0]?.rule, 'NEW_GOD_FILE');

  const regCheck = evaluateEntries([{ relPath: 'packages/core/src/legacy.ts', content: makeLines(501) }], emptyAllowlist);
  assert.equal(regCheck.violations[0]?.rule, 'DEBT_REGRESSION');

  const importCheck = evaluateEntries(
    [{ relPath: 'apps/desktop/src/App.tsx', content: "import { x } from '@fugue/orchestrator';\n" }],
    emptyAllowlist,
  );
  assert.equal(importCheck.violations[0]?.rule, 'CROSS_LAYER_IMPORT');

  const relImportCheck = evaluateEntries(
    [{ relPath: 'mobile/src/App.tsx', content: "import { k } from '../../packages/core/src/kernel';\n" }],
    emptyAllowlist,
  );
  assert.equal(relImportCheck.violations[0]?.rule, 'CROSS_LAYER_IMPORT');

  const stubCheck = evaluateEntries(
    [
      {
        relPath: 'mobile/src/screens/settings/StubScreen.tsx',
        content: "import { OtherScreen } from './Other';\nexport function StubScreen() {\n  return <OtherScreen />;\n}\n",
      },
    ],
    emptyAllowlist,
  );
  assert.equal(stubCheck.violations[0]?.rule, 'STUB_SCREEN');

  const urlCheck = evaluateEntries(
    [{ relPath: 'apps/desktop/src/services/foo.ts', content: "const u = 'https://cloud.fugue.app';\n" }],
    emptyAllowlist,
  );
  assert.equal(urlCheck.violations[0]?.rule, 'UNGUARDED_LEGACY_URL');

  const okCheck = evaluateEntries(
    [
      {
        relPath: 'apps/desktop/src/components/GoodPane.tsx',
        content: "import { parseMarkdown } from '@fugue/client-core';\nexport const ok = () => parseMarkdown('hi');\n",
      },
    ],
    emptyAllowlist,
  );
  assert.equal(okCheck.violations.length, 0);

  console.log('[structure][SELF-TEST][PASS] All 7 structural ratchet & boundary assertions passed.');
}

function main() {
  const args = new Set(process.argv.slice(2));
  if (args.has('--self-test')) {
    runSelfTest();
    return;
  }

  const entries = collectSourceEntries(ROOT_DIR);

  if (args.has('--write-allowlist')) {
    const allowlist = buildAllowlist(entries);
    fs.writeFileSync(ALLOWLIST_PATH, `${JSON.stringify(allowlist, null, 2)}\n`, 'utf8');
    console.log(
      `[structure] Wrote allowlist: ${Object.keys(allowlist.maxLines).length} oversized files (> ${MAX_LINES}L), ${allowlist.knownStubs.length} stub screen(s), ${allowlist.knownLegacyDomainRefs.length} unguarded legacy ref(s).`,
    );
    return;
  }

  if (!fs.existsSync(ALLOWLIST_PATH)) {
    console.error(`[structure][FAIL] Missing allowlist at ${normalizeRel(path.relative(ROOT_DIR, ALLOWLIST_PATH))}`);
    process.exit(1);
  }

  const allowlist = JSON.parse(fs.readFileSync(ALLOWLIST_PATH, 'utf8'));
  const result = evaluateEntries(entries, allowlist);

  if (result.violations.length > 0) {
    console.error(`[structure][FAIL] ${result.violations.length} structural violation(s) found:`);
    for (const v of result.violations) {
      console.error(`  - [${v.rule}] ${v.relPath}: ${v.detail}`);
    }
    process.exit(1);
  }

  console.log(
    `[structure][PASS] Scanned ${result.totalFiles} production files (limit ${MAX_LINES}L): 0 new violations (${result.godFileCount} tracked legacy files in ratchet allowlist).`,
  );
  if (result.shrinkCandidates.length > 0) {
    console.log(`[structure] Eligible to remove from allowlist (${result.shrinkCandidates.length}):`);
    for (const item of result.shrinkCandidates) {
      console.log(`  - ${item}`);
    }
  }
}

main();
