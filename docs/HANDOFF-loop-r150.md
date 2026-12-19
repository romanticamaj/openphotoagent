# 交接：對抗驗證迴圈，第 150 輪（2026-12-19）

> 完整的 harness、規則、里程碑 M1–M6 與程式碼地圖在 GitHub issue #13：
> https://github.com/romanticamaj/openphotoagent/issues/13
> 本檔只補 issue #13 之後的狀態：第 150 輪做到哪裡、下一步怎麼接。

## 1. 目前狀態

- 分支：`feat/v1.0`，最後一個 commit 是 `cbad56b`（第 149 輪的修正）。
- 第 150 輪（M1、M2）的程式碼、測試和文件**都寫好了，但還沒 commit**，因為 gate 還沒拿到 rc=0。
- 未 commit 的檔案：
  - `apps/api/src/opagent_api/ask.py`
  - `apps/api/tests/ask/test_ask_api.py`
  - `apps/web/src/features/viewer/Lightbox.tsx`
  - `apps/web/src/features/viewer/LightboxFaces.test.tsx`
  - `docs/09b-test-cases-v0.2-plus.md`
  - `docs/DECISIONS.md`（ADR-0058）
  - 本檔

## 2. 第 150 輪改了什麼

### M1：問 AI 讀懂問題（ADR-0058）

- **ASK-RET-005**：問句詞和填充詞不再拿去比對文字，例如「那、呢、嗎、有哪些、拍了什麼」。
  - 實作在 `searchable()`，用到 `QUESTION_WORDS` 和 `EMPTY_WORDS`。
  - 「部分符合」的檢查 `rest_words` 改用 `text_q`，不再用 `p["text"]`。
- **ASK-RET-006**：找到照片時一定回一句「找到 N 張。」。
  - 問「拍了什麼」或「有哪些」，而且只有日期或人物條件時，會用 `list_facets` 取前三個標籤，回答「主要是貓（5 張）、狗（1 張）」。
- **ASK-AGG-001**：新增路由 `most`，處理「哪個月／哪一年拍最多（最少）」。
  - 用 `list_facets` 的 month 或 year 統計來回答，再以那段時間呼叫 `search_photos` 顯示照片。
  - `list_facets` 的 limit 上限是 100：設 500 會得到 INVALID_ARGUMENT。
  - 「最少」只在這 100 個值裡挑，這個限制寫在 ADR-0058。

### M2：燈箱的人臉提醒擋住滑鼠（SHARE-048）

- 在暗底上按下滑鼠時呼叫 `preventDefault`，焦點留在提醒裡。
- 提醒開著時，`onKey` 只處理提醒：
  - → 不換照片；
  - Tab 把焦點送回提醒；
  - Esc 只關提醒，不關燈箱。
- 測試以「分享的呼叫次數沒變」來斷言，因為 `sh.share` 在前面的測試已經被呼叫過。

### 已驗證到哪裡

- 四個新測試都先確認失敗在預期的斷言上，修好後通過。
- 問 AI 的 51 個測試、`LightboxFaces` 的 5 個測試全綠。
- 上一次 gate（`/c/t/gate157.log`）：
  - ruff、產生檔一致性、contracts、mypy 都通過；
  - pytest 220 passed；
  - vitest 印出 `Tests no tests`，結果 rc=1。
- **rc=1 的原因已查到**：我傳了 `src/features/viewer/Lightbox.test.tsx`，但這個檔案不存在。viewer 底下實際有：
  - `LightboxEdit.test.tsx`
  - `LightboxFaces.test.tsx`
  - `LightboxKeys.test.tsx`
  - `LightboxShare.test.tsx`

## 3. 下一個 session 的第一步（依序）

1. 確認可用記憶體 ≥ 8 GB（交接時是 26.7 GB），而且沒有稽核 agent 在跑。
2. 跑 gate，前景執行，vitest 路徑要相對於 `apps/web`：
   ```bash
   export OPAGENT_PG_BIN="$LOCALAPPDATA/Programs/OpenPhotoAgent/pg/bin"
   bash /c/t/gate.sh apps/api/tests/ask packages/assistant apps/api/tests/faces/test_faces_api.py apps/api/tests/mcp \
     -- src/features/viewer/LightboxFaces.test.tsx src/features/viewer/LightboxKeys.test.tsx src/features/viewer/LightboxShare.test.tsx \
     > /c/t/gate158.log 2>&1; tail -5 /c/t/gate158.log
   ```
   - 必須看到 `GATE-OK` 和 `rc=0` 才能 commit。
   - 記憶體吃緊時，可以先拿掉 `apps/api/tests/mcp`。這組在 gate157 已經通過。
3. Commit，訊息如下：
   ```
   fix(api,web): 問 AI reads the question; the faces dialog keeps the mouse out

   Tests: ASK-RET-005, ASK-RET-006, ASK-AGG-001, SHARE-048
   Refs: 11#98

   Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
   Claude-Session: https://claude.ai/code/session_01SAenJ4nzrVb8CyAL3mMSH2
   ```
4. Push。不要 push 到 main，也不要把 token 印出來：
   ```bash
   TOK=$(gh auth token --user romanticamaj) && timeout 300 git -c credential.helper= push -q "https://x-access-token:${TOK}@github.com/romanticamaj/openphotoagent.git" feat/v1.0 2>&1 | sed "s/${TOK}/***/g"; unset TOK
   ```
5. 重建：`pwsh -NoProfile -File C:/t/build.ps1 > /c/t/build150.log`。可用記憶體要 ≥ 8 GB，而且稽核 agent 沒在跑。
6. 啟動第 150 輪稽核。簡報已寫好：`C:/t/audit/brief150.md`。給 subagent 的指示：
   > Read C:/t/audit/brief150.md and carry it out exactly. Its hard rules are absolute. Log every write in C:/t/audit/writes150.md and nowhere else. Write the report to C:/t/audit/round150.md. Reply with that path and the four scores.
7. 讀 `round150.md`，依 issue #13 §5 的迴圈繼續：
   1. 修正：先寫回歸測試，確認是紅，再修到綠；
   2. 跑 gate；
   3. commit 並 push；
   4. 重建；
   5. 寫下一輪的 brief，再啟動稽核。

## 4. 之後的里程碑（細節見 issue #13 §6）

- **M3 人物**：審核佇列和人物頁的數字對不上；「另有 6 張沒把握」；沒有合併建議。
- **M4 設定**：把「設定」做成總覽頁；釐清「系統」和「環境檢查」的分工；修正模型頁的用語。
- **M5 搜尋**：多詞查詢的部分符合計數，例如「教室 畫畫」得到 133；「公園」和 park 的建議詞。
- **M6 其他**：裁切的自由把手；只有小臉時的提示；節日詞和「煮湯」沒有建議；「跳房子」的雜訊分組。

## 5. 不可省略的規則（摘要，完整版見 issue #13 §3）

- 嚴格 TDD。不刪測試、不 skip、不弱化斷言。改規格要寫 ADR，並同步 09a 或 09b。
- 設計取捨交給審議 sub-agent。不弱化 CLAUDE.md §4 的不變量。
- 稽核簡報的硬規則每一輪都要原樣保留：
  - 不描述照片裡的人；只用測試A／B／C 稱呼；不命名，也不確認或否認人臉；
  - 不核准計畫；人臉對話框一律按「取消」；
  - 只允許列出的可復原寫入，每一筆都要記錄並復原。
- 回覆使用者用繁體中文。不停止別的 session 的行程。稽核 agent 執行中不要重建。
- 寫程式時用 Write 工具寫 Python 腳本再執行，不要用 heredoc 跳脫。
- 要看中文輸出時，加上 `PYTHONIOENCODING=utf-8`。
