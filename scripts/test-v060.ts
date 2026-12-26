import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { APP_VERSION } from '../src/version';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const CLI_BIN = path.join(ROOT_DIR, 'packages', 'cli', 'bin', 'ctxslice.mjs');
const MCP_BIN = path.join(ROOT_DIR, 'packages', 'cli', 'bin', 'ctxslice-mcp.mjs');

test('v0.6.5 Version strings are synchronized to 0.6.5', () => {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  const cliPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'packages', 'cli', 'package.json'), 'utf8'));
  assert.equal(rootPkg.version, '0.6.5');
  assert.equal(cliPkg.version, '0.6.5');
  assert.equal(APP_VERSION, 'v0.6.5');

  const cliVersion = execFileSync(process.execPath, [CLI_BIN, '--version'], { encoding: 'utf8' }).trim();
  const mcpVersion = execFileSync(process.execPath, [MCP_BIN, '--version'], { encoding: 'utf8' }).trim();
  assert.equal(cliVersion, 'ctxslice v0.6.5');
  assert.equal(mcpVersion, 'ctxslice-mcp v0.6.5');
});

test('v0.6.0 MCP get_context_slice schema contains natural language query guidance and retry directives', () => {
  const mcpCode = fs.readFileSync(MCP_BIN, 'utf8');

  // Verify natural language semantic intent analysis & keyword extraction
  assert.ok(
    mcpCode.includes('When handling natural language queries, the calling AI Agent (e.g. Claude) must first analyze semantic intent and extract relevant code identifiers'),
    'MCP schema must guide agent to analyze semantic intent and extract code identifiers'
  );

  // Verify non-English query translation guidance (v0.6.5 two-step: translate → split identifiers → combine)
  assert.ok(
    mcpCode.includes('FOR NON-ENGLISH QUERIES (TWO-STEP MANDATORY): (1) Translate the technical intent into pure English'),
    'MCP schema must instruct translating non-English queries to pure English first'
  );
  assert.ok(
    mcpCode.includes('NEVER send a native-only phrase') && mcpCode.includes('dependency graph view'),
    'MCP schema must forbid native-only queries and include a translate-split example'
  );

  // Verify mandatory query instructions for AI agents
  assert.ok(
    mcpCode.includes('DO NOT OMIT THIS PARAMETER'),
    'MCP schema must instruct agents not to omit the query parameter'
  );

  // Verify recommended hybrid query format "Language + Intent + Keywords"
  assert.ok(
    mcpCode.includes('RECOMMENDED QUERY FORMAT: Use a hybrid "Language + Intent + Keywords" format'),
    'MCP schema must recommend Language + Intent + Keywords hybrid format'
  );

  // Verify adaptive retry guidance when focal_complete != "true"
  assert.ok(
    mcpCode.includes('ADAPTIVE RETRY: If search results are sub-optimal (e.g. focal_complete != "true", key symbols missing, or empty matches), the Agent MUST autonomously retry'),
    'MCP schema must instruct agent to adaptively retry with alternative keyword variations'
  );
});

test('v0.6.5 pure-native query hardening: identifier priority (A) + doc-dominant warning (C)', () => {
  const mcpCode = fs.readFileSync(MCP_BIN, 'utf8');

  // Scheme A: pure-native-script query detector must exist in the shared source
  assert.ok(
    mcpCode.includes('function isPureNativeScriptQuery'),
    'MCP binary must include pure-native-script query detector'
  );

  // Scheme A: stage-2 sort must demote doc/data files for pure-native queries
  assert.ok(
    mcpCode.includes('pureNativeRank'),
    'MCP binary stage-2 sort must demote docs for pure-native queries (identifier priority)'
  );

  // Scheme C: doc-dominant warning with subPath scoping suggestion
  assert.ok(
    mcpCode.includes('[Doc-Dominated]'),
    'MCP binary must emit a Doc-Dominated warning note'
  );
  assert.ok(
    mcpCode.includes('retry with English symbol/file-name identifiers and narrow the scope via subPath'),
    'Doc-Dominated warning must suggest English identifiers + subPath scoping'
  );
});

test('v0.6.5 pure-native fixture: source code outranks docs for a Chinese feature query', () => {
  const fixtureDir = path.join(ROOT_DIR, 'scripts', 'fixtures', 'pure-native-fixture');
  const out = execFileSync(process.execPath, [CLI_BIN, '依賴圖', '--root', fixtureDir], { encoding: 'utf8' });
  const srcIdx = out.indexOf('src/deps-graph.ts');
  const docIdx = out.indexOf('README.md');
  assert.ok(srcIdx !== -1, 'fixture source file must appear in the slice');
  assert.ok(
    docIdx === -1 || srcIdx < docIdx,
    'for a pure native-language query, source code must rank above documentation'
  );
  assert.ok(
    out.includes('<focal symbol="buildGraph"') || out.includes('buildGraph'),
    'the buildGraph implementation must surface for the 依賴圖 query'
  );
});
