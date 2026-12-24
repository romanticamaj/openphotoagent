# 用合成照片與影片試用 OpenPhotoAgent

體驗匯入、搜尋和整理之前，可以先準備一組不含私人影像的教學資料。工具只讀取專案內建的 [12 格合成圖](../../apps/web/src/features/onboarding/travel.webp)。它不掃描圖庫、不啟動應用程式，也不連網下載模型或解碼器。

## 一行產生範例

在已安裝專案相依套件的開發環境中，從專案根目錄執行以下指令。請把最後一個參數換成自己想建立的**新目錄**，上一層目錄必須已存在。

```sh
uv run --offline --no-sync python tools/make_demo.py "./photoagent-demo"
```

若尚未建立開發環境，先依 [專案說明](../../README.md) 準備 Python，執行 `uv sync --all-packages --frozen` 安裝相依套件。首次安裝可能需要網路。之後可離線執行產生器。

看到 `DEMO-OK` 後，打開剛建立的資料夾。

| 位置 | 內容 | 用法 |
| --- | --- | --- |
| `Library/` | 12 張 362 × 362 的 JPEG，2025 年 4、8、12 月各 4 張 | 加入為唯讀來源 |
| `Library/Clips/` | 若影片工具可用，另有三段 6 秒、無聲的 MP4 | 在「影片」為同一個來源建立索引 |
| `Sorted/` | 空白目錄 | 只作為整理計畫的可寫入目標 |
| `demo.json` | 相對路徑、合成日期、影片狀態與預期時間碼 | 教學或測試時對照結果 |

產生器會拒絕任何既有目標，即使它是空白資料夾。第二次執行時請改用另一個新名稱。若寫入時發生目錄或檔名衝突，工具會停止，已經寫入的資料會留在原處。

## 在應用程式中試用

1. 從匯入頁加入 `Library`。只選這一層，讓 `Sorted` 留在來源之外。照片會先出現在圖庫中。可試著搜尋 `07-window-cat.jpg`，或在本機模型就緒、索引完成後查看分類。
2. 開啟「影片」，選擇同一個來源，按「建立影片索引」。試搜 `Morning`、`Coast` 或 `Clips`。若只想測試文字與日期，可先關閉「搜尋相似畫面」。修改日期限定 2025 年 8 月時，這組測試片中只會留下 `Coast.mp4`。
3. 點開其中一部影片，用左右方向鍵切換預覽。影片由固定測試圖組成，每張維持 2 秒。下表是按時間點預期看到的內容。
4. 開啟「整理」，指定來源 `Library` 和可寫入目標 `Sorted`，選擇「依日期（不使用 AI）」與複製，產生計畫。使用預設路徑規則時，應預覽 12 張照片，分到 `2025/2025-04/`、`2025/2025-08/`、`2025/2025-12/`。影片不會混入照片整理計畫。
5. 展開各資料夾核對檔名。預覽階段的 `Sorted` 仍是空的。若只想練習預覽，按「捨棄計畫」。實際輸出需要使用者另外核准。

| 檔名 | 0.6 秒 | 3 秒 | 5.4 秒 |
| --- | --- | --- | --- |
| `Morning.mp4` | 咖啡和可頌 | 窗邊的貓 | 夜晚燈籠 |
| `Coast.mp4` | 海浪 | 海岸列車 | 日落帆船 |
| `Colours.mp4` | 紅色 | 綠色 | 藍色 |

**比較日期依據** 先清除搜尋和日期範圍。選「只看建立日期」，應有 `Coast.mp4`（2024 年 8 月）和 `Morning.mp4`（2024 年 4 月）。切換「優先建立日期」，只記錄了修改日期的 `Colours.mp4`（2025 年 12 月）也會出現。選回「修改日期」，三部影片都落在 2025 年。可在影片詳情核對原始欄位。這組日期刻意相隔一年，便於示範為何建立日期和修改日期可能不同。

若已安裝支援畫面比對的本機搜尋模型，更新索引後開啟「搜尋相似畫面」，試搜「貓」或「列車」。上表可用來核對命中的時間。實際排名和命中取決於模型與門檻，請勿把沒有命中當作影片沒有該畫面的證據。

## 影片選項與排查

| 參數 | 行為 |
| --- | --- |
| `--videos auto` | 預設值。工具可用時建立三部影片，否則只產生照片並說明原因 |
| `--videos off` | 只產生照片，完全不啟動 FFmpeg |
| `--videos on` | 必須產生三部可預覽的影片。若工具缺少或編碼失敗，不建立目標資料夾 |

`decoder_missing` 表示 PATH 中缺少 `ffmpeg` 或 `ffprobe`。`decoder_unsupported` 表示版本不支援安全的檔案控制碼讀取，或無法完成檢查。`encode_failed` 表示編碼或預覽驗證未完成。兩個程式都必須支援 `fd` 協定，FFmpeg 還需包含 MPEG-4 編碼器與 `lavfi`。可分別執行 `ffmpeg -protocols` 和 `ffprobe -protocols` 查看。

Windows 如需另行安裝，可自行執行 `winget install --id Gyan.FFmpeg -e --source winget`。安裝後請開新的終端機，完全退出 OpenPhotoAgent（含系統匣）再開啟。用新目標執行產生器，原有的範例目錄會保持不變。

## 開發者驗證

### 在隔離圖庫跑完照片與影片搜尋

已安裝 PostgreSQL、pgvector、FFmpeg 和 FFprobe 的開發環境可以直接執行 [混合來源驗證](../../tools/demo_smoke.py)。它在新的暫存目錄建立資料庫與範例，只讓 Worker 讀取範例來源，不需要本機應用程式正在執行。每次重跑都產生新的 12 張照片與 3 部影片。

```powershell
# 若 PostgreSQL 已由 Windows 桌面版安裝，可使用其程式所在目錄
$env:OPAGENT_PG_BIN = "$env:LOCALAPPDATA/Programs/OpenPhotoAgent/pg/bin"
uv run --offline --no-sync python tools/demo_smoke.py
```

也可指定其他含 `initdb`、`pg_ctl` 和 pgvector 的 PostgreSQL 安裝。執行時請使用已安裝相依套件的帳號。看到 `DEMO-INDEX` 時核對 `photos=12`、`thumbnails=12`、`videos=3`、`frames=9` 與 `unchanged=true`。程式會核對來源與月份、解碼 API 回傳的 WebP，最後再檢查所有範例檔案的校驗值。正常收尾且專用資料庫關閉後會印出 `DEMO-SMOKE-OK`。

### 用自己的瀏覽器查看

若已有 `apps/web/dist` 的建置結果，可加 `--serve 600`。要更新前端時，先在另一個步驟完成建置。

```powershell
uv run --offline --no-sync python tools/demo_smoke.py --serve 600
```

開啟 `DEMO-READY` 列出的本機網址，從「照片」看三個月份，再點「影片」。搜尋 `Coast` 應有一部，點進去能用方向鍵查看三個時間點。展示環境使用隨機連接埠，只提供範例瀏覽與搜尋。它沒有一般登入機制，同一台電腦的其他本機程式也可能讀到公開的合成素材。請勿轉發連接埠或把它當成個人圖庫伺服器。新增來源、下載模型、核准計畫及變更檔案都不開放。

秒數可設 1 到 3600，從 `DEMO-READY` 開始計時。到期會自動關閉。若要提早結束，可在另一個 PowerShell 視窗使用 `New-Item -ItemType File -Path '本次 DEMO-STOP 後列出的完整路徑'`，或在執行中的終端機按 Ctrl+C。請讓程式正常清理自己的暫存目錄。

### 選用已安裝的模型

若 OpenPhotoAgent 已有內建 SigLIP2 SO400M 384 的釘選 ONNX 權重，可指向它的模型根目錄（`hf` 的上一層）。只使用 CPU，不會自動下載權重。缺少檔案、大小或 SHA-256 不符時，驗證會停止。記憶體有限的環境可先省略 `--model-dir`。

```powershell
uv run --offline --no-sync python tools/demo_smoke.py --model-dir "$env:LOCALAPPDATA/OpenPhotoAgent/models" --serve 600
```

`category_top2` 是 12 個候選類別中每張照片的前兩名，不會把標籤寫回照片。`searches` 列出「貓、列車、咖啡、帆船、燈籠、海浪」六個詞的實際查詢結果。`photos` 保留前三筆照片，`photo_rank` 記錄對應照片在這次回傳結果中的名次，第一名為 1，沒有命中時為 `null`。`videos_ms` 列出影片檔名與命中時間（毫秒），第一名及時間點需符合上表。例如「貓」應為 `Morning.mp4` 的 3000 毫秒，「帆船」應為 `Coast.mp4` 的 5400 毫秒。這些樣本用於核對流程，無法推估私人圖庫的準確率。

### 其他測試

- `uv run --offline --no-sync python -m pytest -q tools/test_make_demo.py` 檢查檔案衝突、日期與影片降級。
- `uv run --offline --no-sync python -m pytest -q tools/test_demo_smoke.py` 檢查資料庫、權重、展示權限和釋放連接埠。
- `uv run --offline --no-sync python tools/make_demo.py "./demo-with-clips" --videos on` 實際使用 FFmpeg 產生並解碼三部影片，不需要私人圖庫。
- 另有 [獨立影片測試](../../tools/video_smoke.py)。已準備 PostgreSQL、pgvector、Playwright Chromium 和網頁相依套件的環境，可設定 `OPAGENT_PG_BIN` 並執行 `uv run --offline --no-sync python tools/video_smoke.py --ui`。這個測試使用另一組臨時合成資料，驗證桌面與窄螢幕畫面、API、Worker、時間碼和原檔完整性。
- 需要教學截圖時，先設定環境變數 `OPAGENT_VIDEO_CAPTURE=1`，再執行上述 `--ui` 指令。測試會把合成影片的畫面放到新的暫存資料夾，並在 `VIDEO-UI-CAPTURE` 後列出位置。預設不儲存截圖。
