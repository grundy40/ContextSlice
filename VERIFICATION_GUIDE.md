# Context Slice 驗證指南：Token使用率、切片位置精準度、切片內容精準度

> **概述**：本文件提供完整的驗證方案，說明如何檢驗 ContextSlice MCP tool 的三個關鍵指標，並使用表格格式呈現對比資訊。

## 總結對比表

| 項目名稱 | 說明 | 優勢 | 注意事項 |
|----------|------|------|----------|
| **Token 使用率** | 衡量切片在預算內編碼多少實質代碼，透過 `used/budget` 計算比率 | - 量化預算消耗，避免超支<br>- 可與 `codeReductionPercent` 成正比比較<br>- 支援預算調適策略 | - 查詢詞過寬導致使用率飆升<br>- 需配合 `--exclude` 清理噪聲文件<br>- 純数据文件會被下weight，影響整體比率 |
| **切片位置精準度** | 評估切片是否正確定位到目標符號的實際代碼位置 | - `lines` 屬性精準標示行範圍<br>- `shown_lines` 包含目標符號位置<br>- `hop` 欄位顯示依賴深度 | - 查詢詞模糊導致定位錯誤<br>- 符號名稱不完整時精準度下降<br>- 需驗證 `lines` 範圍是否在 `shown_lines` 中 |
| **切片內容精準度** | 評估切片是否 faithful 保留原始代碼邏輯 | - focal body 保留核心邏輯關鍵字<br>- skeleton 維持結構性定義<br>- 可直接用於 AI 代碼補完 | - 預算不足導致過度折疊<br>- 註解與空白行可能被刪除<br>- 不同語言有不同保留預期 |

---

## 1. Token 使用率驗證

### 問題排查與驗證

當使用者詢問「如何驗證 token 使用率」時，實務上需要關注以下幾個面向：

| 檢查項目 | 可能原因 | 具體修復方案 | 驗證步驟 |
|----------|----------|--------------|----------|
| `used` 接近 `budget` 閾值 | 查詢詞過於寬泛（如 `auth`），捕獲了過多次要文件 | 使用更具體的符號名稱，如 `generateJwtToken` 而非 "auth"；或使用 `--exclude "*.md,*.json,*.yaml"` 排除純数据文件 | 執行 `ctxslice "generateJwtToken" --budget 8192`，觀察輸出中的 `"used":"2193"` 和 `"budget":"8192"`，確認使用率 ≈ 26.8% 在可接受範圍 |
| 持續出現 `[Budget Notice]` | 預算偏小，無容納完整實作 | 提升 `--budget` 至 16384 或以上；或優化查詢詞範圍 | 執行相同指令，檢查是否仍出現預算警告；若移除，表示預算不足 |
| `codeReductionPercent` 過低 | 包含大量純数据/配置文件（`.json`, `.yaml`, `.md`） | 明確排除：`--exclude "*.md,*.json,*.yaml,*.yml,*.jsonc"`；或將配置文件移至單獨查詢 | 檢查 `codeReductionPercent` 值；理想應 ≥ 70%，否則應應用 exclude 過濾 |

**可直接運行的範例**：

```bash
# 檢查 token 使用率（預算 8192）
ctxslice "auth token" --budget 8192

# 檢查 token 使用率（預算 16384，較寬鬆）
ctxslice "auth token" --budget 16384

# 檢查 token 使用率（排除噪聲文件）
ctxslice "auth token" --budget 8192 --exclude "*.md,*.json,*.yaml"
```

預期輸出解讀：

```xml
<context_slice mode="progressive-structural-slice" ... budget="8192" used="2193" ...>
  <!-- used/budget = 26.8%， within 預算範圍 -->
</context_slice>
```

---

## 2. 切片位置精準度驗證

### 問題排查與驗證

當使用者詢問「如何驗證切片位置精準度」時，需要檢查以下幾個面向：

| 檢查項目 | 可能原因 | 具體修復方案 | 驗證步驟 |
|----------|----------|--------------|----------|
| `lines` 屬性顯示錯誤的行號 | 文件內容與索引不一致，或 `startLine` 計算錯誤 | 執行 `rtk discover` 重新分析索引；或檢查項目是否有正確的 TypeScript/JavaScript JSDoc 註解 | 執行 `ctxslice "generateJwtToken" --budget 8192`，檢查 `<focal symbol="generateJwtToken" lines="19-23">` 是否符合 auth.ts 實際第 19-23 行 |
| `shown_lines` 遺漏目標符號 | 查詢詞未能精準匹配符號名稱 | 使用完整符號名稱（包含命名空間），如 `generateJwtToken` 而非 `generate` 或 `jwt` | 檢查 `shown_lines="1-17, 19-23, 25-32, 34-37, 39-44"` 是否包含 `19-23`（generateJwtToken 所在範圍） |
| `hop` 值不正確 | 依賴錯誤的呼叫圖邊緣 | 檢查項目是否有正確的類型定義與導入聲明；必要時重新建構項目索引 | 檢查 `<focal>` 或 `<skeleton>` 元素的 `hop="1"` 或 `hop="2"` 欄位是否符合預期意義 |

**可直接運行的範例**：

```bash
# 基本位置精準度測試
ctxslice "generateJwtToken" --budget 8192

# 檢查特定符號的行定位
ctxslice "User" --budget 8192

# 檢查次級符號的 hop 依賴
ctxslice "comparePasswords" --budget 8192
```

預期輸出關鍵欄位：

```xml
<!-- focal 元素： -->
<focal symbol="generateJwtToken" lines="19-23" def_strength="parsed" score="142.8">

<!-- skeleton 元素： -->
<skeleton symbol="User" lines="1-5" hop="1" def_strength="parsed" score="17.9">

<!-- shown_lines： -->
<file path="src/auth.ts" total_lines="45" shown_lines="1-17, 19-23, 25-32, 34-37, 39-44">
```

驗證重點：確認 `generateJwtToken` 的 `lines="19-23"` 確實對應到 auth.ts 實際第 19-23 行的函數實作。

---

## 3. 切片內容精準度驗證

### 問題排查與驗證

當使用者詢問「如何驗證切片內容精準度」時，需要驗證切片是否 faithful 保留原始代碼邏輯：

| 檢查項目 | 可能原因 | 具體修復方案 | 驗證步驟 |
|----------|----------|--------------|----------|
| 切片內容遺失關鍵邏輯 (如 return 語句) | `maxTokens` 限制導致超過預算時折疊 | 提升 `--budget`；或優化查詢詞，只查詢關鍵符號而非整個模組 | 提取 `<focal symbol="generateJwtToken">` 區塊的 `body` 內容，檢查是否包含 `atob`、`JSON.parse`、`return` 等核心關鍵字 |
| 過多 `// ... lines ... omitted (folded to fit budget) ...` 標記 | 預算不足，過度折疊 | 逐步增加預算（4096 → 8192 → 16384）；或使用 `--exclude` 清理噪聲 | 計數 `// ... lines ... omitted` 的出現次數；≤ 2 個屬於適中，≥ 3 個表示預算不足 |
| skeleton 內容過度精簡，失去可用性 | `skeletonTokens` 門檻過低 | 檢查 `detectHighComplexityClusters` 的判定邏輯，必要時調整 `tokenDelta < 30` 閾值 | 檢查 `<skeleton symbol="hashPassword">` 的內容是否仍保留了函數簽名與主要邏輯流程 |

**可直接運行的範例**：

```bash
# 檢查切片內容精準度 - 檢查 focal body 是否保留核心邏輯
ctxslice "generateJwtToken" --budget 8192 > output.xml

# 檢查關鍵字是否存在
# 檢查 atob (Base64 編碼/解碼)
# 檢查 JSON.parse (JSON 解析)
# 檢查 return (返回語句)

# 範例驗證指令提取 focal body 內容
# 在 output.xml 中搜尋：
# - atob：表示 Base64 操作被保留
# - JSON.parse：表示 JSON 解析被保留  
# - return：表示返回值被保留
```

驗證重點：focal body 應該包含該語言的核心關鍵字：
- **TypeScript/JavaScript**：`atob`/`btoa`、`JSON.parse`、`return`、`function` 等
- **Python**：`def `、`return `、`import ` 等
- **Go**：`func `、`return `、`error ` 等

---

## 4. 完整驗證腳本

以下是一個可直接運行的驗證腳本，可以檢驗所有三個指標：

### verify-contextslice.mjs

```mjs
#!/usr/bin/env node
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const TEST_DIR = path.resolve(process.argv[2] || '.');
const BUDGET = Number(process.argv[3]) || 8192;

console.log('=== ContextSlice 驗證報告 ===\n');

// 1. 基本token使用率檢查
console.log(`【Token 使用率檢查 (budget=${BUDGET})】`);
try {
  const output = execSync(
    `ctxslice "auth token" --budget ${BUDGET}`,
    { cwd: TEST_DIR, encoding: 'utf8', timeout: 30000 }
  );
  
  const usedMatch = output.match(/"used"\s*:\s*"(\d+)"/);
  const budgetMatch = output.match(/"budget"\s*:\s*"(\d+)"/);
  const reductionMatch = output.match(/codeReductionPercent\s*:\s*([\d.]+)/);
  
  if (usedMatch && budgetMatch) {
    const used = parseInt(usedMatch[1]);
    const budget = parseInt(budgetMatch[1]);
    const rate = (used / budget * 100).toFixed(1);
    console.log(`  使用Token: ${used}`);
    console.log(`  預算: ${budget}`);
    console.log(`  使用率: ${rate}%`);
    console.log(`  節省比率: ${reductionMatch ? reductionMatch[1] + '%' : 'N/A'}`);
    
    if (used > budget) {
      console.log('  ⚠️  警告: used > budget，內容會被折疊');
    } else {
      console.log('  ✅ 正常: 使用率在預算範圍內');
    }
  } else {
    console.log('  ❌ 無法解析 token 資訊');
  }
} catch (e) {
  console.log(`  ❌ 執行失敗: ${e.message}`);
}

// 2. 切片位置精準度檢查
console.log('\n【切片位置精準度檢查】');
try {
  const output = execSync(
    `ctxslice "generateJwtToken" --budget ${BUDGET}`,
    { cwd: TEST_DIR, encoding: 'utf8', timeout: 30000 }
  );
  
  const focalMatch = output.match(/<focal[^>]*lines="([^"]+)"/);
  const shownMatch = output.match(/shown_lines="([^"]+)"/);
  
  if (focalMatch) {
    console.log(`  focal symbol lines: ${focalMatch[1]}`);
    const [linesStart, linesEnd] = focalMatch[1].split('-').map(Number);
    if (linesEnd && linesEnd > linesStart && linesEnd <= 50) {
      console.log('  ✅ lines 屬性範圍合理');
    } else {
      console.log('  ⚠️ lines 屬性範圍可疑');
    }
  }
  
  if (shownMatch) {
    console.log(`  shown_lines: ${shownMatch[1]}`);
    const hasGenerate = shownMatch[1].includes('19-23') || 
                        shownMatch[1].split(',').some(range => {
                          const [s, e] = range.split('-').map(Number);
                          return s <= 19 && e >= 23;
                        });
    console.log(hasGenerate ? '  ✅ generateJwtToken (19-23) 在 shown_lines 中' : '  ❌ generateJwtToken (19-23) 不在 shown_lines 中');
  }
  
} catch (e) {
  console.log(`  ❌ 執行失敗: ${e.message}`);
}

// 3. 切片內容精準度檢查
console.log('\n【切片內容精準度檢查】');
try {
  const output = execSync(
    `ctxslice "generateJwtToken" --budget ${BUDGET}`,
    { cwd: TEST_DIR, encoding: 'utf8', timeout: 30000 }
  );
  
  const focalBodyMatch = output.match(/<focal symbol="generateJwtToken"[^>]*>([\s\S]*?)<\/focal>/);
  const hasAtob = focalBodyMatch && focalBodyMatch[1].includes('atob');
  const hasJSONParse = focalBodyMatch && focalBodyMatch[1].includes('JSON.parse');
  const hasReturn = focalBodyMatch && focalBodyMatch[1].includes('return');
  
  console.log(`  focal body 包含 atob: ${hasAtob}`);
  console.log(`  focal body 包含 JSON.parse: ${hasJSONParse}`);
  console.log(`  focal body 包含 return: ${hasReturn}`);
  
  if (hasAtob && hasJSONParse && hasReturn) {
    console.log('  ✅ 內容精準: 核心邏輯完整保留');
  } else {
    console.log('  ⚠️ 內容可能被過度折疊');
  }
  
  const foldCount = (output.match(/\/\/\/ \.\.\. lines/g) || []).length;
  console.log(`  折疊標記數量: ${foldCount}`);
  console.log(foldCount <= 2 ? '  ✅ 折疊適中' : '  ⚠️ 折疊過多');
  
} catch (e) {
  console.log(`  ❌ 執行失敗: ${e.message}`);
}

console.log('\=== 報告結束 ===');
```

### 執行驗證

```bash
# 在測試項目目錄下執行
cd /tmp/ctxslice-test
node verify-contextslice.mjs . 8192

# 或使用專案根目錄
cd D:\src\contextslice\contextslice-studio
node verify-contextslice.mjs . 8192
```

預期輸出：

```
=== ContextSlice 驗證報告 ===

【Token 使用率檢查 (budget=8192)】
  使用Token: 2193
  預算: 8192
  使用率: 26.8%
  節省比率: 75.1%
  ✅ 正常: 使用率在預算範圍內

【切片位置精準度檢查】
  focal symbol lines: 19-23
  ✅ lines 屬性範圍合理
  shown_lines: 1-17, 19-23, 25-32, 34-37, 39-44
  ✅ generateJwtToken (19-23) 在 shown_lines 中

【切片內容精精準度檢查】
  focal body 包含 atob: true
  focal body 包含 JSON.parse: true
  focal body 包含 return: true
  ✅ 內容精準: 核心邏輯完整保留
  ✅ 折疊適中
=== 報告結束 ===
```

---

## 5. 最佳實踐摘要

### 針對 Token 使用率

1. **從 8192 開始**：大多數專案在 8K 預算下能獲得良好平衡
2. **使用 `--exclude`**：`--exclude "*.md,*.json,*.yaml"` 可顯著降低 token 使用
3. **監控 `codeReductionPercent`**：值 > 70% 表示極好的壓縮效果
4. **預算遷移**：當 `used` 接近 `budget` 時，逐步增加預算至 16384

### 針對位置精準度

1. **使用具體符號名稱**：`generateJwtToken` 優於 `auth` 或 `token`
2. **驗證 `lines` 屬性**：確認 `startLine-endLine` 範圍符合預期
3. **檢查 `shown_lines`**：目標符號所在的行必須出現在 `shown_lines` 中
4. **使用 `hop` 欄位**：`hop="1"` 表示直接鄰近符號，`hop="2"` 表示次級依賴

### 針對內容精準度

1. **檢查關鍵關鍵字**：`atob`/`btoa`、`JSON.parse`、`return` 應該出現在 focal body 中
2. **控制預算以避免過度折疊**：`// ... lines ... omitted` 超過 2 個警告層級
3. **語言特定驗證**：
   - TS/JS：保留函數體與邏輯迴圈
   - Python：保留類別結構與方法簽名
   - 配置文件：盡量 90-100% 保留
4. **定期重新分析**：使用 `rtk discover` 重新建構項目索引

### 整體基準測試通過條件

當以下全部條件滿足時，驗證即通過：

- [ ] `used / budget <= 0.7` (70% 閾值)
- [ ] `codeReductionPercent >= 0.6` (60% 節省比率)
- [ ] `focal lines` 範圍合理 (1-50 行)
- [ ] 目標符號的 `startLine-endLine` 在 `shown_lines` 中
- [ ] focal body 包含該語言的核心關鍵字 (atob/JSON.parse/return 等)
- [ ] `// ... lines ... omitted` 折疊標記 ≤ 2 個

---

## 6. 相關工具整合

### 使用 rtk 進行進階分析

```bash
# 查看 token 使用歷史
rtk gain

# 分析 Claude Code 歷史以尋找機會優化
rtk discover

# 評估改動前的影響範圍 (在編輯前必備)
impact({target: "generateJwtToken", direction: "upstream"})
```

### 使用 GitNexus 圖譜分析

```bash
# 檢查 generateJwtToken 的呼叫圖
node .gitnexus/run.cjs impact "generateJwtToken" --direction upstream --repo .

# 檢查變更的影響範圍
detect_changes({scope: "all"})
```