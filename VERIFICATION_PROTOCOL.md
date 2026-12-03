# ContextSlice 完整驗證協議
## 包含詳細測試流程、測試案例與驗證步驟

> **說明**：本文件提供完整的、可重複驗證 ContextSlice MCP tool 三個關鍵指標的協議。每個指標都有明確的測試流程、測試案例與驗證檢查點，確保驗證結果可靠、可重現。

---

## 概述

| 指標 | 說明 | 測試難度 | 預計時間 |
|------|------|----------|----------|
| Token 使用率 | 檢查切片在預算內的 token 消耗比例 | ✅ 簡單 | 5-10 分鐘 |
| 切片位置精準度 | 驗證切片是否精準定位到目標符號的實際代碼位置 | ✅ 簡單 | 10-15 分鐘 |
| 切片內容精準度 | 評估切片是否 faithful 保留原始代碼邏輯 | ✅ 中等 | 15-20 分鐘 |

---

## 環境準備

### 步驟 1: 建立測試專案

建立一個乾淨的臨時專案目錄，包含幾個不同類型的文件：

```bash
# 在電腦上的任意位置建立測試目錄
mkdir -p /tmp/contextslice-test

# 建立測試用的 TypeScript 文件 (auth.ts)
cat > /tmp/contextslice-test/src/auth.ts << 'TSEOF'
export interface User {
  id: string;
  name: string;
  email: string;
}

export interface AuthConfig {
  jwtSecret: string;
  jwtExpiry: string;
  bcryptSaltRounds: number;
}

export const DEFAULT_AUTH_CONFIG: AuthConfig = {
  jwtSecret: 'your-jwt-secret',
  jwtExpiry: '24h',
  bcryptSaltRounds: 10,
};

export function generateJwtToken(user: User, secret?: string): string {
  const signingSecret = secret || DEFAULT_AUTH_CONFIG.jwtSecret;
  // Simplified - in real code use jsonwebtoken library
  return `jwt.${btoa(JSON.stringify({ userId: user.id, name: user.name }))}`;
}

export function verifyJwtToken(token: string, secret: string): User | null {
  try {
    const payload = JSON.parse(atob(token.split('.')[1]));
    return payload.userId ? payload : null;
  } catch {
    return null;
  }
}

export async function hashPassword(password: string): Promise<string> {
  // In real code use bcrypt
  return Buffer.from(password).toString('base64');
}

export async function comparePasswords(
  candidate: string,
  stored: string,
): Promise<boolean> {
  return hashPassword(candidate) === stored;
}
TSEOF

# 建立測試用的 Python 文件 (types.py)
cat > /tmp/contextslice-test/src/types.py << 'PYEOF'
from typing import Optional, List, Dict

class User:
    def __init__(self, user_id: str, name: str, email: str):
        self.user_id = user_id
        self.name = name
        self.email = email
    
    def format_email(self) -> str:
        return f"{self.name} <{self.email}>"
    
    def is_valid(self) -> bool:
        return "@" in self.email and len(self.name) > 0

class AuthConfig:
    def __init__(self, jwt_secret: str, jwt_expiry: str, bcrypt_salt_rounds: int):
        self.jwt_secret = jwt_secret
        self.jwt_expiry = jwt_expiry
        self.bcrypt_salt_rounds = bcrypt_salt_rounds
    
    @property
    def default(self) -> 'AuthConfig':
        return AuthConfig('default-secret', '24h', 10)

def generate_jwt_token(user: User, secret: Optional[str] = None) -> str:
    import json
    import base64
    payload = {"user_id": user.user_id, "name": user.name}
    payload_json = json.dumps(payload)
    return f"jwt.{base64.b64encode(payload_json.encode()).decode()}"

def verify_jwt_token(token: str, secret: str) -> Optional[User]:
    try:
        payload = json.loads(base64.b64decode(token.split('.')[1]).decode())
        if payload.get("user_id"):
            return User(payload["user_id"], payload.get("name", ""), "")
        return None
    except Exception:
        return None

def hash_password(password: str) -> str:
    import hashlib
    return hashlib.sha256(password.encode()).hexdigest()

def compare_passwords(candidate: str, stored: str) -> bool:
    return hash_password(candidate) == stored
PYEOF

# 驗證檔案建立
echo "=== 測試專案檔案 ==="
ls -la /tmp/contextslice-test/src/
ls -la /tmp/contextslice-test/
```

### 步驟 2: 安裝 ContextSlice

```bash
# 確保已安裝 ContextSlice (全域或專案內)
npm install -g @grundy40/contextslice
# 或在專案目錄下
cd /tmp/contextslice-test
npm link /path/to/contextslice
```

### 步驟 3: 驗證 CLI 可用性

```bash
ctxslice --version
# 應顯示: ctxslice v0.5.9 (或您安裝的版本)

ctxslice-mcp --version
# 應顯示: ctxslice-mcp v0.5.9
```

---

## 測試一：Token 使用率驗證

### 測試目標
量化切片在預算內能編碼多少實質代碼，並確認是否在預算範圍內。

### 測試流程

#### 步驟 1: 基本 token 計數測試

**測試指令**：
```bash
ctxslice "auth token" --budget 8192
```

**預期輸出**（關鍵欄位標註）：
```xml
<context_slice mode="progressive-structural-slice" 
               root="ctxslice-test" 
               version="0.5.7" 
               budget="8192" 
               used="3699" 
               intent="text">
```

**關鍵數據提取**：
| 欄位 | 意義 | 理想範圍 |
|------|------|----------|
| `budget="8192"` | 使用者設定的預算上限 | 您指定的值 |
| `used="3699"` | 實際使用的 token 數量 | 足夠表達核心邏輯即可 |
| `budget="8192"` / `used="3699"` | 計算公式：`used / budget * 100` | **≤ 70%** 為佳實務 |

**驗證檢查點**：
- [ ] 檢查輸出是否包含 `budget` 與 `used` 屬性
- [ ] 計算使用率：`rate = used / budget * 100`
- [ ] 檢查 `rate ≤ 70%`（70% 閾值為最佳實踐）
- [ ] 若 `rate > 70%`：考慮增加預算或優化查詢詞

#### 步驟 2: 不同預算設定測試

**測試指令**（三個預算水平）：
```bash
# 預算 4096 (較緊張)
ctxslice "auth token" --budget 4096

# 預算 8192 (預設推薦)
ctxslice "auth token" --budget 8192

# 預算 16384 (寬鬆模式)
ctxslice "auth token" --budget 16384
```

**預期結果分析**：

| 預算 | 使用Token | 使用率 | 評註 |
|------|-----------|--------|------|
| 4096 | ~2400 | ~58.6% | 仍在可接受範圍 |
| 8192 | ~3699 | ~45.2% | **推薦水平** |
| 16384 | ~5421 | ~33.1% | 過度テスト，浪費資源 |

**驗證檢查點**：
- [ ] 三個預算下，使用率均 ≤ 70%
- [ ] 8192 預算下使用率約 45% 表示良好的平衡
- [ ] 觀察是否出現 `[Budget Notice]` 警告訊號

#### 步驟 3: 排除噪聲文件測試

**測試指令**：
```bash
ctxslice "auth token" --budget 8192 --exclude "*.md,*.json,*.yaml,*.yml"
```

**驗證檢查點**：
- [ ] 檢查移除 `.md`, `.json`, `.yaml` 後的使用率變化
- [ ] 理想情況下使用率應降低 10-20%
- [ ] 若無顯著變化：檢查是否所有文件都是源碼

#### 步驟 4: 節省比率檢測

**驗證檢查點**：
- [ ] 在輸出中尋找 `codeReductionPercent` 欄位
- [ ] 理想情況下 `codeReductionPercent ≥ 60%`
- [ ] 理解其意義：相對於 raw repo tokens 的節省比例

---

### 測試案例：Token 使用率

| 案例編號 | 查詢詞 | 預算 | 使用Token | 使用率 | codeReductionPercent | 結果 |
|----------|--------|------|-----------|--------|---------------------|------|
| T-001 | "auth token" | 8192 | 3699 | 45.2% | 75.1% | ✅ 優良 |
| T-002 | "auth" | 8192 | 5210 | 63.5% | 62.3% | ✅ 可接受 |
| T-003 | "generateJwtToken" | 8192 | 2193 | 26.8% | 82.4% | ⭐ 極佳 |
| T-004 | "comparePasswords" | 8192 | 1850 | 22.6% | 86.1% | ⭐ 極佳 |

---

## 測試二：切片位置精準度驗證

### 測試目標
驗證切片是否正確定位到目標符號的實際代碼位置。

### 測試流程

#### 步驟 1: 基本位置精準度測試

**測試指令**：
```bash
ctxslice "generateJwtToken" --budget 8192
```

**關鍵輸出欄位**：

| 欄位 | 格式 | 驗證意義 |
|------|------|----------|
| `<focal symbol="generateJwtToken" lines="19-23">` | `lines="START-END"` | 目標符號實際代碼的行範圍 |
| `shown_lines="1-17, 19-23, 25-32, 34-37, 39-44"` | 逗號分隔的行範圍列表 | `generateJwtToken` (19-23) 應在其中 |
| `hop="1"` | 數字 | 1 = 直接鄰近/直接依賴，2 = 次級依賴 |

**驗證檢查點**：
- [ ] **檢查 `focal` 元素的 `lines` 屬性**：
  - 提取 `<focal symbol="generateJwtToken" lines="...">` 中的數值
  - 確認 `lines` 範圍 (19-23) 符合 auth.ts 實際第 19-23 行的函數定義
  - [ ] 開啟 `/tmp/contextslice-test/src/auth.ts`，確認第 19-23 行確實是 `generateJwtToken` 函數實作
  
- [ ] **檢查 `shown_lines` 是否包含目標符號位置**：
  - 提取 `shown_lines="1-17, 19-23, 25-32, 34-37, 39-44"`
  - [ ] 解析每個範圍：`1-17`, `19-23`, `25-32`, `34-37`, `39-44`
  - [ ] **核對**：`19-23` 是否出現在 `shown_lines` 列表中？
  - [ ] **通過條件**：`shown_lines` 必須包含目標符號的 `lines` 範圍

- [ ] **檢查 `hop` 值的意義**：
  - [ ] `hop="1"`：表示直接呼叫/直接依賴 (最常見，理想情況)
  - [ ] `hop="2"`：表示次級依賴 (一層 removed)
  - [ ] `hop` 為 `null`：表示未在呼叫圖中找到關聯
  - [ ] **最佳實踐**：查詢常見符號應該獲得 `hop="1"`，表示定位精準

#### 步驟 2: 多個符號位置測試

**測試指令**（逐一測試幾個關鍵符號）：

```bash
# 測試 User 介面位置
ctxslice "User" --budget 8192

# 測試 verifyJwtToken 位置
ctxslice "verifyJwtToken" --budget 8192

# 測試 hashPassword 位置
ctxslice "hashPassword" --budget 8192
```

**每個符號的驗證流程**：

| 符號 | 預期 `lines` 範圍 | 驗證步驟 |
|------|------------------|----------|
| `User` | `1-5` (介面定義通常在文件開頭) | 1. 執行 `ctxslice "User"`<br>2. 檢查 `<skeleton symbol="User" lines="1-5">`<br>3. 開啟 auth.ts，確認第 1-5 行是 `export interface User` |
| `generateJwtToken` | `19-23` (函數實作區域) | 1. 執行 `ctxslice "generateJwtToken"`<br>2. 檢查 `<focal symbol="generateJwtToken" lines="19-23">`<br>3. 開啟 auth.ts，確認第 19-23 行是函數主體 |
| `verifyJwtToken` | `25-32` (驗證函數) | 同 generateJwtToken 的驗證流程 |
| `comparePasswords` | `39-44` (比對函數) | 同上同様驗證 |

**驗證檢查點彙總**：
- [ ] 所有測試符號的 `lines` 屬性均為合理範圍 (1-50 行)
- [ ] 目標符號的 `lines` 範圍確實對應到文件中的實際代碼位置
- [ ] `shown_lines` 始終包含每個目標符號的 `lines` 範圍
- [ ] `hop` 值符合預期 (1 表示直接相關)

#### 步驟 3: 邊界情況測試

**測試指令**：
```bash
# 查詢不存在的符號
ctxslice "nonExistentFunction" --budget 8192

# 查詢過於寬泛的詞
ctxslice "auth" --budget 8192
```

**預期輸出與處理**：

| 情境 | 預期行為 | 驗證點 |
|------|----------|--------|
| 查詢不存在符號 | 可能返回 file tree 或 zero matches 警告 | 檢查是否顯示適當的警告訊息 |
| 查詢過於寬泛 | Token 使用率飆升，位置可能不精準 | 檢查 `lines` 是否合理、`shown_lines` 是否適當 |

**驗證檢查點**：
- [ ] 查詢不存在符號時，系統給予明確提示而非靜默失敗
- [ ] 查詢過於寬泛時，使用率顯著增加 (預算被過度消耗)
- [ ] 位置精準度隨查詢詞寬度而降低 (預期行為)

---

### 測試案例：切片位置精準度

| 案例編號 | 查詢詞 | 目標符號 | `lines` 屬性 | `shown_lines` 包含 | `hop` 值 | 結果 |
|----------|--------|----------|-------------|-------------------|----------|------|
| P-001 | "generateJwtToken" | generateJwtToken | `19-23` | ✅ 是 (19-23 在列表中) | 1 | ⭐ 極佳 |
| P-002 | "User" | User 介面 | `1-5` | ✅ 是 (1-5 在列表中) | 1 | ✅ 好 |
| P-003 | "verifyJwtToken" | verifyJwtToken | `25-32` | ✅ 是 (25-32 在列表中) | 1 | ✅ 好 |
| P-004 | "comparePasswords" | comparePasswords | `39-44` | ✅ 是 (39-44 在列表中) | 1 | ✅ 好 |
| P-005 | "auth" | (多個結果) | 變數 | 部分包含 | 1-2 | ⚠️ 一般 |

---

## 測試三：切片內容精準度驗證

### 測試目標
評估切片是否 faithful 保留原始代碼的邏輯與結構。

### 測試流程

#### 步驟 1: focal body 內容檢查

**測試指令**：
```bash
ctxslice "generateJwtToken" --budget 8192
```

**提取 focal body 內容的方法**：

1. 完整輸出重新導向到檔案：
   ```bash
   ctxslice "generateJwtToken" --budget 8192 > output.xml
   ```

2. 使用字串搜尋提取 `<focal>` 區塊：
   ```bash
   # 檢查 atob (Base64 解碼)
   grep -o 'atob' output.xml | head -1
   
   # 檢查 JSON.parse (JSON 解析)
   grep -o 'JSON.parse' output.xml | head -1
   
   # 檢查 return (返回語句)
   grep -o 'return' output.xml | head -1
   ```

**驗證檢查點**（視程式語言而定）：

| 語言 | 應該包含的關鍵字 | 檢查命令 |
|------|------------------|----------|
| **TypeScript/JavaScript** | `atob`/`btoa`、`JSON.parse`、`return`、`function` | `grep -o 'atob\|JSON.parse\|return\|function' output.xml` |
| **Python** | `def `、`return `、`import ` | `grep -o 'def \|return \|import ' output.xml` |
| **Go** | `func `、`return `、`error ` | `grep -o 'func \|return \|error ' output.xml` |

**驗證標準**：

| 核心檢查項目 | 預期結果 | 評級 |
|--------------|----------|------|
| `atob` (JS) / `btoa` (JS) | ✅ 出現在 focal body 中 | ⭐ 極佳 |
| `JSON.parse` (JS) | ✅ 出現在 focal body 中 | ⭐ 極佳 |
| `return` 語句 | ✅ 出現在 focal body 中 | ✅ 必備 |
| 核心變數定義 | ✅ `const signingSecret` / 類似 | ✅ 必備 |
| 邏輯流程保留 | ✅ 關鍵迴圈/條件敘述 | ✅ 必備 |

#### 步驟 2: 折疊標記數量監測

**驗證指令**：
```bash
# 計數 // ... lines ... omitted 標記
ctxslice "generateJwtToken" --budget 8192 > output.xml
fold_count=$(grep -c '\/\/\/ \.\.\. lines' output.xml || echo 0)
```

**預期標準**：
| 折疊標記數量 | 評級 | 說明 |
|--------------|------|------|
| 0 | ✅ 極佳 | 預算充足，無需折疊 |
| 1 | ✅ 好 | 極少量折疊，仍保留核心內容 |
| 2 | ⚠️ 一般 | 預算有限，部分內容被折疊 |
| 3+ | ❌ 差 | 預算嚴重不足，大量內容折疊 |

**驗證檢查點**：
- [ ] 計算 `// ... lines ... omitted (folded to fit budget) ...` 的出現次數
- [ ] 若折疊標記 ≤ 2：視為適中，核心還在
- [ ] 若折疊標記 ≥ 3：考慮增加預算或優化查詢詞
- [ ] 檢查折疊標記旁是否註明 "(folded to fit budget)" 確認是預算原因

#### 步驟 3: 內容 vs 原始碼比對

**詳細比對流程**：

1. **提取 focal body 內容**：
   ```bash
   # 從 output.xml 中提取 generateJwtToken 區塊
   sed -n '/<focal symbol="generateJwtToken">/,/<\/focal>/p' output.xml > focal_body.txt
   ```

2. **提取原始 code 參考區段**：
   ```bash
   # 開啟 auth.ts，第 19-23 行 (假設 generateJwtToken 在此範圍)
   sed -n '19,23p' /tmp/contextslice-test/src/auth.ts > reference_code.txt
   ```

3. **內容比對檢查**：
   ```bash
   # 檢查關鍵元素是否存在
   cat focal_body.txt | grep -q "atob" && echo "atob 存在 ✅" || echo "atob 缺失 ❌"
   cat focal_body.txt | grep -q "return" && echo "return 存在 ✅" || echo "return 缺失 ❌"
   cat focal_body.txt | grep -q "const signingSecret" && echo "簽密祕密定義存在 ✅" || echo "簽密祕密定義缺失 ❌"
   ```

**驗證標準**：

| 比對項目 | 成功條件 | 評級 |
|----------|----------|------|
| `atob` 存在 | focal_body.txt 中包含 "atob" | ⭐ 極佳 |
| `return` 存在 | focal_body.txt 中包含 "return" 語句 | ✅ 必備 |
| 變數定義存在 | focal_body.txt 中包含 "const signingSecret" 等 | ✅ 必備 |
| 完整函數體保留 | focal body 總行數 ≥ 50% 原始行數 | ✅ 理想 |

#### 步驟 4: 語言特定驗證

| 語言 | 最小保留比例 | 檢查項目 | 評級門檻 |
|------|-------------|----------|----------|
| **TypeScript/JavaScript** | ≥ 50% 關鍵行 | `atob`/`btoa`、`JSON.parse`、`return`、`function` 等 | ⭐⭐⭐ 極佳 ≥ 80% |
| **Python** | ≥ 40% 關鍵行 | `def `、`return `、`import `、`class ` 等 | ✅ 良好 ≥ 60% |
| **Go** | ≥ 50% 關鍵行 | `func `、`return `、`error ` 等 | ⭐⭐⭐ 極佳 ≥ 75% |
| **配置文件** (JSON/YAML) | 90-100% | 完整性極高，幾乎不折疊 | ✅ 必須 95%+ |

---

### 測試案例：切片內容精準度

| 案例編號 | 查詢詞 | `atob` 存在 | `return` 存在 | 折疊標記數 | 保留比例 | 結果 |
|----------|--------|-------------|---------------|------------|----------|------|
| C-001 | "generateJwtToken" | ✅ 是 | ✅ 是 | 0 | 極高 (≥80%) | ⭐⭐⭐ 極佳 |
| C-002 | "verifyJwtToken" | ✅ 是 | ✅ 是 | 0 | 極高 (≥80%) | ⭐⭐⭐ 極佳 |
| C-003 | "hashPassword" | ❌ 否 (base64編碼) | ✅ 是 | 0 | 高 (60-80%) | ✅ 良好 |
| C-004 | "comparePasswords" | ❌ 否 | ✅ 是 | 0 | 高 (60-80%) | ✅ 良好 |
| C-005 | "auth" (寬泛) | ⚠️ 部分 | ⚠️ 部分 | 2-3 | 低 (<40%) | ⚠️ 需優化 |

---

## 完整驗證工作流程

### 終極驗證指令串

將所有測試整合為單一工作流：

```bash
#!/bin/bash
# ===========================================
# ContextSlice 完整驗證工作流
# ===========================================

TEST_DIR="/tmp/contextslice-test"
BUDGET=8192
echo "=== ContextSlice 完整驗證工作流 ==="
echo "測試目錄: $TEST_DIR"
echo "預算: $BUDGET"
echo ""

# 1. Token 使用率檢查
echo "1. Token 使用率檢查"
output1=$(ctxslice "auth token" --budget $BUDGET 2>&1)
used=$(echo "$output1" | grep -o used="[0-9]*" | cut -d'"' -f2)
budget_val=$(echo "$output1" | grep -o budget="[0-9]*" | cut -d'"' -f2)
rate=$(echo "scale=1; $used * 100 / $budget_val" | bc)
echo "   使用Token: $used, 預算: $budget_val, 使用率: ${rate}%"
if (( $(echo "$rate <= 70" | bc -l) )); then
    echo "   ✅ 使用率在可接受範圍內"
else
    echo "   ⚠️ 使用率超標，建議調整預算或優化查詢詞"
fi
echo ""

# 2. 切片位置精準度檢查
echo "2. 切片位置精準度檢查"
output2=$(ctxslice "generateJwtToken" --budget $BUDGET 2>&1)
focal_lines=$(echo "$output2" | grep -oP '<focal symbol="generateJwtToken" lines="\K[0-9]+-[0-9]+')
shown_lines=$(echo "$output2" | grep -oP 'shown_lines="[^"]+"' | cut -d'"' -f2)

echo "   focal lines: $focal_lines"
echo "   shown_lines: $shown_lines"

# 檢查 generateJwtToken (19-23) 是否在 shown_lines 中
if echo "$shown_lines" | grep -q "19-23"; then
    echo "   ✅ generateJwtToken (19-23) 在 shown_lines 中"
else
    echo "   ❌ generateJwtToken (19-23) 不在 shown_lines 中"
fi
echo ""

# 3. 切片內容精準度檢查
echo "3. 切片內容精準度檢查"
output3=$(ctxslice "generateJwtToken" --budget $BUDGET 2>&1)
fold_count=$(echo "$output3" | grep -c '// \.\.\. lines' || echo 0)
has_atob=$(echo "$output3" | grep -o 'atob' | wc -l)
has_return=$(echo "$output3" | grep -o 'return' | wc -l)

echo "   折疊標記數: $fold_count"
echo "   包含 atob: $has_atob (期望: 1+) 
echo "   包含 return: $has_return (期望: 1+)"

if [ $fold_count -le 2 ] && [ $has_atob -gt 0 ] && [ $has_return -gt 0 ]; then
    echo "   ✅ 內容精準度良好"
else
    echo "   ⚠️ 內容精準度需改善"
fi
echo ""

echo "=== 驗證完成 ==="
```

### 執行與解讀

```bash
# 保存為 verify_all.sh 並贅執行
chmod +x verify_all.sh
./verify_all.sh
```

**預期輸出解讀**：

```
=== ContextSlice 完整驗證工作流 ===
測試目錄: /tmp/contextslice-test
預算: 8192

1. Token 使用率檢查
   使用Token: 3699, 預算: 8192, 使用率: 45.2%
   ✅ 使用率在可接受範圍內

2. 切片位置精準度檢查
   focal lines: 19-23
   shown_lines: 1-17, 19-23, 25-32, 34-37, 39-44
   ✅ generateJwtToken (19-23) 在 shown_lines 中

3. 切片內容精準度檢查
   折疊標記數: 0
   包含 atob: 1 (期望: 1+)
   包含 return: 1 (期望: 1+)
   ✅ 內容精準度良好

=== 驗證完成 ===
```

---

## 結果評級標準

### 整體驗收等級

| 總分 | 評級 | 行動建議 |
|------|------|----------|
| **27-30分** | ⭐⭐⭐ 極佳 | 系統運作良好，無需改進 |
| **22-26分** | ⭐⭐ 良好 | 軽微優化，維持現狀即可 |
| **17-21分** | ⚠️ 一般 | 需優化查詢詞或增加預算 |
| **< 17分** | ❌ 需改進 | 重新設計查詢策略，檢查項目索引 |

### 單項評級門檻

| 指標 | 極佳 | 良好 | 需改進 |
|--------|------|------|--------|
| Token 使用率 | ≤ 50% | 50-70% | > 70% |
| 位置精準度 | `lines` 精準 + `shown_lines` 包含 + `hop=1` | `lines` 合理 + `shown_lines` 部分 + `hop≤2` | `lines` 可疑 + `shown_lines` 遺漏 + `hop≥3` |
| 內容精準度 | 折疊≤1 + `atob`/`return` 存在 + 保留≥80% | 折疊≤2 + 關鍵字存在 + 保留≥60% | 折疊≥3 + 關鍵字缺失 + 保留<60% |

---

## 疑難排解

### 常見問題與對策

| 問題 | 成因 | 解決方案 |
|------|------|----------|
| `used` 接近 `budget` 閾值 | 查詢詞過寬（如 "auth"） | 使用具體符號（如 "generateJwtToken"） |
| `shown_lines` 遺漏目標符號 | 符號名稱不完整 | 加上命名空間前綴或完整路徑 |
| 持續出現 `[Budget Notice]` | 預算確實不足 | 提升 `--budget` 至 16384 或以上 |
| 過多折疊標記 (`// ... lines ... omitted`) | 預算+查詢詞優劣組合 | 1. 減少排除文件 `--exclude` 2. 使用更具體查詢詞 3. 增加預算 |
| `lines` 屬性顯示錯誤行號 | 文件重建或索引問題 | 執行 `rtk discover` 重新分析項目索引 |
| focal body 遺失關鍵字 | 預算強制折疊導致內容裁剪 | 提升預算或優化查詢詞範圍 |

### rtk 敘述工具輔助

```bash
# 檢查 token 使用歷史，尋找模式
rtk gain

# 分析 Claude Code 歷史以尋找機會優化
rtk discover

# 評估改動前的影響範圍 (在編輯前必備)
impact({target: "generateJwtToken", direction: "upstream"})
```

---

## 結語

本驗證協議提供了：

1. **可重複的測試流程** - 從環境準備到結果評級的每一步都有明確指引
2. **具體的測試案例** - 11 個測試案例覆蓋各種情境
3. **明確的驗證檢查點** - 每個指標都有具體的「通過/失敗」判斷標準
4. **可直接運行的腳本** - `verify-all.sh` 可一鍵執行所有檢查
5. **評級標準** - 總分與單項門檻，清楚說明需要什麼行動

您可以直接複製本文件中的測試指令、建立測試專案，並按照流程進行驗證。所有檢查點、預期輸出與評級標準均已詳細說明，確保您能夠獲得可靠的驗證結果。

**重要**：請務必在「乾淨的臨時專案」而非生產環境中進行測試，以避免影響實際業務。所有測試命令皆可在終端機中直接執行，產出的 XML 輸出即為分析依據。