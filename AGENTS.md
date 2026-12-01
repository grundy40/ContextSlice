
## ContextSlice 建議（Read / Explore）

找程式碼、看實作細節時，建議優先使用 `mcp__context-slice__get_context_slice`（省 Token 讀切片）：

- `projectPath`：專案根目錄絕對路徑（例如 `D:\src\contextslice\contextslice-studio`）
- `query`：使用英文函式名稱、檔案關鍵字或混合詞彙
- `budget`：預設 8000
- 如需更多實作細節，可再用 `expand_skeleton_cluster` 局部展開特定符號

> 這是建議而非強制：根據任務需要，也可直接使用 Read 工具讀取檔案。
