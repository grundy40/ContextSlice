import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { APP_VERSION } from '../src/version';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const CLI_BIN = path.join(ROOT_DIR, 'packages', 'cli', 'bin', 'ctxslice.mjs');
const MCP_BIN = path.join(ROOT_DIR, 'packages', 'cli', 'bin', 'ctxslice-mcp.mjs');

test('v0.6.4 Version strings are synchronized to 0.6.4', () => {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  const cliPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'packages', 'cli', 'package.json'), 'utf8'));
  assert.equal(rootPkg.version, '0.6.4');
  assert.equal(cliPkg.version, '0.6.4');
  assert.equal(APP_VERSION, 'v0.6.4');

  const cliVersion = execFileSync(process.execPath, [CLI_BIN, '--version'], { encoding: 'utf8' }).trim();
  const mcpVersion = execFileSync(process.execPath, [MCP_BIN, '--version'], { encoding: 'utf8' }).trim();
  assert.equal(cliVersion, 'ctxslice v0.6.4');
  assert.equal(mcpVersion, 'ctxslice-mcp v0.6.4');
});

test('v0.6.0 MCP get_context_slice schema contains natural language query guidance and retry directives', () => {
  const mcpCode = fs.readFileSync(MCP_BIN, 'utf8');

  // Verify natural language semantic intent analysis & keyword extraction
  assert.ok(
    mcpCode.includes('When handling natural language queries, the calling AI Agent (e.g. Claude) must first analyze semantic intent and extract relevant code identifiers'),
    'MCP schema must guide agent to analyze semantic intent and extract code identifiers'
  );

  // Verify non-English query translation guidance
  assert.ok(
    mcpCode.includes('FOR NON-ENGLISH QUERIES: Translate the prompt into English first, then extract programming keywords'),
    'MCP schema must instruct translating non-English queries to English programming keywords'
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
