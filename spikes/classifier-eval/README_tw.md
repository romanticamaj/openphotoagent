# 台灣照片集：人工確認類別

分類樹標籤不可靠（見 `docs/research/classifier-eval-tw-2026-12.md` §3）。這三步讓人逐張說出正確類別，再用人的答案重算第一關規則。

指令都在 repo 根目錄執行。

## 1. 產生頁面

```powershell
python spikes/classifier-eval/review_tw.py --set p80
```

- `--set p80`：「出貨文字，機率 ≥ 0.80」接受的 119 張（最先做這一組）。`--set all`：全部 818 張。
- `--limit N` 只取前 N 張；`--out 路徑` 改輸出位置（不能在 repo 內）。
- 頁面寫到 `C:\t\clf-eval\tw\review.html`，圖片用相對路徑指向 `C:\t\clf-eval\tw\images\`。只用標準函式庫，不連網路。

## 2. 標註

用瀏覽器開啟 `file:///C:/t/clf-eval/tw/review.html`。

| 按鍵 | 動作 |
|---|---|
| `1`–`9`、`0`、`Q`、`W` | 選類別（鍵位寫在每個按鈕上） |
| `Enter` | 分類樹是對的 |
| `S` | 不確定 |
| `Backspace` | 上一張 |
| `←` `→` | 只換張，不作答 |

答案存在瀏覽器的 localStorage（每一組、每一版清單各自一份），關掉再開會接著做。做完按「下載結果」，得到 `human_labels_tw.csv`（欄位：`file`、`sha256_of_thumbnail`、`human_label`、`tree_label`；「不確定」記為 `unsure`）。換瀏覽器或換電腦時，用「匯入先前的結果」讀回這個檔。

## 3. 套用

把下載的檔案放到 `spikes/classifier-eval/human_labels_tw.csv`（或把路徑當參數），然後：

```powershell
.venv\Scripts\python.exe spikes/classifier-eval/apply_human_labels.py
```

每條固定規則印一列：接受幾張、其中有人工答案的幾張、對人工答案錯幾張、Wilson 95% 區間，以及是否符合「錯誤 ≤ 2% 且上界 ≤ 5%」。規則接受的照片還沒全部標完時，那一欄顯示 `incomplete`。這一步需要 `C:\t\clf-eval\tw\out\` 裡的向量快取（`eval_tw.py embed` 產生）。

## 授權

圖片留在 repo 外面（`C:\t\clf-eval\tw\images`），repo 只放清單 `manifest_tw.csv` 與逐檔的作者、授權、來源連結 `ATTRIBUTION_tw.md`。產生的 `review.html` 只引用本機圖片，不內嵌、不複製；請不要把它或圖片放進 repo 或公開分享。`human_labels_tw.csv` 只有檔名、雜湊與類別，可以放進 repo。
