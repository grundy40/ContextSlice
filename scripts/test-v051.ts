import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

import { APP_VERSION } from '../src/version';
import { parseWorkspaceFiles } from '../src/engine/astParser';
import { assembleDynamicContext, scoreNodeRelevance } from '../src/engine/contextAssembler';
import { IGNORED_IMPORT_DIRS } from '../src/engine/localImporter';
import {
  computeSaturatedTf,
  doesQueryWantResourceFiles,
  extractCodeAndStringChannels,
  isResourceOrCatalogFile,
  prefilterFilesByQuery,
} from '../src/engine/scoringUtils';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const EXPECTED_VERSION = APP_VERSION.replace(/^v/, '');
const EXPECTED_VERSION_RE = new RegExp(`version="${EXPECTED_VERSION.replace(/\./g, '\\.')}"`);
const CLI_BIN = path.join(ROOT_DIR, 'packages', 'cli', 'bin', 'ctxslice.mjs');
const MCP_BIN = path.join(ROOT_DIR, 'packages', 'cli', 'bin', 'ctxslice-mcp.mjs');

function createTempRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxslice-v051-'));
  for (const [relPath, content] of Object.entries(files)) {
    const abs = path.join(dir, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
  return dir;
}

function runCli(args: string[]): string {
  return execFileSync(process.execPath, [CLI_BIN, ...args], {
    cwd: ROOT_DIR,
    encoding: 'utf8',
    env: { ...process.env, CTXSLICE_DISABLE_WASM_FETCH: '1' },
  });
}

async function callMcpSession(
  requests: Array<{ id?: number; method: string; params?: Record<string, unknown> }>,
): Promise<Array<Record<string, any>>> {
  return await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MCP_BIN], {
      cwd: ROOT_DIR,
      env: { ...process.env, CTXSLICE_DISABLE_WASM_FETCH: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`MCP session timed out. stderr=${stderr}\nstdout=${stdout}`));
    }, 15000);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', () => {
      clearTimeout(timer);
      const responses = stdout
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      resolve(responses);
    });

    for (const req of requests) {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...req }) + '\n');
    }
    child.stdin.end();
  });
}

function buildLoginBenchmarkFiles(): Record<string, string> {
  const iconEntries = Array.from({ length: 45 }, (_, i) => {
    const n = String(i + 1).padStart(2, '0');
    return `  icon_login_badge_${n}: "icon_login_asset_variant_${n}",`;
  }).join('\n');

  return {
    'src/catalog/appleAssetCatalog.ts': [
      '// Static icon catalog table',
      'export const APPLE_ASSET_CATALOG: Record<string, string> = {',
      iconEntries,
      '};',
      '',
    ].join('\n'),
    'src/i18n/en.ts': [
      'export const EN_MESSAGES = {',
      ...Array.from({ length: 20 }, (_, i) => `  msg_${i}: "Please login to continue (${i})",`),
      '};',
    ].join('\n'),
    'src/auth/login.ts': [
      'import { issueSessionToken } from "./session";',
      '',
      'export interface LoginCredentials {',
      '  email: string;',
      '  passwordHash: string;',
      '}',
      '',
      'export async function login(creds: LoginCredentials): Promise<string> {',
      '  if (!creds.email || !creds.passwordHash) {',
      '    throw new Error("Invalid credentials");',
      '  }',
      '  return issueSessionToken(creds.email);',
      '}',
      '',
      'export async function handleLogin(email: string, passwordHash: string): Promise<string> {',
      '  return login({ email, passwordHash });',
      '}',
      '',
    ].join('\n'),
    'src/auth/session.ts': [
      'export function issueSessionToken(subject: string): string {',
      '  return `tok_${subject}`;',
      '}',
      '',
    ].join('\n'),
  };
}

test('TF saturation and code/string channel separation behave as designed', () => {
  assert.equal(computeSaturatedTf(0), 0);
  assert.equal(computeSaturatedTf(1), 1);
  assert.equal(computeSaturatedTf(2), 2);
  assert.equal(computeSaturatedTf(3), 3);
  assert.ok(computeSaturatedTf(4) > 3 && computeSaturatedTf(4) < 3.5);
  assert.ok(computeSaturatedTf(50) < 5.0);
  assert.ok(computeSaturatedTf(500) < 5.0);
  assert.ok(computeSaturatedTf(50) > computeSaturatedTf(4));

  const sample = [
    '// login comment',
    'export function verifyUser() {',
    '  const label = "icon_login_button";',
    '  return label;',
    '}',
  ].join('\n');
  const channels = extractCodeAndStringChannels(sample, false, 'src/demo.ts');
  assert.equal(channels.codeOnlyLower.includes('login'), false);
  assert.equal(channels.stringOnlyLower.includes('icon_login_button'), true);
  assert.equal(channels.commentOnlyLower.includes('login comment'), true);
});

test('Ranking precision: login.ts / handleLogin outranks stuffed appleAssetCatalog.ts in Web UI, CLI, and MCP', async () => {
  const repoFiles = buildLoginBenchmarkFiles();
  const rawList = Object.entries(repoFiles).map(([p, content]) => ({ path: p, content }));

  // 1. Web UI engine
  const workspace = parseWorkspaceFiles(rawList, { query: 'login' });
  const catalogNode = workspace.nodes.find((n) => n.filePath === 'src/catalog/appleAssetCatalog.ts');
  const loginFnNode = workspace.nodes.find((n) => n.filePath === 'src/auth/login.ts' && n.name === 'login');
  assert.ok(catalogNode, 'catalogNode should be parsed');
  assert.ok(loginFnNode, 'loginFnNode should be parsed');

  const catalogScore = scoreNodeRelevance(
    catalogNode,
    ['login'],
    workspace.nodes,
    { wantsDocs: false, wantsTests: false },
    'symbol',
    false,
  );
  const loginScore = scoreNodeRelevance(
    loginFnNode,
    ['login'],
    workspace.nodes,
    { wantsDocs: false, wantsTests: false },
    'symbol',
    false,
  );
  assert.ok(loginScore > catalogScore * 3, `Expected loginScore (${loginScore}) >> catalogScore (${catalogScore})`);

  const assembled = assembleDynamicContext({
    workspace,
    query: 'login',
    pinnedFocalIds: [],
    overrides: {},
    budgetTokens: 8000,
    maxHops: 1,
  });
  const extractFileXml = (xml: string, filePath: string): string => {
    const escaped = filePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const m = xml.match(new RegExp(`<file path="${escaped}"[^>]*>[\\s\\S]*?<\\/file>`));
    return m ? m[0] : '';
  };

  assert.match(extractFileXml(assembled.assembledPacket, 'src/auth/login.ts'), /<focal symbol="login"/);
  assert.doesNotMatch(extractFileXml(assembled.assembledPacket, 'src/catalog/appleAssetCatalog.ts'), /<focal/);

  // 2. CLI & MCP
  const tmpDir = createTempRepo(repoFiles);
  try {
    const cliOut = runCli(['login', '--root', tmpDir, '--budget', '6000']);
    assert.match(cliOut, new RegExp(`<context_slice[^>]*version="${EXPECTED_VERSION.replace(/\./g, '\\.')}"`));
    assert.match(extractFileXml(cliOut, 'src/auth/login.ts'), /<focal symbol="login"/);
    assert.doesNotMatch(extractFileXml(cliOut, 'src/catalog/appleAssetCatalog.ts'), /<focal/);

    const responses = await callMcpSession([
      {
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '1.0' } },
      },
      {
        id: 2,
        method: 'tools/call',
        params: {
          name: 'get_context_slice',
          arguments: { projectPath: tmpDir, query: 'login', budget: 6000 },
        },
      },
    ]);
    assert.equal(responses[0].result.serverInfo.version, EXPECTED_VERSION);
    const mcpXml: string = responses[1].result.content[0].text;
    assert.match(mcpXml, new RegExp(`<context_slice[^>]*version="${EXPECTED_VERSION.replace(/\./g, '\\.')}"`));
    assert.match(extractFileXml(mcpXml, 'src/auth/login.ts'), /<focal symbol="login"/);
    assert.doesNotMatch(extractFileXml(mcpXml, 'src/catalog/appleAssetCatalog.ts'), /<focal/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Conditional resource down-weighting only applies when query omits resource keywords', async () => {
  assert.equal(doesQueryWantResourceFiles('login'), false);
  assert.equal(doesQueryWantResourceFiles('asset icon_login'), true);
  assert.equal(doesQueryWantResourceFiles('appleAssetCatalog'), true);
  assert.equal(doesQueryWantResourceFiles('i18n login'), true);
  assert.equal(isResourceOrCatalogFile('src/catalog/appleAssetCatalog.ts'), true);
  assert.equal(isResourceOrCatalogFile('src/auth/login.ts'), false);

  const repoFiles = buildLoginBenchmarkFiles();
  const rawList = Object.entries(repoFiles).map(([p, content]) => ({ path: p, content }));
  const workspace = parseWorkspaceFiles(rawList, { query: 'asset icon_login' });
  const assembled = assembleDynamicContext({
    workspace,
    query: 'asset icon_login',
    pinnedFocalIds: [],
    overrides: {},
    budgetTokens: 8000,
    maxHops: 1,
  });
  assert.match(assembled.assembledPacket, /<file path="src\/catalog\/appleAssetCatalog\.ts"[^>]*>[\s\S]*?<focal/);

  const tmpDir = createTempRepo(repoFiles);
  try {
    const cliOut = runCli(['asset icon_login', '--root', tmpDir, '--budget', '6000']);
    assert.match(cliOut, /<file path="src\/catalog\/appleAssetCatalog\.ts"[^>]*>[\s\S]*?<focal/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Two-stage plaintext prefilter skips unrelated AST parsing, preserves 1-hop neighbors, and falls back on 0 hits', async () => {
  const repoFiles: Record<string, string> = {
    'src/auth/session.ts': [
      'import { signOpaqueToken } from "./tokenHelper";',
      '',
      'export function verifySession(raw: string): boolean {',
      '  return Boolean(signOpaqueToken(raw));',
      '}',
    ].join('\n'),
    'src/auth/tokenHelper.ts': [
      'export function signOpaqueToken(seed: string): string {',
      '  return `sig_${seed}`;',
      '}',
    ].join('\n'),
    'src/billing/invoice.ts': [
      'export function calculateInvoiceTotal(cents: number): number {',
      '  return Math.round(cents * 1.05);',
      '}',
    ].join('\n'),
    'src/ui/button.tsx': [
      'export function PrimaryButton({ label }: { label: string }) {',
      '  return `<button>${label}</button>`;',
      '}',
    ].join('\n'),
  };
  const rawList = Object.entries(repoFiles).map(([p, content]) => ({ path: p, content }));

  // Stage 1 prefilter unit check (camelCase query split before lowercasing)
  const pf = prefilterFilesByQuery(rawList, 'verifySession');
  assert.equal(pf.fallbackToAll, false);
  assert.deepEqual(
    pf.candidates.map((c) => c.path),
    ['src/auth/session.ts'],
  );

  // Stage 2 lazy AST + 1-hop neighbor resolution
  const ws = parseWorkspaceFiles(rawList, { query: 'verifySession' });
  assert.ok(ws.prefilterMeta);
  assert.equal(ws.prefilterMeta.totalFiles, 4);
  assert.equal(ws.prefilterMeta.prefilteredFiles, 1);
  assert.equal(ws.prefilterMeta.lazyParsedFiles, 2);
  assert.equal(ws.prefilterMeta.fallbackToAll, false);

  const parsedPaths = new Set(ws.nodes.map((n) => n.filePath));
  assert.equal(parsedPaths.has('src/auth/session.ts'), true);
  assert.equal(parsedPaths.has('src/auth/tokenHelper.ts'), true);
  assert.equal(parsedPaths.has('src/billing/invoice.ts'), false);
  assert.equal(parsedPaths.has('src/ui/button.tsx'), false);
  assert.ok(
    ws.edges.some((e) => e.sourceNodeId.includes('verifySession') && e.targetNodeId.includes('signOpaqueToken')),
    '1-hop edge to lazily parsed neighbor should exist',
  );

  // Zero-hit fallback guardrail
  const zeroHitWs = parseWorkspaceFiles(rawList, { query: 'zzzUnmatchedQux999' });
  assert.ok(zeroHitWs.prefilterMeta);
  assert.equal(zeroHitWs.prefilterMeta.fallbackToAll, true);
  assert.equal(zeroHitWs.prefilterMeta.lazyParsedFiles, 4);
  assert.equal(new Set(zeroHitWs.nodes.map((n) => n.filePath)).size, 4);

  // CLI & MCP graceful zero-match handling
  const tmpDir = createTempRepo(repoFiles);
  try {
    const cliZero = runCli(['zzzUnmatchedQux999', '--root', tmpDir, '--budget', '4000']);
    assert.match(cliZero, /mode="file_tree_zero_matches"/);
    assert.match(cliZero, EXPECTED_VERSION_RE);

    const responses = await callMcpSession([
      {
        id: 1,
        method: 'tools/call',
        params: {
          name: 'get_context_slice',
          arguments: { projectPath: tmpDir, query: 'zzzUnmatchedQux999', budget: 4000 },
        },
      },
    ]);
    const mcpXml: string = responses[0].result.content[0].text;
    assert.match(mcpXml, /mode="file_tree_zero_matches"/);
    assert.match(mcpXml, EXPECTED_VERSION_RE);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Expanded default ignore directories exclude deps, third_party, vendor, target, build, and cmake-build-* across Web, CLI, and MCP', async () => {
  const ignoredDirs = [
    'deps',
    'third_party',
    'vendor',
    'target',
    'build',
    'cmake-build-debug',
    'cmake-build-release',
  ];

  for (const dirName of ignoredDirs) {
    assert.equal(
      IGNORED_IMPORT_DIRS.test(`${dirName}/sample.cpp`),
      true,
      `IGNORED_IMPORT_DIRS should match ${dirName}`,
    );
  }

  const repoFiles: Record<string, string> = {
    'src/main.cpp': 'int computeRouteScore(int a) {\n  return a * 2;\n}\n',
  };
  for (const dirName of ignoredDirs) {
    repoFiles[`${dirName}/lib/ignored_code.cpp`] = `int ignored_${dirName.replace(/-/g, '_')}() { return 1; }\n`;
  }

  const tmpDir = createTempRepo(repoFiles);
  try {
    const cliTree = runCli(['--root', tmpDir, '--budget', '4000']);
    assert.match(cliTree, /total_files="1"/);
    assert.match(cliTree, /src\/main\.cpp/);
    for (const dirName of ignoredDirs) {
      assert.equal(cliTree.includes(`${dirName}/`), false, `CLI should ignore ${dirName}`);
    }

    const responses = await callMcpSession([
      {
        id: 1,
        method: 'tools/call',
        params: {
          name: 'get_context_slice',
          arguments: { projectPath: tmpDir, query: '', budget: 4000 },
        },
      },
    ]);
    const mcpTree: string = responses[0].result.content[0].text;
    assert.match(mcpTree, /total_files="1"/);
    assert.match(mcpTree, /src\/main\.cpp/);
    for (const dirName of ignoredDirs) {
      assert.equal(mcpTree.includes(`${dirName}/`), false, `MCP should ignore ${dirName}`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('TS/JS Class methods support bidirectional ClassName.method <-> method expansion in expand_skeleton_cluster', async () => {
  const routerSource = [
    'export class SmartRouter {',
    '  private routes: string[] = [];',
    '',
    '  constructor(initial: string[] = []) {',
    '    this.routes = initial;',
    '  }',
    '',
    '  public match(pathInput: string): boolean {',
    '    const normalized = pathInput.trim();',
    '    if (!normalized) return false;',
    '    return this.routes.some((r) => normalized.startsWith(r));',
    '  }',
    '',
    '  routeHandler = (target: string): string => {',
    '    const clean = target.replace(/\\/+$/, "");',
    '    const ok = this.match(clean);',
    '    return ok ? `SMART_OK:${clean}` : "MISS";',
    '  };',
    '',
    '  public listRoutes(): string[] {',
    '    return [...this.routes];',
    '  }',
    '}',
    '',
    'export class OtherRouter {',
    '  private fallback = "/other";',
    '',
    '  public match(pathInput: string): boolean {',
    '    const candidate = pathInput.trim();',
    '    if (candidate === this.fallback) {',
    '      return true;',
    '    }',
    '    return false;',
    '  }',
    '',
    '  public ping(): string {',
    '    return "OTHER_ROUTER_PING";',
    '  }',
    '}',
    '',
  ].join('\n');

  const tmpDir = createTempRepo({
    'src/router/smartRouter.ts': routerSource,
  });

  try {
    const responses = await callMcpSession([
      {
        id: 1,
        method: 'tools/call',
        params: {
          name: 'expand_skeleton_cluster',
          arguments: { projectPath: tmpDir, symbols: ['SmartRouter.match'], budget: 6000 },
        },
      },
      {
        id: 2,
        method: 'tools/call',
        params: {
          name: 'expand_skeleton_cluster',
          arguments: { projectPath: tmpDir, symbols: ['SmartRouter.routeHandler'], budget: 6000 },
        },
      },
      {
        id: 3,
        method: 'tools/call',
        params: {
          name: 'expand_skeleton_cluster',
          arguments: { projectPath: tmpDir, symbols: ['match'], budget: 6000 },
        },
      },
    ]);

    const dottedMethodXml: string = responses[0].result.content[0].text;
    assert.match(dottedMethodXml, new RegExp(`<skeleton_expansion[^>]*version="${EXPECTED_VERSION.replace(/\./g, '\\.')}"[^>]*expanded="1"`));
    assert.match(dottedMethodXml, /symbol="SmartRouter\.match"/);
    assert.match(dottedMethodXml, /this\.routes\.some/);
    assert.equal(dottedMethodXml.includes('this.fallback'), false, 'OtherRouter.match must not leak into SmartRouter.match');

    const dottedFieldXml: string = responses[1].result.content[0].text;
    assert.match(dottedFieldXml, /expanded="1"/);
    assert.match(dottedFieldXml, /symbol="SmartRouter\.routeHandler"/);
    assert.match(dottedFieldXml, /SMART_OK/);

    const bareMethodXml: string = responses[2].result.content[0].text;
    assert.match(bareMethodXml, /expanded="2"/);
    assert.match(bareMethodXml, /this\.routes\.some/);
    assert.match(bareMethodXml, /this\.fallback/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Version strings are synchronized across packages, Web UI, CLI, and MCP', () => {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  const cliPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'packages', 'cli', 'package.json'), 'utf8'));
  assert.equal(rootPkg.version, EXPECTED_VERSION);
  assert.equal(cliPkg.version, EXPECTED_VERSION);
  assert.equal(APP_VERSION, `v${EXPECTED_VERSION}`);

  const cliVersion = runCli(['--version']).trim();
  const mcpVersion = execFileSync(process.execPath, [MCP_BIN, '--version'], { encoding: 'utf8' }).trim();
  assert.equal(cliVersion, `ctxslice v${EXPECTED_VERSION}`);
  assert.equal(mcpVersion, `ctxslice-mcp v${EXPECTED_VERSION}`);
});
