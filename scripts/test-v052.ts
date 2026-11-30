import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

import { parseWorkspaceFiles } from '../src/engine/astParser';
import { assembleDynamicContext } from '../src/engine/contextAssembler';
import {
  classifyFileRole,
  doesQueryNameDataFile,
  isPureDataOrLockFile,
} from '../src/engine/scoringUtils';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const CLI_BIN = path.join(ROOT_DIR, 'packages', 'cli', 'bin', 'ctxslice.mjs');
const MCP_BIN = path.join(ROOT_DIR, 'packages', 'cli', 'bin', 'ctxslice-mcp.mjs');

function createTempRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxslice-v052-'));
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
        .map((line) => JSON.parse(line))
        .sort((a, b) => (Number(a.id ?? 0) - Number(b.id ?? 0)));
      resolve(responses);
    });

    for (const req of requests) {
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...req }) + '\n');
    }
    child.stdin.end();
  });
}

function parseUsedTokens(xml: string): number {
  const m = xml.match(/<(?:context_slice|skeleton_expansion)[^>]*\sused="(\d+)"/);
  assert.ok(m, `Expected used="..." attribute in XML:\n${xml.slice(0, 400)}`);
  return Number(m[1]);
}

function extractFilePathsOrder(xml: string): string[] {
  const paths: string[] = [];
  const re = /<file\s+path="([^"]+)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    paths.push(m[1]);
  }
  return paths;
}

function extractFileXml(xml: string, filePath: string): string {
  const escaped = filePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = xml.match(new RegExp(`<file path="${escaped}"[^>]*>[\\s\\S]*?<\\/file>`));
  return m ? m[0] : '';
}

function buildMixedPeopleJsonRepo(): Record<string, string> {
  const peopleLines: string[] = ['['];
  for (let i = 1; i <= 505; i++) {
    const comma = i < 505 ? ',' : '';
    peopleLines.push('  {');
    peopleLines.push(`    "login": "contributor_${String(i).padStart(4, '0')}",`);
    peopleLines.push(`    "name": "Contributor ${i} (login handle)",${comma ? '' : ''}`);
    peopleLines.push(`  }${comma}`);
  }
  peopleLines.push(']');
  // Ensure > 1,500 lines like real-world contributors/people.json
  assert.ok(peopleLines.length > 1500, `Expected >1500 lines, got ${peopleLines.length}`);

  return {
    'website/public/contributors/people.json': peopleLines.join('\n'),
    'website/evidence/aegis-login-code.md': [
      '# Aegis Login Verification Evidence',
      '',
      'The `login` authentication flow validates user credentials and issues signed session tokens.',
      '',
      '```ts',
      'export function verifyAegisLogin(username: string, token: string): boolean {',
      '  return Boolean(username && token.startsWith("aegis_"));',
      '}',
      '```',
      '',
    ].join('\n'),
    'src/auth/loginService.ts': [
      'import { createSession } from "./sessionStore";',
      '',
      'export async function login(username: string, password: string): Promise<string> {',
      '  if (!username || !password) {',
      '    throw new Error("Missing login credentials");',
      '  }',
      '  return createSession(username);',
      '}',
      '',
    ].join('\n'),
    'src/auth/sessionStore.ts': [
      'export function createSession(subject: string): string {',
      '  return `sess_${subject}`;',
      '}',
      '',
    ].join('\n'),
  };
}

function buildLargeKotlinOkHttpRepo(): Record<string, string> {
  const fillerMethods: string[] = [];
  for (let i = 1; i <= 200; i++) {
    fillerMethods.push(
      `  fun helperConfigMethod${i}(flag: Boolean): Int {`,
      `    val base = ${i}`,
      `    if (flag) return base * 2`,
      `    return base`,
      `  }`,
      '',
    );
  }
  // Ensure newCall sits well past line 1,150
  const okHttpSource = [
    'package okhttp3',
    '',
    'import java.io.IOException',
    '',
    'open class OkHttpClient internal constructor(builder: Builder) : Call.Factory {',
    '  @get:JvmName("dispatcher") val dispatcher: Dispatcher = builder.dispatcher',
    '  @get:JvmName("connectionPool") val connectionPool: ConnectionPool = builder.connectionPool',
    '',
    ...fillerMethods,
    '  /** Prepares the [request] to be executed at some point in the future. */',
    '  override fun newCall(request: Request): Call {',
    '    val normalized = request.newBuilder().build()',
    '    return RealCall(this, normalized, forWebSocket = false)',
    '  }',
    '',
    '  class Builder {',
    '    internal var dispatcher: Dispatcher = Dispatcher()',
    '    internal var connectionPool: ConnectionPool = ConnectionPool()',
    '',
    '    fun build(): OkHttpClient {',
    '      return OkHttpClient(this)',
    '    }',
    '  }',
    '}',
    '',
  ].join('\n');

  const lines = okHttpSource.split('\n');
  const newCallLine = lines.findIndex((l) => l.includes('override fun newCall(')) + 1;
  assert.ok(newCallLine > 1150, `Expected deep newCall line > 1150, got ${newCallLine}`);

  return {
    'okhttp/src/commonJvmAndroid/kotlin/okhttp3/OkHttpClient.kt': okHttpSource,
    'okhttp/src/commonJvmAndroid/kotlin/okhttp3/RealCall.kt': [
      'package okhttp3',
      '',
      'class RealCall(private val client: OkHttpClient, private val originalRequest: Request, private val forWebSocket: Boolean) : Call {',
      '  override fun execute(): Response {',
      '    return Response(originalRequest)',
      '  }',
      '}',
      '',
    ].join('\n'),
    'okhttp/src/commonJvmAndroid/resources/okhttp-manifest.json': [
      '{',
      ...Array.from({ length: 180 }, (_, idx) => `  "entry_${idx}": "newCall_okhttp_resource_${idx}"${idx < 179 ? ',' : ''}`),
      '}',
    ].join('\n'),
  };
}

function buildOversizedFocalAndChainRepo(): Record<string, string> {
  const bigBodyLines: string[] = [
    'import { finalizeBatch } from "./batchHelper";',
    '',
    'export interface BatchItem {',
    '  id: string;',
    '  amount: number;',
    '}',
    '',
    'export function processMassivePaymentBatch(items: BatchItem[]): number {',
    '  let total = 0;',
  ];
  for (let i = 1; i <= 180; i++) {
    bigBodyLines.push(
      `  // processMassivePaymentBatch validation step ${i}`,
      `  const batchStepAdjustment_${i} = (items[${i % 5}]?.amount ?? ${i}) + ${i * 3};`,
      `  total += batchStepAdjustment_${i};`,
    );
  }
  bigBodyLines.push(
    '  return finalizeBatch(total);',
    '}',
    '',
  );

  return {
    'src/payments/batchProcessor.ts': bigBodyLines.join('\n'),
    'src/payments/batchHelper.ts': [
      'export function finalizeBatch(amount: number): number {',
      '  return Math.max(0, Math.round(amount));',
      '}',
      '',
    ].join('\n'),
  };
}

test('v0.5.2 Data/lockfile classification and explicit filename helper work accurately', () => {
  assert.equal(isPureDataOrLockFile('website/public/contributors/people.json'), true);
  assert.equal(isPureDataOrLockFile('package-lock.json'), true);
  assert.equal(isPureDataOrLockFile('config/settings.yaml'), true);
  assert.equal(isPureDataOrLockFile('data/users.csv'), true);
  assert.equal(isPureDataOrLockFile('website/evidence/aegis-login-code.md'), false);
  assert.equal(isPureDataOrLockFile('src/auth/loginService.ts'), false);

  assert.equal(classifyFileRole('website/public/contributors/people.json'), 'data');
  assert.equal(classifyFileRole('website/evidence/aegis-login-code.md'), 'doc');
  assert.equal(classifyFileRole('src/auth/loginService.ts'), 'source');

  assert.equal(doesQueryNameDataFile('login', 'website/public/contributors/people.json'), false);
  assert.equal(doesQueryNameDataFile('people.json', 'website/public/contributors/people.json'), true);
  assert.equal(doesQueryNameDataFile('people', 'website/public/contributors/people.json'), true);
});

test('v0.5.2 Pure data file downweighting, window capping, and strict budget=8000 guard across Web UI, CLI, and MCP', async () => {
  const repoFiles = buildMixedPeopleJsonRepo();
  const rawList = Object.entries(repoFiles).map(([p, content]) => ({ path: p, content }));
  const budget = 8000;

  // 1. Web UI engine — exact docs vs people.json case (no TS source) AND full mixed repo
  const docsVsDataFiles = {
    'website/public/contributors/people.json': repoFiles['website/public/contributors/people.json'],
    'website/evidence/aegis-login-code.md': repoFiles['website/evidence/aegis-login-code.md'],
  };
  const docsWs = parseWorkspaceFiles(
    Object.entries(docsVsDataFiles).map(([p, content]) => ({ path: p, content })),
    { query: 'login' },
  );
  const docsRes = assembleDynamicContext({
    workspace: docsWs,
    query: 'login',
    pinnedFocalIds: [],
    overrides: {},
    budgetTokens: budget,
    maxHops: 1,
  });
  assert.ok(docsRes.totalInjectedTokens <= budget);
  const docsPaths = extractFilePathsOrder(docsRes.assembledPacket);
  assert.equal(docsPaths[0], 'website/evidence/aegis-login-code.md', `Markdown doc must outrank people.json, got ${docsPaths.join(', ')}`);

  const ws = parseWorkspaceFiles(rawList, { query: 'login' });
  const webRes = assembleDynamicContext({
    workspace: ws,
    query: 'login',
    pinnedFocalIds: [],
    overrides: {},
    budgetTokens: budget,
    maxHops: 1,
  });

  assert.ok(webRes.totalInjectedTokens <= budget, `Web UI usedTokens (${webRes.totalInjectedTokens}) must be <= ${budget}`);
  assert.equal(Boolean(webRes.budgetNotice?.exceeded), false, 'Small source/doc match must not trigger false Budget Notice');
  const webPaths = extractFilePathsOrder(webRes.assembledPacket);
  const srcIdx = webPaths.indexOf('src/auth/loginService.ts');
  const dataIdx = webPaths.indexOf('website/public/contributors/people.json');
  assert.ok(srcIdx !== -1, `Expected source file in output, got ${webPaths.join(', ')}`);
  if (dataIdx !== -1) {
    assert.ok(srcIdx < dataIdx, `Source must outrank people.json: ${webPaths.join(', ')}`);
    const dataXml = extractFileXml(webRes.assembledPacket, 'website/public/contributors/people.json');
    assert.ok(dataXml.length < 3000, `people.json must stay compactly windowed, got ${dataXml.length} chars`);
  }

  // 2. CLI & MCP (including autoExpand: true)
  const tmpDir = createTempRepo(repoFiles);
  const docsTmpDir = createTempRepo(docsVsDataFiles);
  try {
    const cliDocsOut = runCli(['login', '--root', docsTmpDir, '--budget', String(budget)]);
    assert.ok(parseUsedTokens(cliDocsOut) <= budget);
    assert.equal(
      extractFilePathsOrder(cliDocsOut)[0],
      'website/evidence/aegis-login-code.md',
      `CLI: aegis-login-code.md must rank first over people.json`,
    );
    assert.doesNotMatch(cliDocsOut, /contributor_0450/);

    const cliOut = runCli(['login', '--root', tmpDir, '--budget', String(budget)]);
    const cliUsed = parseUsedTokens(cliOut);
    assert.ok(cliUsed <= budget, `CLI used (${cliUsed}) must be <= ${budget}`);
    assert.doesNotMatch(cliOut, /\[Budget Notice\]/);
    const cliPaths = extractFilePathsOrder(cliOut);
    const cliSrcIdx = cliPaths.indexOf('src/auth/loginService.ts');
    const cliDataIdx = cliPaths.indexOf('website/public/contributors/people.json');
    assert.ok(cliSrcIdx !== -1);
    if (cliDataIdx !== -1) {
      assert.ok(cliSrcIdx < cliDataIdx, `CLI source must outrank people.json: ${cliPaths.join(', ')}`);
      const cliDataXml = extractFileXml(cliOut, 'website/public/contributors/people.json');
      assert.doesNotMatch(cliDataXml, /contributor_0450/, 'people.json must never be dumped in full');
    }

    const responses = await callMcpSession([
      {
        id: 1,
        method: 'tools/call',
        params: {
          name: 'get_context_slice',
          arguments: { projectPath: tmpDir, query: 'login', budget, autoExpand: true },
        },
      },
      {
        id: 2,
        method: 'tools/call',
        params: {
          name: 'get_context_slice',
          arguments: { projectPath: tmpDir, query: 'people.json', budget },
        },
      },
      {
        id: 3,
        method: 'tools/call',
        params: {
          name: 'get_context_slice',
          arguments: { projectPath: docsTmpDir, query: 'login', budget, autoExpand: true },
        },
      },
    ]);

    const mcpLoginXml: string = responses[0].result.content[0].text;
    const mcpLoginUsed = parseUsedTokens(mcpLoginXml);
    assert.ok(mcpLoginUsed <= budget, `MCP used (${mcpLoginUsed}) must be <= ${budget}`);
    assert.doesNotMatch(mcpLoginXml, /\[Budget Notice\]/);
    const mcpPaths = extractFilePathsOrder(mcpLoginXml);
    const mcpSrcIdx = mcpPaths.indexOf('src/auth/loginService.ts');
    const mcpDataIdx = mcpPaths.indexOf('website/public/contributors/people.json');
    assert.ok(mcpSrcIdx !== -1);
    if (mcpDataIdx !== -1) {
      assert.ok(mcpSrcIdx < mcpDataIdx);
      assert.doesNotMatch(extractFileXml(mcpLoginXml, 'website/public/contributors/people.json'), /contributor_0450/);
    }

    // Explicit data filename query still finds people.json, but caps >100-line data file & enforces budget
    const mcpPeopleXml: string = responses[1].result.content[0].text;
    const mcpPeopleUsed = parseUsedTokens(mcpPeopleXml);
    assert.ok(mcpPeopleUsed <= budget, `Explicit data query used (${mcpPeopleUsed}) must be <= ${budget}`);
    const peopleFileXml = extractFileXml(mcpPeopleXml, 'website/public/contributors/people.json');
    assert.ok(peopleFileXml.length > 0, 'Explicit query "people.json" must include people.json');
    assert.match(peopleFileXml, /pure data file capped/);
    assert.doesNotMatch(peopleFileXml, /contributor_0450/);

    const mcpDocsXml: string = responses[2].result.content[0].text;
    assert.ok(parseUsedTokens(mcpDocsXml) <= budget);
    assert.equal(extractFilePathsOrder(mcpDocsXml)[0], 'website/evidence/aegis-login-code.md');
    assert.doesNotMatch(mcpDocsXml, /contributor_0450/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    fs.rmSync(docsTmpDir, { recursive: true, force: true });
  }
});

test('v0.5.2 Deep Kotlin focal symbol extraction (OkHttpClient.newCall) stays focal and within budget', async () => {
  const repoFiles = buildLargeKotlinOkHttpRepo();
  const rawList = Object.entries(repoFiles).map(([p, content]) => ({ path: p, content }));
  const budget = 8000;

  // Web UI engine
  const ws = parseWorkspaceFiles(rawList, { query: 'newCall' });
  const okHttpNewCall = ws.nodes.find(
    (n) => n.filePath.endsWith('OkHttpClient.kt') && (n.name === 'OkHttpClient.newCall' || n.name === 'newCall'),
  );
  assert.ok(okHttpNewCall, 'Web parser must extract deep Kotlin OkHttpClient.newCall symbol');

  const webRes = assembleDynamicContext({
    workspace: ws,
    query: 'newCall',
    pinnedFocalIds: [],
    overrides: {},
    budgetTokens: budget,
    maxHops: 1,
  });
  assert.ok(webRes.totalInjectedTokens <= budget, `Web used (${webRes.totalInjectedTokens}) must be <= ${budget}`);
  const webOkHttpXml = extractFileXml(webRes.assembledPacket, 'okhttp/src/commonJvmAndroid/kotlin/okhttp3/OkHttpClient.kt');
  assert.match(webOkHttpXml, /<focal[^>]*symbol="[^"]*newCall"/);
  assert.doesNotMatch(webRes.assembledPacket, /<omitted_top_matches>[\s\S]*OkHttpClient\.kt/);

  // CLI & MCP
  const tmpDir = createTempRepo(repoFiles);
  try {
    const cliOut = runCli(['newCall', '--root', tmpDir, '--budget', String(budget)]);
    const cliUsed = parseUsedTokens(cliOut);
    assert.ok(cliUsed <= budget, `CLI used (${cliUsed}) must be <= ${budget}`);
    const cliOkHttpXml = extractFileXml(cliOut, 'okhttp/src/commonJvmAndroid/kotlin/okhttp3/OkHttpClient.kt');
    assert.match(cliOkHttpXml, /<focal[^>]*symbol="[^"]*newCall"/);
    assert.doesNotMatch(cliOut, /<omitted_top_matches>[\s\S]*OkHttpClient\.kt/);

    const responses = await callMcpSession([
      {
        id: 1,
        method: 'tools/call',
        params: {
          name: 'get_context_slice',
          arguments: { projectPath: tmpDir, query: 'newCall', budget },
        },
      },
    ]);
    const mcpXml: string = responses[0].result.content[0].text;
    const mcpUsed = parseUsedTokens(mcpXml);
    assert.ok(mcpUsed <= budget, `MCP used (${mcpUsed}) must be <= ${budget}`);
    const mcpOkHttpXml = extractFileXml(mcpXml, 'okhttp/src/commonJvmAndroid/kotlin/okhttp3/OkHttpClient.kt');
    assert.match(mcpOkHttpXml, /<focal[^>]*symbol="[^"]*newCall"/);
    assert.doesNotMatch(mcpXml, /<omitted_top_matches>[\s\S]*OkHttpClient\.kt/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v0.5.2 Oversized focal content folds cleanly, enforces used <= budget, and emits [Budget Notice] with recommended budget', async () => {
  const repoFiles = buildOversizedFocalAndChainRepo();
  const rawList = Object.entries(repoFiles).map(([p, content]) => ({ path: p, content }));
  const tightBudget = 1200;

  // 1. Web UI engine
  const ws = parseWorkspaceFiles(rawList, { query: 'processMassivePaymentBatch' });
  const webRes = assembleDynamicContext({
    workspace: ws,
    query: 'processMassivePaymentBatch',
    pinnedFocalIds: [],
    overrides: {},
    budgetTokens: tightBudget,
    maxHops: 1,
  });
  assert.ok(webRes.totalInjectedTokens <= tightBudget, `Web used (${webRes.totalInjectedTokens}) must be <= ${tightBudget}`);
  assert.ok(webRes.budgetNotice?.exceeded, 'Web result must flag budgetNotice.exceeded');
  assert.ok(
    (webRes.budgetNotice?.requiredTokens ?? 0) > tightBudget,
    `requiredTokens (${webRes.budgetNotice?.requiredTokens}) must exceed tightBudget (${tightBudget})`,
  );
  assert.ok(
    (webRes.budgetNotice?.recommendedBudget ?? 0) >= (webRes.budgetNotice?.requiredTokens ?? 0),
    'recommendedBudget must cover requiredTokens',
  );
  assert.match(webRes.budgetNotice?.message ?? '', /\[Budget Notice\]/);
  assert.match(webRes.budgetNotice?.message ?? '', /budget >= \d+/);
  assert.match(webRes.assembledPacket, /\[Budget Notice\]/);
  assert.match(webRes.assembledPacket, /folded to fit budget/);

  // 2. CLI & MCP (get_context_slice + expand_skeleton_cluster)
  const tmpDir = createTempRepo(repoFiles);
  try {
    const cliOut = runCli(['processMassivePaymentBatch', '--root', tmpDir, '--budget', String(tightBudget)]);
    const cliUsed = parseUsedTokens(cliOut);
    assert.ok(cliUsed <= tightBudget, `CLI used (${cliUsed}) must be <= ${tightBudget}`);
    assert.match(cliOut, /\[Budget Notice\]/);
    assert.match(cliOut, /full focal context requires ~\d+ tokens/);
    assert.match(cliOut, /Re-run with budget (?:>=|&gt;=) \d+/);
    assert.match(cliOut, /folded to fit budget/);

    const responses = await callMcpSession([
      {
        id: 1,
        method: 'tools/call',
        params: {
          name: 'get_context_slice',
          arguments: { projectPath: tmpDir, query: 'processMassivePaymentBatch', budget: tightBudget, autoExpand: true },
        },
      },
      {
        id: 2,
        method: 'tools/call',
        params: {
          name: 'expand_skeleton_cluster',
          arguments: { projectPath: tmpDir, symbols: ['processMassivePaymentBatch'], budget: tightBudget },
        },
      },
    ]);

    const mcpSliceXml: string = responses[0].result.content[0].text;
    const mcpSliceUsed = parseUsedTokens(mcpSliceXml);
    assert.ok(mcpSliceUsed <= tightBudget, `MCP get_context_slice used (${mcpSliceUsed}) must be <= ${tightBudget}`);
    assert.match(mcpSliceXml, /\[Budget Notice\]/);
    assert.match(mcpSliceXml, /budget (?:>=|&gt;=) \d+/);

    const mcpExpandXml: string = responses[1].result.content[0].text;
    const mcpExpandUsed = parseUsedTokens(mcpExpandXml);
    assert.ok(mcpExpandUsed <= tightBudget, `MCP expand_skeleton_cluster used (${mcpExpandUsed}) must be <= ${tightBudget}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v0.5.2 Multi-file call chain + 1-hop + headers/footers respects tight budget without overflow', async () => {
  const repoFiles: Record<string, string> = {};
  for (let i = 1; i <= 12; i++) {
    repoFiles[`src/modules/handler_${i}.ts`] = [
      `import { sharedAuditLog } from "../core/audit";`,
      ``,
      `export function handleRequestRoute_${i}(userId: string): string {`,
      `  const payload = Array.from({ length: 8 }, (_, k) => \`seg_\${k}_\${userId}\`).join(":");`,
      `  return sharedAuditLog("route_${i}", payload);`,
      `}`,
      ``,
      `export const ROUTE_ID_${i} = "route_${i}";`,
      ``,
    ].join('\n');
  }
  repoFiles['src/core/audit.ts'] = [
    'export function sharedAuditLog(tag: string, message: string): string {',
    '  return `[${tag}] ${message}`;',
    '}',
    '',
  ].join('\n');

  const rawList = Object.entries(repoFiles).map(([p, content]) => ({ path: p, content }));
  const tightBudget = 900;

  const ws = parseWorkspaceFiles(rawList, { query: 'handleRequestRoute' });
  const webRes = assembleDynamicContext({
    workspace: ws,
    query: 'handleRequestRoute',
    pinnedFocalIds: [],
    overrides: {},
    budgetTokens: tightBudget,
    maxHops: 1,
  });
  assert.ok(webRes.totalInjectedTokens <= tightBudget, `Web multi-file used (${webRes.totalInjectedTokens}) must be <= ${tightBudget}`);

  const tmpDir = createTempRepo(repoFiles);
  try {
    const cliOut = runCli(['handleRequestRoute', '--root', tmpDir, '--budget', String(tightBudget)]);
    const cliUsed = parseUsedTokens(cliOut);
    assert.ok(cliUsed <= tightBudget, `CLI multi-file used (${cliUsed}) must be <= ${tightBudget}`);

    const responses = await callMcpSession([
      {
        id: 1,
        method: 'tools/call',
        params: {
          name: 'get_context_slice',
          arguments: { projectPath: tmpDir, query: 'handleRequestRoute', budget: tightBudget, autoExpand: true },
        },
      },
    ]);
    const mcpXml: string = responses[0].result.content[0].text;
    const mcpUsed = parseUsedTokens(mcpXml);
    assert.ok(mcpUsed <= tightBudget, `MCP multi-file used (${mcpUsed}) must be <= ${tightBudget}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
