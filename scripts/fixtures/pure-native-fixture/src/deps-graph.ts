// 建構函式依賴圖：nodes 與 edges 描述每個符號的依賴關係
export interface GraphNode {
  id: string;
  label: string;
}

// 把符號清單轉換成依賴圖節點
export function buildGraph(symbols: string[]): GraphNode[] {
  return symbols.map((s) => ({ id: s, label: s }));
}

// 計算依賴關係的邊數
export function countEdges(nodes: GraphNode[]): number {
  return nodes.length > 1 ? nodes.length - 1 : 0;
}
