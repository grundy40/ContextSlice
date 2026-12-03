import { parseWorkspaceFiles } from '../src/engine/astParser';
import { assembleDynamicContext } from '../src/engine/contextAssembler';
import * as fs from 'fs';

// 測試補齊版檔案
const filePath = 'D:/src/contextslice/contextslice-eval/math_operations_fixed.c';
const content = fs.readFileSync(filePath, 'utf8');

console.log('=== 測試補齊版 C 語言檔案切片 ===\n');
console.log(`檔案: ${filePath}`);
console.log(`行數: ${content.split('\n').length}`);
console.log(`檔案大小: ${(content.length / 1024).toFixed(1)} KB\n`);

const file = { path: 'math_operations_fixed.c', content };

const ws = parseWorkspaceFiles([file], {});

console.log('=== 解析後的符號 ===');
ws.files.forEach(f => {
  console.log(`\n檔案: ${f.path}`);
  if (f.symbols) {
    f.symbols.forEach(sym => {
      console.log(`  - ${sym.name} (${sym.kind}) [${sym.startLine}-${sym.endLine}]`);
    });
  }
});

console.log('\n=== Context 切片結果 ===');
const result = assembleDynamicContext({
  workspace: ws,
  query: 'is_prime factori',
  pinnedFocalIds: [],
  overrides: {},
  budgetTokens: 16384,
  maxHops: 1,
});

console.log(result.assembledPacket);