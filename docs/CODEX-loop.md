# 用 ChatGPT / Codex 接手桌面驗證

在可讀取本機 repo、執行 PowerShell 7 的 Codex 開啟專案。新對話可貼下面這段。

> 讀 AGENTS.md、最新 HANDOFF 和本機最新一輪 brief、writes、round。核對分支、安裝版、未復原操作和測試結果。接續第一個未完成步驟。逐項重現、先紅後綠、跑 gate。依本次授權提交、推送及重建。請獨立稽核 agent 驗證安裝版並回報證據與分數。每輪留下一份可續接的紀錄。

[Issue 13](https://github.com/romanticamaj/openphotoagent/issues/13) 有歷史分數、M1–M6 與程式位置。[第 150 輪交接](HANDOFF-loop-r150.md) 是原始快照。優先採用目前 Git、實際測試與稽核紀錄。不要把歷史指令中的憑證放進 URL、命令列或日誌。

## 1. 接手與驗證

在 repo 根目錄開 PowerShell。參考機需要 uv、pnpm、已安裝的工作區依賴與 PostgreSQL。其他位置可指定 OPAGENT_PG_BIN。完整 gate 包含 Ruff、三份產生檔、contracts、mypy、pytest、tsc、ESLint、Vitest。

```powershell
git status --short --branch
git log -3 --oneline
(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1MB
Get-ChildItem C:/t/audit -Filter 'round*.md' | Sort-Object LastWriteTime -Descending | Select-Object -First 3
pwsh -NoProfile -File tools/test-codex-gate.ps1
pwsh -NoProfile -File tools/test-codex-brief.ps1
pwsh -NoProfile -File tools/codex-gate.ps1 -CheckOnly
pwsh -NoProfile -File tools/codex-gate.ps1
"rc=$LASTEXITCODE"
```

預設選集為 r150。換題時在 PowerShell 裡傳陣列，Python 路徑從 repo 起算，Vitest 從 apps/web 起算。核對實際測試數與每一檔，預檢只驗路徑。保留完整錯誤，不要只擷取最後一行。

```powershell
& ./tools/codex-gate.ps1 -PyTests @('apps/api/tests/ask','packages/assistant') -WebTests @('src/features/viewer/LightboxFaces.test.tsx','src/features/viewer/LightboxKeys.test.tsx')
```

至少 8 GiB 可用記憶體且無稽核在跑才執行 r150 gate 或建置。資源不足就等待，工作若遭終止先查明原因。改斷詞或字表要按 issue 13 §3.2 驗證 100 筆 golden 與版本。選集不能代替全量 CI 或發版驗收。

## 2. 提交與桌面建置

確認本次完整 gate 的 GATE-OK、rc=0 和 git diff --check。分開提交產品與工具，核對遠端與身分，限 feat/v1.0，推後用 git ls-remote origin refs/heads/feat/v1.0 比對 HEAD。不要套用歷史作者資訊到新工作。

參考機的 C:/t/build.ps1 固定從 D:/projects/openphotoagent 建置。核對路徑、乾淨狀態、記憶體與稽核程序後執行下列命令。建置期間凍結檔案。使用 -NoInstall 避免原腳本強制結束所有同名程序。

```powershell
pwsh -NoProfile -File C:/t/build.ps1 -NoInstall
```

成功後核對 NSIS 產物和版本。確認沒有其他 session 使用 app，才在授權下安裝並啟動。參考機的 C:/t/launch.ps1 -Install 會輸出 log，請只顯示安裝 exit、程序狀態等安全欄位。確認安裝 exit=0、服務就緒、實際安裝程式碼、CDP 9333 的頁面為 http://tauri.localhost。任何一項未證實都不要標成已驗收。

## 3. 稽核與下一輪

已有 brief 就直接使用。新一輪先將本輪測試 ID、變更、驗證方式、未解事項、限制、計時樣本、回歸清單、分區評分和最優先修正要求寫入本機 changes 檔。先預覽，核對後才加 -Save。這個例子需要自行準備 changes151.md。

```powershell
$changes = Get-Content -Raw C:/t/audit/changes151.md
./tools/codex-brief.ps1 -Round 151 -Changes $changes
./tools/codex-brief.ps1 -Round 151 -Changes $changes -Save
```

將輸出的提示交給獲准操作 app 的獨立稽核者。固定規則見 [範本](audit-template.md)。稽核只連本機測試版，先確認唯一正確頁面與測試圖庫，禁止將照片、截圖、憑證或個資送往外部。只能在本輪專屬位置記錄，不能覆蓋舊資料。自測與獨立稽核分列，無法驗證的項目明記未測。

逐筆比對 writes 與復原後狀態。未復原先處理，不開始下一輪。讀 round 的 Top 5，重現並核實計時，逐項 TDD。四項總分目標各 ≥9，人物、問 AI、設定各 ≥8。交接記錄分支、SHA、變更、測試選集與結果、安裝版本、復原狀態、未測項與下一步。
