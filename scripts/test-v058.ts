import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

import { APP_VERSION } from '../src/version';
import { parseWorkspaceFiles } from '../src/engine/astParser';
import { assembleDynamicContext } from '../src/engine/contextAssembler';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const CLI_BIN = path.join(ROOT_DIR, 'packages', 'cli', 'bin', 'ctxslice.mjs');
const MCP_BIN = path.join(ROOT_DIR, 'packages', 'cli', 'bin', 'ctxslice-mcp.mjs');

function createTempRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxslice-v058-'));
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
        .sort((a, b) => Number(a.id ?? 0) - Number(b.id ?? 0));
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

test('v0.5.8 Web UI removes nonexistent GitHub Structure ZIP and gates Export PDF Brief on loaded project slices', () => {
  const panelSource = fs.readFileSync(
    path.join(ROOT_DIR, 'src', 'components', 'UniversalOutputPanel.tsx'),
    'utf8',
  );
  assert.equal(panelSource.includes('ContextSlice-v0.5.2.zip'), false);
  assert.equal(panelSource.includes('Download GitHub Structure ZIP'), false);
  assert.match(panelSource, /const canExportPdf = hasLoadedProject && assembly\.nodePlans\.length > 0;/);
  assert.match(panelSource, /\{canExportPdf && \(/);
});

test('v0.5.8 Conservative 32K allocation skips low-relevance filler and marks focal_complete="true"', async () => {
  const repoFiles: Record<string, string> = {
    'src/core/engine.ts': [
      'import { normalizeToken } from "./helpers";',
      '',
      'export function executeTokenRoute(input: string): string {',
      '  const norm = normalizeToken(input);',
      '  return `route:${norm}`;',
      '}',
      '',
    ].join('\n'),
    'src/core/helpers.ts': [
      'export function normalizeToken(raw: string): string {',
      '  return raw.trim().toLowerCase();',
      '}',
      '',
    ].join('\n'),
  };

  // Add 18 noisy files that incidentally mention "token" once in a helper/comment
  for (let i = 1; i <= 18; i++) {
    repoFiles[`src/noise/unrelated_${i}.ts`] = [
      `export function buildWidget_${i}(seed: number): string {`,
      `  const localNote = "token placeholder ${i}";`,
      `  return Array.from({ length: 12 }, (_, k) => \`\${localNote}_\${seed + k}\`).join(",");`,
      `}`,
      '',
    ].join('\n');
  }

  const rawList = Object.entries(repoFiles).map(([p, content]) => ({ path: p, content }));
  const ws = parseWorkspaceFiles(rawList, { query: 'executeTokenRoute' });
  const webRes = assembleDynamicContext({
    workspace: ws,
    query: 'executeTokenRoute',
    pinnedFocalIds: [],
    overrides: {},
    budgetTokens: 32768,
    maxHops: 2,
  });

  assert.match(webRes.assembledPacket, /focal_complete="true"/);
  assert.ok(webRes.totalInjectedTokens < 1500, `Expected lean Web output, got ${webRes.totalInjectedTokens}`);
  assert.equal(webRes.assembledPacket.includes('src/noise/unrelated_10.ts'), false);

  const tmpDir = createTempRepo(repoFiles);
  try {
    const cliOut = runCli(['executeTokenRoute', '--root', tmpDir, '--budget', '32768']);
    const cliUsed = parseUsedTokens(cliOut);
    assert.match(cliOut, /focal_complete="true"/);
    assert.ok(cliUsed < 1500, `Expected lean CLI 32K output, got ${cliUsed}`);
    assert.equal(cliOut.includes('src/noise/unrelated_10.ts'), false);

    const responses = await callMcpSession([
      {
        id: 1,
        method: 'tools/call',
        params: {
          name: 'get_context_slice',
          arguments: { projectPath: tmpDir, query: 'executeTokenRoute', budget: 32768 },
        },
      },
    ]);
    const mcpXml: string = responses[0].result.content[0].text;
    const mcpUsed = parseUsedTokens(mcpXml);
    assert.match(mcpXml, /focal_complete="true"/);
    assert.ok(mcpUsed < 1500, `Expected lean MCP output, got ${mcpUsed}`);
    assert.equal(mcpXml.includes('src/noise/unrelated_10.ts'), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v0.5.8 expand_skeleton_cluster prioritizes primary type definitions, deduplicates locations, and emits anti-loop <note>', async () => {
  const repoFiles: Record<string, string> = {
    'crates/core/config.rs': [
      'pub struct Config {',
      '    pub max_count: Option<usize>,',
      '    pub follow_links: bool,',
      '}',
      '',
      'impl Config {',
      '    pub fn new() -> Self {',
      '        Self { max_count: None, follow_links: false }',
      '    }',
      '',
      '    pub fn builder(&self) -> bool {',
      '        self.follow_links',
      '    }',
      '}',
      '',
    ].join('\n'),
  };

  const tmpDir = createTempRepo(repoFiles);
  try {
    const responses = await callMcpSession([
      {
        id: 1,
        method: 'tools/call',
        params: {
          name: 'expand_skeleton_cluster',
          arguments: { projectPath: tmpDir, symbols: ['Config'], budget: 8000 },
        },
      },
      {
        id: 2,
        method: 'tools/call',
        params: {
          name: 'expand_skeleton_cluster',
          arguments: { projectPath: tmpDir, symbols: ['NonExistentSymbol999'], budget: 8000 },
        },
      },
    ]);

    const configXml: string = responses[0].result.content[0].text;
    assert.match(configXml, /<skeleton_expansion[^>]*expanded="[1-9]/);
    assert.match(configXml, /pub struct Config/);
    assert.match(configXml, /<note>Expanded all \d+ matching definitions\. Do not repeat expand_skeleton_cluster/);

    const missingXml: string = responses[1].result.content[0].text;
    assert.match(missingXml, /<skeleton_expansion[^>]*expanded="0"/);
    assert.match(missingXml, /<note>No additional unexpanded matches found.*Do NOT repeat/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('v0.5.8 Version strings are synchronized to 0.5.8 across all targets', () => {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  const cliPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'packages', 'cli', 'package.json'), 'utf8'));
  assert.equal(rootPkg.version, '0.5.8');
  assert.equal(cliPkg.version, '0.5.8');
  assert.equal(APP_VERSION, 'v0.5.8');

  const cliVersion = runCli(['--version']).trim();
  const mcpVersion = execFileSync(process.execPath, [MCP_BIN, '--version'], { encoding: 'utf8' }).trim();
  assert.equal(cliVersion, 'ctxslice v0.5.8');
  assert.equal(mcpVersion, 'ctxslice-mcp v0.5.8');
});
