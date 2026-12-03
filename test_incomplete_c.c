// 測試檔案：測試不完整的 C 語言程式碼

int add(int a, int b) {
    return a + b;
// 缺少關閉大括號

void multiply(int x, int y) {
    return x * y;
}

int main() {
    int result = add(1, 2);
    int product = multiply(3, 4);
    printf("Result: %d, Product: %d\n", result, product);
    return 0;
}