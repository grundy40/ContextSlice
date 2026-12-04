import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { APP_VERSION } from '../src/version';
import { parseWorkspaceFiles } from '../src/engine/astParser';
import { assembleDynamicContext } from '../src/engine/contextAssembler';

const ROOT_DIR = path.resolve(import.meta.dirname, '..');
const CLI_BIN = path.join(ROOT_DIR, 'packages', 'cli', 'bin', 'ctxslice.mjs');
const MCP_BIN = path.join(ROOT_DIR, 'packages', 'cli', 'bin', 'ctxslice-mcp.mjs');

function createTempRepo(files: Record<string, string>): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctxslice-v059-'));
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

test('v0.5.9 Focal defense note and same-file dependency pruning in contextAssembler', async () => {
  const repoDir = createTempRepo({
    'src/context.ts': `
export const TEXT_PLAIN = 'text/plain; charset=UTF-8';
export const createResponseInstance = (body: any, init?: any) => new Response(body, init);

export class Context {
  #status: number = 200;
  #preparedHeaders: boolean = false;
  finalized: boolean = false;

  #newResponse(text: string, arg?: any, headers?: any) {
    return new Response(text, { status: 200, headers });
  }

  text(text: string, arg?: any, headers?: any) {
    return !this.#preparedHeaders && !this.#status && !arg && !headers && !this.finalized
      ? new Response(text)
      : this.#newResponse(text, arg, headers);
  }
}
`,
    'src/other.ts': `
export interface ExternalServiceConfig {
  apiKey: string;
  endpoint: string;
}
`,
  });

  const rawList = [
    { path: 'src/context.ts', content: fs.readFileSync(path.join(repoDir, 'src/context.ts'), 'utf8') },
    { path: 'src/other.ts', content: fs.readFileSync(path.join(repoDir, 'src/other.ts'), 'utf8') },
  ];
  const ws = parseWorkspaceFiles(rawList, { query: 'text response header nosniff' });

  const result = assembleDynamicContext({
    workspace: ws,
    query: 'text response header nosniff',
    pinnedFocalIds: [],
    overrides: {},
    budgetTokens: 16384,
    maxHops: 1,
  });

  assert.ok(result.assembledPacket.includes('focal_complete="true"'), 'Should be focal_complete="true"');
  assert.ok(
    result.assembledPacket.includes(
      '<note>Target implementation is fully captured in the slice (focal_complete="true"). Necessary interfaces, constants, and enclosing definitions are present. Do NOT expand folded symbols unless an unresolved external type reference prevents code completion.</note>',
    ),
    'Must include the anti-over-exploration defense note',
  );

  // In dependency coverage, same-file #newResponse MUST BE PRUNED
  if (result.assembledPacket.includes('<dependency_coverage>')) {
    assert.ok(
      !result.assembledPacket.includes('[FOLDED]: #newResponse'),
      'Same-file internal method #newResponse must NOT be listed in [FOLDED] when focal is complete',
    );
  }

  fs.rmSync(repoDir, { recursive: true, force: true });
});

test('v0.5.9 Standalone CLI binary also emits focal defense note and prunes same-file methods', () => {
  const repoDir = createTempRepo({
    'src/context.ts': `
export const TEXT_PLAIN = 'text/plain; charset=UTF-8';
export const createResponseInstance = (body: any, init?: any) => new Response(body, init);

export class Context {
  #status: number = 200;
  #preparedHeaders: boolean = false;
  finalized: boolean = false;

  #newResponse(text: string, arg?: any, headers?: any) {
    return new Response(text, { status: 200, headers });
  }

  text(text: string, arg?: any, headers?: any) {
    return !this.#preparedHeaders && !this.#status && !arg && !headers && !this.finalized
      ? new Response(text)
      : this.#newResponse(text, arg, headers);
  }
}
`,
  });

  const xml = runCli(['text response header nosniff', '--root', repoDir, '--budget', '16384']);

  assert.ok(xml.includes('focal_complete="true"'), 'CLI output must mark focal_complete="true"');
  assert.ok(
    xml.includes(
      '<note>Target implementation is fully captured in the slice (focal_complete="true"). Necessary interfaces, constants, and enclosing definitions are present. Do NOT expand folded symbols unless an unresolved external type reference prevents code completion.</note>',
    ),
    'CLI output must include the defense note',
  );
  assert.ok(!xml.includes('[FOLDED]: #newResponse'), 'CLI output must not list same-file #newResponse in [FOLDED]');

  fs.rmSync(repoDir, { recursive: true, force: true });
});

test('v0.5.9 Version strings and Web UI badges are synchronized to 0.5.9', () => {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  const cliPkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'packages', 'cli', 'package.json'), 'utf8'));
  assert.equal(rootPkg.version, cliPkg.version);
  assert.equal(APP_VERSION, `v${rootPkg.version}`);

  const cliVersion = execFileSync(process.execPath, [CLI_BIN, '--version'], { encoding: 'utf8' }).trim();
  const mcpVersion = execFileSync(process.execPath, [MCP_BIN, '--version'], { encoding: 'utf8' }).trim();
  assert.equal(cliVersion, `ctxslice v${rootPkg.version}`);
  assert.equal(mcpVersion, `ctxslice-mcp v${rootPkg.version}`);

  // Verify ToolbarControls badges
  const toolbarCode = fs.readFileSync(path.join(ROOT_DIR, 'src', 'components', 'ToolbarControls.tsx'), 'utf8');
  assert.ok(toolbarCode.includes('★ 極致省量推薦'), 'Toolbar should have 8K Extreme Savings badge');
  assert.ok(toolbarCode.includes('Web 預設'), 'Toolbar should have 10K Web Default badge');
  assert.ok(toolbarCode.includes('CLI/MCP 預設'), 'Toolbar should have 16K CLI/MCP Default badge');
});
