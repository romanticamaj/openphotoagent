# CLAUDE.md — OpenPhotoAgent 開發指南與 Session Handoff

> 給在這個 repo 工作的 AI coding agent（Claude Code）與人類貢獻者。**每個 session 開始時先讀完本檔**，再依任務讀對應的規格章節。
> 最後更新：2026-11-01（規劃階段完成，進入實作）｜目前版本：`v0.0.1`（Design Preview）｜下一個目標：**M0 spike → `v0.1.0` 桌面 MVP**

---

## 1. 專案一句話

**OpenPhotoAgent**：Apache-2.0 純開源（不收費、沒有商業版）的照片 AI。它在使用者自己的電腦／GPU 上替照片產生 caption、tag、分類，並辨識人臉，**安全地自動整理到指定資料夾**；提供精美的 React viewer、混合搜尋、「AI 問照片」，也透過 **MCP** 讓第三方 AI 搜尋照片。交付形態有兩種：**跨平台桌面執行檔**（Tauri 2 + Python sidecar），以及 Docker 自架。

| Killer 功能 | 版本 |
|---|---|
| ① 照片自動分類到指定資料夾（dry-run → 核准 → 執行 → 可 undo） | **v0.1** |
| ② 人臉找照片 | v0.2 |
| ③ AI 問照片 | v0.3 |

核心能力：模型管理、環境醫生（每個被擋住的操作都要給修復 CTA）、**每個長操作都要顯示預估時間與經過時間**、批次處理、MCP（關鍵字／label／latent space 搜尋）、精美的照片 viewer。

---

## 2. 規格地圖（Source of Truth）

規格都在 `docs/`，以繁體中文撰寫。**當規格之間互相衝突時，優先序是 11 > 08 > 06／07／10 > 00–05**，因為較新的審查會覆蓋較舊的假設。

| 文件 | 內容 | 什麼時候讀 |
|---|---|---|
| `docs/11-feature-coverage-review.md` | **107 條能力的覆蓋矩陣、v0.1 驗收清單（DoD，§5）**、待決事項 | 每次選工作前 |
| `docs/09-tdd-and-test-suite.md` | **TDD 流程、測試替身、CI、M0 實驗、v0.1 切片順序（§7）** | 每次寫測試前 |
| `docs/09a-test-cases-v0.1.md` | v0.1 的 606 條測試案例（ID、輸入、預期、對應能力） | 實作 v0.1 時 |
| `docs/09b-test-cases-v0.2-plus.md` | v0.2 之後的 234 條測試案例 | v0.2 之後 |
| `docs/08-desktop-packaging-and-final-review.md` | **最新決策總表（§0）**、桌面進程模型、嵌入式 PG、runtime 矩陣、runtime pack、安裝與更新、路線圖（§9） | 架構與打包 |
| `docs/02-system-architecture.md` | 資料模型、Job 生命週期、API、Worker 協定、路徑沙箱、output executor、monorepo；**§10 是審查後的增補** | 後端 |
| `docs/03-inference-layer.md` | Model Registry、`InferenceService`／adapter、三種任務策略、VRAM、benchmark；**§10 是增補** | 推論 |
| `docs/06-models-environment-operations.md` | 模型管理、下載管理、環境醫生、**Preflight 與修復 CTA（§4，含錯誤碼目錄）**、**Operation 與 ETA（§5）** | 任何長操作或可能失敗的操作 |
| `docs/04-control-panel-ux.md` | 頁面 wireframe、設計系統（「暗房裡的燈箱」）、前端技術棧；**§8 是增補** | 前端 |
| `docs/10-photo-viewer-and-ask-ai.md` | Viewer（網格、scrubber、Lightbox、比較、地圖）與 AI 問照片 | viewer、Ask |
| `docs/05-search-and-mcp.md` | 混合搜尋、繁中斷詞、MCP server（tools、scope、核准、prompt injection）；**§11 是增補** | 搜尋、MCP |
| `docs/07-face-recognition.md` | 人臉 pipeline、模型與授權、分群、隱私 | v0.2 人臉 |
| `docs/00-master-plan.md` | 總覽與跨文件裁決 | 需要全貌時 |
| `docs/01-prior-art-and-naming.md`、`docs/research/voicebox-study.md` | 競品調查、voicebox 參考（MIT，可借用程式碼，需附 NOTICE） | 參考 |
| `VERSIONING.md`、`CHANGELOG.md` | SemVer、release-please 流程 | 發版 |

---

## 3. 已定案的決策（不要重新討論，除非使用者要求）

| 主題 | 決策 |
|---|---|
| 授權 | Apache-2.0；純開源社群專案，沒有付費版 |
| 名稱 | 產品 OpenPhotoAgent；CLI **`opagent`**；環境變數前綴 **`OPAGENT_`** |
| 交付 | 桌面優先（Windows／macOS arm64／Linux），加上 Docker all-in-one；自架 control plane 在 v0.5 |
| 桌面架構 | Tauri 2（Rust 殼）+ React 19／Vite 前端（同一份程式碼也輸出 Web build）+ Python FastAPI sidecar（api + worker）|
| 資料庫 | **只用 PostgreSQL 17 + pgvector**，桌面版也內嵌；不做 SQLite 雙後端。佇列用 `SKIP LOCKED`，通知用 `LISTEN/NOTIFY` |
| 推論 | **llama.cpp（大型 VLM，GGUF）+ ONNX Runtime（SigLIP2、人臉）** 是跨平台主軸；vLLM／MLX／torch 屬於 v0.4 的進階 runtime pack |
| 預設模型（16GB） | Qwen3-VL-8B GGUF（依 VRAM 分檔）+ SigLIP2 so400m（ONNX）；人臉用 YuNet + AuraFace（Apache／MIT，可隨安裝包散布） |
| 安裝包 | ≤ 200 MB（目標 150 MB），內含 CPU／Metal／DirectML／CoreML 能力；CUDA／ROCm 等以簽章過的 runtime pack 按需下載 |
| 使用模式 | 桌面版預設單人、免登入；API 只綁 `127.0.0.1`，並用每次啟動產生的 launch token 保護 |
| MCP | 桌面版走 stdio（v0.2），HTTP + OAuth 在 v0.5；本機 PAT 預設**不含** `photos:media`；`organize:apply` **永遠不發給** MCP token |
| 整理動作 | 預設**複製**；move 要二次確認；v0.2 新增 `trash`（移到 `.opagent-trash/`，可 undo） |
| 人臉 | 預設關閉，需要明確 opt-in；只在本機計算；非商用授權的權重（InsightFace）只能讓使用者自行同意後下載，**不得打包進 repo 或安裝包** |
| 路線圖 | M0 spike → v0.1 自動分類到資料夾 → v0.2 人臉 + 混合搜尋 + MCP → v0.3 問照片 + watch folder → v0.4 生態 → v0.5 control plane → v1.0 |

---

## 4. 不可違反的不變量（Invariants）

違反任一條，都視為 P0 bug。相關測試**不得隔離或跳過**（見 09 §1.6）。

1. **只有 Worker 能碰原檔與 GPU。** `apps/api` 不得 import `fs-sandbox` 或 `inference-*`，CI 用 import-linter 強制檢查。
2. **路徑一律走 SafePath**（「root 別名 + 相對路徑」）：遇到 `..`、絕對路徑、symlink 逃逸、Windows 保留名一律拒絕。新增 root 只能由使用者在 app 內操作，REST 和 MCP 都不開放。
3. **檔案變更一律走「計畫 → 核准 → journal → 執行」。** move 必須先 copy、驗證 hash，再刪原檔；任何一步當機都要能恢復，而且 **0 個檔案遺失**；每個操作都能 undo。
4. **預設設定下，原檔的內容與 mtime 不變。**
5. **MCP 和 AI 問照片都不能自行套用檔案變更**，只能產生計畫，由人在 UI 核准。
6. **照片中的文字、EXIF、檔名一律視為不可信資料**（防 prompt injection）。
7. **推論快取鍵 = (asset content hash, config hash, model fingerprint)**；門檻不算在 hash 裡，調整門檻不會觸發重新推論。
8. **每個可能失敗的操作都要先跑 preflight**；被擋住時要顯示原因和至少一個修復 CTA。禁止「只有 disabled、沒有理由」的按鈕，ESLint 規則 `opa/no-bare-disabled` 會檢查。
9. **每個長操作都是 Operation**：開始前給預估，執行中顯示 ETA（rough／precise／stalled）、經過時間（扣除暫停時間）和等待原因；狀態要持久化，重啟後仍看得到。
10. **只接受 `safetensors`／`gguf`／`onnx` 權重**；拒絕 pickle（`.bin`），`trust_remote_code` 必須經過明確確認。
11. 測試與 `packages/core` 裡**禁止直接讀取時間**，例如 `time.time()`、`datetime.now()`、`sleep`；一律使用 `Clock` 介面或 FakeClock。

---

## 5. 開發流程：嚴格 TDD

完整規則見 `docs/09-tdd-and-test-suite.md` §1。摘要如下：

1. **選題**：依 09 §7 的切片順序，一次只取 ≤ 10 個測試 ID，範圍限一個能力。
2. **紅**：先寫測試，標註 `@pytest.mark.tc("FS-012")` 或 `it("[VIEW-005] …")`。執行後必須**失敗在預期的斷言上**；ImportError 或 fixture 錯誤都不算紅。
3. **綠**：只寫讓測試通過的最小實作，不要順便做還沒有測試的行為。
4. **重構**：保持全綠。改到 `fs-sandbox` 或 `path_template` 時，要在本機跑 `just mutate-diff`，score 需 ≥ 85%。
5. **狀態**：執行 `tools/tc_status.py`，更新 `docs/generated/coverage-status.md`。
6. **Commit**：使用 Conventional Commits，scope 用套件名。`test:` 必須早於或同時於對應的 `feat:`／`fix:`。footer 必填 `Tests: <IDs>`，並寫 `Refs: 11#<能力編號>`。
7. **禁止**：刪除測試、加 skip／xfail／`.only`、把斷言改弱、修改 golden 去配合錯誤的輸出。
8. **規格衝突、做不到的門檻或設計取捨：開 sub-agent 討論。** 用 Agent 工具開獨立的審議 sub-agent（影響大的事項開兩個，各自論證不同選項），只給它問題、規格段落與程式碼位置，不給傾向結論。依論證做決定，以 ADR 格式記到 `docs/DECISIONS.md`，並同步修改規格。只有必須由使用者本人決定的事（金錢、法律、帳號與簽章憑證、資料授權來源的最終確認、發版）才記到 `docs/BLOCKERS.md`，並在 PR 描述列出。**任何結論都不能用來修改測試去配合實作，也不能弱化 §4 的不變量；有違反不變量的風險時，停下來回報使用者。**
9. **修 bug 的順序**：先新增一條能重現問題的回歸測試（新 ID，標「回歸」），再修。

覆蓋率門檻：`core`／`fs-sandbox` 的 branch coverage ≥ 95%，其餘 ≥ 80%；diff coverage ≥ 90%。

---

## 6. Monorepo 結構與指令（在切片 0 建立）

```
openphotoagent/
├─ apps/
│  ├─ web/          React 19 + Vite + TanStack (Router/Query/Virtual) + shadcn/ui + Tailwind v4
│  ├─ api/          FastAPI（REST /api/v1、SSE、之後的 /mcp）
│  ├─ worker/       scanner、preprocess、GPU 排程、output executor
│  ├─ cli/          opagent（login / mcp / doctor / models …）
│  └─ desktop/      Tauri 2 殼（src-tauri, Rust）：sidecar 監管、單一實例、asset protocol、updater
├─ packages/
│  ├─ core/         純函式：path_template、config_hash、decide、狀態機、規則 DSL（無 I/O）
│  ├─ schemas/      Pydantic DTO → OpenAPI / JSON Schema / TS 型別
│  ├─ db/           SQLAlchemy + Alembic；embedded PG 管理
│  ├─ fs-sandbox/   SafePath、檔案操作原語、journal
│  ├─ inference-sdk/ InferenceBackend SPI、FakeBackend、一致性測試套件
│  ├─ inference-adapters/ llama.cpp server、ONNX Runtime（SigLIP2、faces）
│  ├─ operations/   Operation、ETA 估算、Activity 事件
│  ├─ doctor/       環境檢查 registry、preflight、錯誤碼目錄
│  ├─ search/ mcp-tools/ geo/ output-actions/ integrations/
│  └─ ts-client/    由 OpenAPI 產生的 TS client
├─ tools/           tc_status.py、pytest_tc/、codegen、release
├─ spikes/m0/       M0 實驗腳本與結果
├─ fixtures/        CC0 測試影像、hw profiles（fixtures/hw/*.yaml）
├─ deploy/          compose/、docker/
└─ docs/
```

工具鏈：Python 用 **uv workspace**（ruff、mypy strict for core/fs-sandbox、pytest + hypothesis + pytest-randomly + pytest-socket）；TS 用 **pnpm**（Vitest、fast-check、Playwright、axe）；Rust 用 cargo；任務入口統一用 **`just`**。

切片 0 完成後，下列指令必須可用。實際指令以 `justfile` 為準，有變動時同步更新本節：

```bash
just setup          # uv sync + pnpm install + 下載測試用嵌入式 PG
just test           # unit + property + contract（快速，PR 必跑）
just test-int       # integration（真 Postgres），之後在獨立行程跑 Python 效能測試（perf-api）
just perf-api       # VIEW-009、PF-075：只在自己的 pytest 行程執行（ADR-0018）
just e2e            # Playwright（web build + FakeBackend），chromium 與 visual 兩個 project
just e2e-pr         # PR CI：不含 visual（ADR-0019）
just visual         # 只跑視覺基準；CI 在釘選的 Playwright 映像內執行（VIS-004）
just lint           # ruff + mypy + eslint + tsc + import-linter
just tc-status      # 更新 docs/generated/coverage-status.md
just mutate-diff    # mutation testing（fs-sandbox / path_template）
just dev            # all-in-one 開發模式（api + worker + PG + web）
```

---

## 7. 執行環境注意事項

- **雲端 session 沒有 GPU、Windows 或 macOS。** 推論一律使用 `FakeInferenceBackend`（決定性輸出，可注入 OOM／timeout／parse error），硬體則用 `fixtures/hw/*.yaml` 的探針 profile 模擬，例如 5070 Ti、M2 16GB、無 GPU、驅動過舊。
- **真模型與真硬體的測試**只在 nightly GPU runner 或使用者本機（RTX 5070 Ti 16GB, Windows 11）執行。需要硬體的 M0 實驗見 09 §6：S1 嵌入式 PG（Windows／Defender）、S3 llama.cpp Qwen3-VL 結構化輸出、S4 SigLIP2 ONNX、S7 tool-calling、V7 ETA 涵蓋率。**不要捏造實驗結果。** 沒有硬體可跑的實驗，在 `spikes/m0/results/` 標為 `pending-hardware`，並寫好可直接執行的腳本與說明。
- macOS／Windows 安裝包的建置與簽章由 GitHub Actions matrix 負責，本地無法驗證時以 CI 結果為準。
- 雲端網路政策：Hugging Face、PGDG apt、GitHub release 下載被擋；PyPI、npm、crates.io、GitHub git 協定可用。雲端只有 Ubuntu 的 **PG 16 + pgvector 0.6**（`apt install postgresql-16-pgvector`），整合測試的 `embedded_pg` 以 `OPAGENT_PG_BIN` 找二進位；CI 用 PG 17。程式碼不得使用 PG 17 專屬語法。`just` 以 `uv tool install rust-just` 安裝。
- 這個雲端 session 不能 push tag、建立 Release 或觸發 workflow。發版走 release-please（合併 Release PR）；需要手動操作時，請使用者處理。

---

## 8. Session Handoff：目前狀態與下一步

### 已完成
- 規劃文件 00–11（含 09a／09b，共 840 條測試案例），v0.0.1 Design Preview 已發佈。
- Repo 基礎設施：雙語 README、Apache-2.0、CONTRIBUTING、SECURITY、issue templates、VERSIONING、CHANGELOG、release-please、release-on-tag workflow。
- 規格分支：`claude/spec-expansion`（包含 06–11 與本檔）。**實作請從這個分支開始**，或先把它合併回 `main`。

### 下一步（依序）
1. **切片 0：測試基建**（09 §7）。同時完成 09 §9 的規格回寫：
   - W-1：06 §4.7 的錯誤碼目錄新增 6 個錯誤碼：`PACK_SIGNATURE_INVALID`、`PACK_INCOMPATIBLE`、`FS_FILE_LOCKED`、`DL_REMOTE_CHANGED`、`DL_MIRROR_FAILED`、`VRAM_OFFLOAD`。
   - W-2：02 §3.2 `output_rule` 新增 `{date:YYYY}` 別名與 `{category_key}`，`action` 新增 `trash`。
   - W-3：05 §3.2.3 規定 `tools/list` **一律依 token scope 過濾**（已採納，適用所有 tools）。
   - W-4：08 C-27 的 workflow 清單加入 `nightly.yml`、`nightly-gpu.yml`、`release-gate.yml`、`m0-spike.yml`。
   - W-5：11 §1 連到 `docs/generated/coverage-status.md`。
   - W-6：CONTRIBUTING 加入 09 §1.3–1.5，並新增 `.github/pull_request_template.md`。
2. **M0 spike 腳本**（`spikes/m0/`）：寫好全部實驗腳本。能在雲端跑的（M0-T1 部分、S2 打包大小的 Linux 部分、V8）就實際執行；需要硬體的標記 `pending-hardware`，並在 `docs/research/m0-results.md` 寫給使用者的執行步驟。
3. **切片 1：Walking skeleton**（依日期複製 + undo），終點是 **E2E-B-001** 在 web build 綠燈。
4. 切片 2 → 12，依 09 §7 的順序。切片 7（推論）和 11（桌面殼）依賴 M0 結果：結果還沒出來時，先以 FakeBackend 或抽象介面完成，真實 adapter 保持在可切換狀態。
5. 每完成一個切片：更新 coverage-status，在本檔 §8 追加一行進度紀錄，然後 commit、push。

> **地端（參考機）接手請先讀 [`docs/HANDOFF-local.md`](docs/HANDOFF-local.md)。** 各里程碑可直接貼上的 `/goal` 指令見 [`docs/GOALS.md`](docs/GOALS.md)（M0、v0.1-A～D、v0.2-A～C、v0.3～v1.0）。

### 進度紀錄（每個切片完成後追加）
| 日期 | 切片 | 狀態 | 備註 |
|---|---|---|---|
| 2026-11-01 | 規劃 | ✅ | 規格 00–11、測試 840 條、v0.0.1 |
| 2026-11-01 | M0-cloud（`spike/m0`） | ✅ | W-1～W-6 回寫；17 個結果檔（S1a/S1b/T1a/V8 實測、S2/S4-pipeline/S5 部分、其餘 pending-hardware）；`docs/research/m0-results.md`、`docs/BLOCKERS.md`、`docs/DECISIONS.md` |
| 2026-11-01 | 切片 0（`feat/v0.1-a`） | ✅ | uv＋pnpm workspace、justfile、ci.yml（PR 必跑 job）、pytest-opagent-tc、tc_status.py、Vitest／Playwright tc reporter、FakeClock、sandbox_tree、embedded_pg、FakeBackend、HF 伺服器骨架；PG-013、FS-026、INF-CONF-001～004、PF-079、I18N-001 綠 |
| 2026-11-01 | 切片 1 walking skeleton | ✅ | CORE-TPL-001/004、CORE-SM-001、FS-001～003/017、SCAN-001/003/013、OUT-JRN-001、OUT-EXE-001/002、OUT-UNDO-001、ORG-001、**E2E-B-001** 綠；`opagent dev` all-in-one；Clock／FsOps／InferenceBackend／OperationReporter 介面就位 |
| 2026-11-01 | 切片 2 core（`feat/v0.1-b`） | ✅ | CORE-TPL-001～025（含 TS 鏡像 golden 245 筆）、CORE-HASH-001～012、CORE-THR-001～017、CORE-SM-001～011、CORE-RULE-001～010；core branch 99%；path_template mutation 96.1%（等價 mutant 見 docs/mutation-equivalents.md） |
| 2026-11-01 | 切片 3 fs-sandbox | ✅ | FS-001～026（FS-013 Windows、FS-015 macOS/Windows 由 CI OS 矩陣執行）；FS-024 fuzz 抓到超長檔名 bug 並修正 |
| 2026-11-01 | 切片 4 executor | ✅ | OUT-EXE-001～023、OUT-JRN-001～005、OUT-CRASH-001～012（012 nightly，本機實跑 10,000 actions × 50 次 kill -9 通過）、OUT-UNDO-001～009；fs-sandbox branch 98% |
| 2026-11-01 | 切片 5 scanner | ✅ | SCAN-001～025 全綠（SCAN-006／019／020 在切片 6 補完）；RAW fixtures 為合成 CC0 容器（raw.pixls.us 無法連線） |
| 2026-11-01 | 切片 6 queue／Operation／ETA | ✅ | Q-001～024、026～028、OP-001～005、007～011、013～017、ETA-001～018 綠；ADR-0001（門檻與 cascade 分工）→ 新增 CORE-THR-018／019；Q-025 依賴切片 7 cascade 移至 1C；OP-006／012（E2E）隨切片 10 UI；ETA-019 需參考機 |
| 2026-11-01 | 切片 7 推論（`feat/v0.1-c`） | ✅ | INF-REG／RT／VRAM／CAL／CAS／JSON／CONF／OOM、ORG-002～004／007～010、REV-001／003／004、Q-025 綠；ADR-0002（registry catalog／lock 分離，B-10）；新套件 registry、doctor、inference-adapters（llama.cpp 經 FakeRuntime、ORT 用 tiny ONNX）；hw profiles 為 synthesized-from-docs；INF-REG-013 屬 release gate；INF-CAL-003／ORG-005 nightly；ORG-006 待 fs-sandbox mutation 修補合併後做；REV-002／005 隨切片 10 E2E |

| 2026-11-01 | 切片 8 模型／下載／doctor／preflight／pack | ✅ | DL-001～018、020～022（DL-019 nightly）、MDL-001～004／007～012（MDL-005／006 隨切片 10 UI）、DOC-001～019（DOC-020 真機）、PF-001～066 v0.1 列與 PF-070～076／078／081～083（PF-077／080 E2E）、PACK-001～011、DIAG-001～003；新增 06 §4.7 #70／#71；錯誤碼目錄與 i18n 由 tools/gen_* 產生並在測試中比對 |
| 2026-11-01 | 切片 9 搜尋 | ✅ | SRCH-TOK-001～008、SRCH-FAC-001～004、SRCH-SEM-001～006（SEM-001 真 SigLIP2 recall 為 nightly）、PF-053／054；新套件 opagent_search（jieba 經簡體影子斷詞＋OpenCC＋bigram＋tag key）；tsvector 以 array_to_tsvector 存原樣詞位；雲端 pgvector 0.6 無 halfvec → 精確掃描，PG17 的 HNSW 隨 1D |
| 2026-11-01 | 切片 10 viewer 與整理 UX | ✅ | VIEW-001/004～009/011、E2E-A-001～005、E2E-B-001～010、E2E-L-001～003、E2E-S-001～003、E2E-SEL-001/002、REV-002/005、MDL-005/006、PF-077/080/084、OP-006/012/018、ACT-004/006、A11Y-001～006、VIS-001～003、I18N-002/004/005、ORG-006、SRCH-FAC-005、DL-023 綠；ADR-0004（等待中可暫停／取消）、ADR-0005（搜尋結果集合 vs 排序）、ADR-0003 補充；E2E stack（`opagent_testing.e2e_stack`，每測試 reset 情境）；Storybook 10 + 字型釘選的視覺基準；VIEW-002/003/010、PERF-* 屬切片 12 |
| 2026-11-02 | 切片 11 桌面殼（`feat/v0.1-d`） | ✅（D/M 待實機） | `opagent-supervisor`（Rust）：重啟退避、exit code 分類、資料目錄鎖、孤兒防護、updater 規則（DESK-002/003/004/006/008、UPD-003/004/005 以 cargo test）；Tauri 殼（`src-tauri`，只在 CI 編譯）注入 `__OPA_PLATFORM__`、系統匣、OS 通知；桌面 PG（socket-only、profile、stale pid、Alembic migration 前備份、拒絕降級、每日備份、立即備份／還原、`pg-prepare` 由殼持有 postmaster）；API／worker 的 stdin token、parent-pipe EOF、區網模式強制登入、`/trash/summary`、`/operations/pause-all`、電池暫停；DESK-035（run file 先於 listen）與 I18N-007（修復按鈕原始 key）兩條回歸；workflow：desktop-build／nightly-desktop／docker／release-gate／nightly／nightly-gpu；README 快速開始、`docs/checklists/release-v0.1.md` |
| 2026-11-02 | 切片 12 效能與 release gate | ✅（PERF-001 待參考 runner） | `just perf`：VIEW-002/003/010、PERF-002/003/006 綠；PERF-001 雲端 p95 16.8 ms（0% 掉幀，門檻 16.7 ms 以參考規格 runner 為準）；ADR-0006（PERF-003 量每路由首次 JS）；路由 code-split、字型不內嵌、閒置後預取；nightly 本機實跑 PG-010、ORG-005（10,000 張原檔不變）、PERF-004（139 files/s 基準）；e2e stack 與 embedded_pg 的 /tmp 洩漏已修正（既有殘留見 B-14） |
| 2026-11-02 | v0.2-A（`feat/v0.2-a`） | ✅（RRF-008／009 待 CI／2B） | 規則式 planner（SRCH-PLAN-001～018；ADR-0008 過年範圍；LLM planner RPC 1.5 s 退回規則）、`opagent_geo`、`opagent_core.lunar`、RRF／短語加權／重複折疊（RRF-001～007）、以圖搜圖（IMG-001～003，上傳只在記憶體）、重複照片（DUP-001～004，union-find＋多索引雜湊）與 `/duplicates` 頁、一鍵清理計畫（TRASH-005）、`trash` 動作（TRASH-001～008）、自動核准驗證（TRASH-007）、XMP sidecar（XMP-001/003～006，defusedxml）。地圖／比較模式依 11 為 v0.4；SRCH-RRF-008 需 pgvector 0.8（CI）；RRF-009 隨 2B MCP；XMP-002 為手動。fs-sandbox mutation 94.0%；回歸 SRCH-PLAN-019（只有停用詞的查詢）、MDL-013（方案卡載入中徽章）；e2e reset 在 TRUNCATE 死結時重試 |
| 2026-11-02 | v0.2-B（`feat/v0.2-b`） | ✅（實機 client 與 agent 迴圈待驗證，B-15／B-16） | `packages/mcp-tools`（27 個 tool 定義、scope gate、UntrustedText 淨化、簽章 cursor／selection、token bucket、credstore）；`/mcp/v1/rpc` JSON-RPC（2026-07-28／2025-11-25、PAT、append-only `mcp_call_log`、approval 30 分鐘＋plan_hash、資料夾範圍、media 取最嚴格）；`opagent mcp`（stdio 薄 relay、重讀 run/api.json）與 `opagent login`；「連接 AI 助手」頁、精靈（diff 後寫入＋備份）、核准頁與請求卡；MCP-SCOPE／FOLD／MEDIA／APPR／RATE／AUD／INJ（確定性）／TOOL（19 個 v0.2 tool）／TRN／PAT 綠；ADR-0009（v0.3 tool 以 available_from 隱藏、-32601）、ADR-0010（PathRef）；06 §4.7 新增 #74～#93；回歸 SRCH-TOK-009（查詢含 NUL）；SRCH-RRF-009 綠；MCP-RATE-002 隨 describe_photo 移到 v0.3 |
| 2026-11-02 | v0.2-C（`feat/v0.2-c`） | ✅（當時受磁碟限制未跑完完整 test-int／e2e；B-14 清理後已補跑通過，PR #8 已更新） | `opagent_core.faces`（品質分級、線上指派、Jaccard 穩定 ID、合併建議、找人分級、Chinese Whispers）；FakeFaceBackend；`bio` schema（opagent_bio，API 以 opagent_api 連線，ADR-0011）；Worker 人臉步驟共用解碼、query 向量只在記憶體、face_purge 先執行並銷毀工作區金鑰（ADR-0012）；HDBSCAN 群組、命名／合併可復原／拆分／忽略兩種、cannot-link、Review Y/N/S、找這個人、拖照片找人（10 分鐘 handle）、`{person}` fan-out、一鍵 purge、備份排除 bio、換模型藍綠、消失 30 天清理；REST persons 篩選與 MCP 人物工具；registry：YuNet＋AuraFace 隨安裝包、SFace、InsightFace 僅同意後下載、禁止遠端 runtime；People 頁、opt-in 卡片與同意精靈、停用預設刪除；RESPONSIBLE_USE.md；FACE-N-001 需真模型與授權資料（B-2） |
| 2026-11-02 | v0.3（`feat/v0.3`） | ✅（真模型與真機項目待驗證，見 m0-results v0.3 節） | `packages/assistant`（grounding、Budget、memory、FakeLLM、OpenAICompatLLM 與 tool-call 探測）；`/api/v1/ask` SSE、共用 ToolRegistry（actor builtin-assistant）、計畫卡、雲端隱私（https、keyring、egress log）、保存與刪除；ASK-EVAL-001 60 題小集（找出並修正：loop 丟棄最終回答、檢索與比較的數字未檢查、單張問答未讀 metadata、部分符合誤報找到）；問 AI 面板、Lightbox「問這張」、建議 chips、助手設定頁；ADR-0013（⌘I 給問 AI，⌘J 留給活動中心，兩面板互斥）；watch folder（watchdog、網路磁碟輪詢、每來源一個掃描、計畫取代）；mini benchmark（覆蓋率–準確率曲線、一鍵套用 τ 不重算）；preset 匯出與匯入（schema_version 2、YAML 不接受 tag 與 alias）；v0.3 MCP tools、GPU 預算 600 s/天；06 §4.7 新增 #100～#106；回歸 MCP-FOLD-006 與 MCP-TOOL-028（sub_path 來源的路徑重複）|
| 2026-11-02 | v0.4（`feat/v0.4`） | ✅（真 runtime、真模型與上架待驗證：B-17、B-18、nightly GPU） | 先細化 09b §7 為 31 條（docs commit），再實作：MLX／vLLM／torch pack 的 registry 與平台過濾、分段下載可續傳、可重現的 pack 建置與 `packs.yml`、vLLM 與 MLX adapter（假 runtime 的 flavor 通過 INF-CONF）、torch sidecar 與 Blackwell 自檢、`trust_remote_code` 綁定檔案 hash 的確認（06 §4.7 #107）；匯入 Ollama 與資料夾模型（不下載、不複製、拒絕 pickle）；Immich 回寫（以 SHA-1 對照，journal 後套用，可 undo，#108／#109）；Label Studio 匯出與匯回；ADR-0014（caption 向量預設 Qwen3-Embedding-0.6B，備援 e5-small）與 R2 路、藍綠 reindex；winget、Homebrew、Flathub manifest 產生器；發佈管道與 Windows ML 評估；離線地圖（MapLibre 無圖磚模式）與比較模式。回歸 MCP-FOLD-006／MCP-TOOL-028 已於 v0.3 修正 |
| 2026-11-03 | v0.5（`feat/v0.5`） | ✅（實機部署、真 IdP、真 MCP client、compose nightly 待驗證：B-19） | 先細化 09b §8（docs commit）；C-21 由使用者定案為內建 AS（ADR-0015）；ADR-0016 每個 workspace 一個資料庫（兩個 sub-agent 審議）。Worker 配對（OPA-XXXX-XXXX、ed25519 簽 `worker_id|ts|nonce`、15 分鐘 aud=worker JWT、nonce 單次、撤銷即斷）、WSS `/connect` + `GET /poll` 降級、`welcome` 協商 N/N-1、RPC 白名單；四級 egress 由 Worker 端 `EgressFilter` 執行（本機 floor 不可被 CP 放寬、results-only 路徑 hash 與本機對照表、edge-thumbs 中繼不落地）；`opagent worker enroll/roots/run --headless`（不開 port）；RBAC 六角色 × permission、所有寫入路由必須宣告權限、MCP 有效 scope = token ∩ 角色；密碼與 OIDC 登入（假 IdP、金鑰輪替）、單人升級；Authlib OAuth 2.1 AS（S256、CIMD SSRF 防護、refresh 輪替與重用撤銷、RFC 9728/8414、`/mcp`）；`deploy/compose/controlplane.yml`、`worker.yml`、`opagent controlplane`；Web 登入頁與 workspace 切換；桌面 `connection.json` 遠端模式（cargo test）；`docs/deploy/controlplane.md` |
| 2026-11-03 | v1.0（`feat/v1.0`） | ✅（外部審查與發版待使用者：B-20） | 先細化 09b §9 為 21 條並新增 11 #114～#116（docs commit）。介面凍結：`contracts/` 六份快照與 `opagent_schemas.compat` 比對器，`just contracts` 已加入 lint（FRZ-001～007）；ADR-0017 協定版本維持 `"MAJOR.MINOR"`、服務 N 與 N-1，並修正 VERSIONING §4。升級：修正 v0.x 安裝永遠不會補上新表的問題（`frozen_v1_0` 加上 `0002` 補齊 migration，以各里程碑真實的 schema 測試）、`layout_version`、`DATA_LAYOUT_TOO_NEW`（#110）、CHANGELOG 與 commit 的 `Migration:` 檢查（MIG-001～003）。安全：沙箱 fuzz 1M 例 0 逃逸、MCP 紅隊 110 條、可驗證的人臉刪除、SBOM 與漏洞閘門；掃描發現 maplibre-gl 的 Critical 漏洞，已升級到 6.16.0（SEC-*）。i18n 與 a11y：雙語完整性與修復選項代價（修正標題截斷、單人版用語、缺少的按鈕文字）；每個路由都跑 axe；只用鍵盤的流程；問 AI 面板可用 Esc 關閉；搜尋結果改為鍵盤網格並可開 Lightbox（I18N-010/011、A11Y-010/011）。stable 與 beta 通道（UPD-010）；`docs/checklists/release-v1.0.md`（REL-010）、`docs/security/review-v1.0.md`、`docs/upgrading-to-1.0.md` |
| 2026-11-03 | 收尾稽核（`feat/v1.0`） | ✅ | `docs/goal-audit.md` 逐條對照 GOALS 0～6；補上 PF-060／061（`mcp.enabled` 開關在 PAT 與 OAuth 兩種 transport 都會執行、`mcp.connect` preflight、「測試連線」）與 PF-018 的 catalog 測試；DL-019 以目前的程式重跑通過（−4%）；VIEW-009 的根因是共用行程的 gen-2 GC，改為效能測試在獨立行程執行（ADR-0018、PERF-009）；DECISIONS 審議索引（16 次、19 個 sub-agent）；BLOCKERS 附錄列出每個未綠 ID；四個 gate 在 `94968c0` 上一次全綠 |
| 2026-11-04 | 首次 CI 修正（`feat/v1.0`） | ✅（B-5、B-21 待使用者） | PR #12 的 CI 全部 job 第一次實跑並修到全綠：Windows（編碼 FS-027、fsync FS-029、保留名 FS-028、TEMP 與 Defender）、PG 17 initdb locale（ADR-0020）、視覺基準只在釘選映像算繪（ADR-0019）、coverage-status 改為一致性檢查（ADR-0021）。ADR-0022：隨附的 Python runtime 原本不含直譯器與標準函式庫（P0，DESK-039），改為複製整個 python-build-standalone；AppImage 依 08 §4.1 使用系統 WebKitGTK，缺少時 AppRun 顯示 `DESK_WEBVIEW_MISSING`（DESK-037／038）；四種安裝包都 ≤ 200 MB（NSIS 101.3、dmg 124.7、AppImage 158.6、.deb 198.6 MB）。本機 gate 的兩個不穩定測試以回歸測試修正：Q-029（outbox 用 WAL）、VIS-005（E2E stack 不讀主機磁碟） |
| 2026-11-04 | 安裝包可用性與地端交接（`feat/v1.0`） | ✅（實機驗證交給地端） | ADR-0023（1 個審議 sub-agent）：隨附 runtime 原本以 editable `.pth` 指回建置機 repo，registry、整理方式、標籤、詞彙也從 repo 讀取 → 改為真正的 wheel，資料移進各自的套件（詞彙放 opagent_core，以免 API 間接 import inference，違反不變量 1），zh-TW 標籤為 lint 檢查的產生副本（DESK-039～041）；CI 的 runtime 建置誤把 venv 背後的 `/usr` 當來源（DESK-042）；outbox 建立時即為 WAL（Q-029）；CI 整合 job 加上 45 分鐘與逐測試 thread 逾時。**地端接手見 `docs/HANDOFF-local.md`** |
| 2026-11-06 | 地端實機（`feat/v1.0`） | ✅（搜尋品質與真機項目待續） | 參考機（Win 11、Ryzen 9 9900X、RTX 5070 Ti、64 GB）。安裝版原本打不開、worker 沒接真推論：已修 boot、CORS、下載、真 adapter（llama／ORT／人臉）、內建 Vulkan（ADR-0025）、移除 SigLIP2 int8（ADR-0026）、Windows secret ACL（ADR-0024）；M0 S3、S7、S4、S1a 通過。另補人臉回填、問句解析、MCP 精靈、管理員啟動、macOS llama 打包、捲動空白、語言分載（首次 JS −22 KB）。ADR-0027 向量下限；ETA 引擎原本沒有呼叫者（畫面無剩餘時間、`eta_calibration` 永遠是空的），已接上實際路徑並補 `opagent ops export-calibration`，ADR-0028 讓 precise 可達。待辦見 `docs/HANDOFF-local.md` 開頭 |
| 2026-11-07 | 介面重做第 1 批（`feat/v1.0`） | ✅（實機待驗證） | 使用者實玩後要求依開源工具研究重做（`docs/research/photo-apps-ux-2026-11.md`）；ADR-0029：匯入與整理分開、加入前預覽縮圖、加入後自動分析、掃描中照片陸續出現、解碼多執行緒、掃描中仍可瀏覽、全域進度卡、導覽分組、預設深色；IMP-001～014。第 2、3 批見 ADR-0029 |
| 2026-11-10 | 對抗驗證第 1 輪（`feat/v1.0`） | ✅（第 2 輪進行中） | 使用者要求以能操作 app 的 agent 反覆驗證；第 1 輪 3／5／4／4 分。修正：人臉重複寫入（1,781 張臉存成 3,868 筆，439 組 → 52 組，migration 0003）、人物照片永遠空白（索引佇列沒人處理）、「可能也是他」以臉找臉與人臉特寫、地圖 worker、people／pets 開頭同 token 使小孩落入其他（INF-CAS-017，fused_v4）、VLM 逾時的猜測被快取（INF-CAS-018，migration 0004）、中文查詢經詞彙表轉英文再進 SigLIP（ADR-0031，實測中文分不開）、詞彙表 22 → 約 110 詞與全文同義詞、斷詞版本變更真的重建索引、資訊面板只列目前分析與照片中的人物、時間軸依日期分段與縮圖解析度、問 AI 計數同搜尋並附照片、匯入／整理從圖庫資料夾開始、環境醫生與模型清單易讀。研究見 docs/research/face-search-2026-11.md |
| 2026-11-11 | 對抗驗證第 2～18 輪（`feat/v1.0`） | ✅（第 18 輪四項都 8 分；街道圖待使用者按下載） | 分數由 4／5／4／4 升到 8／8／8／8。主要修正：人名搜尋與問 AI 依人物（SRCH-PLAN-022、SRCH-UI-012、ADR-0039）；人臉候選（ADR-0034 margin、0035 看不清、0038 參考臉含分群種子、「全部都是」只標把握高的）；合併建議改群聚比（ADR-0033）；24 px 小臉通道（ADR-0036，使用者同意改 FACE-DET-001 輸入）；人物頁列出全部照片含「可能」；在照片上命名、Y／N 鍵盤；離線台灣街道圖（ADR-0037，Worker 下載釘選的 pmtiles）；整理預覽的全庫預估先算已知結果與進度（ORG-012～015）；預覽不再留下中斷工作（OP-021、ACT-009）；詞彙外的詞門檻（SRCH-CNC-006）。安全審查修正：MCP 人名需 faces:read（MCP-SCOPE-010/011）、雲端模型人名一律代稱且無法替換就不送（ASK-PRV-009～011）、補算 embedding 的同意與資格（FACE-DET-014）。待辦見第 18 輪報告：合照小臉、部分人物候選變少、寬泛搜尋 250 張、真實分析時的 ETA 尚未在實機觀察 |
| 2026-11-11 | 對抗驗證第 19～32 輪（`feat/v1.0`） | ✅（第 32 輪四項都 8 分；相簿／收藏／刪除等基本動作待使用者決定是否納入） | 離線街道圖實機下載與修正（MAP-019～022：收起後仍可下載、範圍外不畫灰框、不引用圖示、縮小收起說明）；進度卡只顯示這次分析（OP-024、ACT-012/013）；表情詞只排序不篩選（ADR-0032 補充，SRCH-CNC-007～012，「只看開心」）、程度副詞不是概念；截斷時說「N 張以上」（SRCH-UI-016）；只靠影像且遠低於最高分的照片收在最後（ADR-0040，SRCH-SEM-007～009，實測參考圖庫）；全庫估算只讀未知照片（ORG-016，60 s → 1 s）；資訊面板改為圖示列、篩選一列；桌面版「在檔案總管中顯示」（DESK-062/063，路徑只在 root 內）；「問這張」等候模型、把問題送給模型並以文字回答、從照片問的都算問這張（ASK-ONE-001～004、INF-ASK-001/002）；問 AI 張數不算較不相關的照片、「有沒有」先答有（ASK-RET-001/002）。尚未解決：合照小臉（偵測器極限）、部分人物候選用完、VLM 數物件不準、照片中的文字影響語意（夕陽） |
| 2026-12-21 | 接手 Codex r151：影片複製草稿與介面對抗審查（`feat/v1.0`） | ✅（實機與發佈待使用者） | 補完 Codex 中斷的影片複製草稿 API（ADR-0080，VID-COPY-001～016；獨立審查後補 MCP 不可見、全略過的復原、暫停與完成競態、租約逾時後取消）；垃圾桶改名後 fsync 失敗不再回報失敗（TRASH-021/022）。Fable sub-agent 以合成圖庫截圖審查，評分 3～6 分；三區各一個 sub-agent 實作（ADR-0081）：圖庫共用列、手機燈箱、開啟與換張的動態、搜尋骨架與依序淡入、最近搜尋、統一空狀態、整理完成摘要與復原確認、問 AI 泡泡與下一步卡片、模型頁一鍵下載推薦組合、活動列帶 `plan_status`（ACT-027）。契約快照更新（MCP 新增 tool 不再誤判為破壞性）。競品與模型候選見 `docs/research/product-goal-2026-12.md`：離 1K star 最遠的是發佈、截圖與首次使用時間；Qwen3.5、Gemma 4、MiniCPM-V 4.6 等候選尚未實測。PG-013 在本機 380～710 ms（門檻 200 ms），原因未定 |
| 2026-12-22 | MCP 對抗審查與四輪介面審查（`feat/v1.0`） | ✅（未 push；實機與發佈待使用者） | 一個 sub-agent 扮演 AI 助手實際操作 MCP：找不到讓 token 核准或套用檔案變更的途徑；修正 11 項（`verify_photos` 500 與 stdio relay 崩潰、被忽略的篩選條件列入 `degraded`、`path_template` 驗證與說明、被拒的提議不扣額度等），新增唯讀工具 `list_operations`、`list_proposals`、`get_capabilities`，修正限定資料夾的 token 可探測範圍外分類（MCP-FOLD-019）。ADR-0082（提議中）：沒有 launch token 的執行模式下，本機任何程序帶 `X-OPA-UI` 就能核准。介面：所有路由共用 PageShell；四輪 Fable 審查分數由 5／4／3／6／4／4／4 到 7.5／7／6.5／7.5／7／6.5／7.5（視覺、層次、動態、整理、搜尋、空狀態、手機）；整理執行時的資料夾卡片動畫只依真實進度（MOTION-*），搜尋與面板的進出場。尚未處理：沒有 `plan_status` 的舊列仍會同時出現在「需要你」與「最近完成」（ACT-026 規定）；分類器需要有標註的真實照片評估集 |
| 2026-12-22 | 分類器實測與第 5～8 輪介面審查（`feat/v1.0`） | ✅（未 push；真實圖庫驗證待使用者） | 參考機上以 120 張 CC0 影像實測（`docs/research/classifier-eval-2026-12.md`，影像不在 repo，授權清單待確認）：SigLIP2 文字沒有轉小寫（已修，分類與搜尋共用）、零樣本溫度 0.05 使第一關不接受任何照片（ADR-0083 改為 0.02）、沒有 VLM 時繞過路由直接接受（CORE-THR-022）、VLM 回空答案改為該張失敗（INF-CAS-019）；保留組正確率 88.1% → 89.8%（誤差範圍內），仍有 93% 送 VLM；Qwen3.5 9B／4B 與 Gemma 4 12B 為可選、非預設。介面第 8 輪分數 8.5／8／8.5／9／7.5／8.5／8，看圖器桌機 9.5、觸控 8：看圖器縮放／平移／雙指／滑動、自繪表單控制項、全站單一左緣、觸控 44 px、篩選條件進網址。第 9 輪修正（滑動時的佔位圖、篩選標籤、下拉箭頭）尚未複審 |
| 2026-12-22 | 第 9～12 輪介面審查、分類器路由實驗、ADR-0082 加固（`feat/v1.0`） | ✅（未 push；真實圖庫與實機待使用者） | 觸控看圖器：滑動時下一張跟著滑入並走完、下滑關閉（含甩動）、橫向手機、關閉後回到最後看的那張；照片頁載入不再被晚到的橫幅推動（那年今日改為按鈕）；看圖器桌機 9.5、觸控 9.2。README 加截圖與整理流程 GIF（合成圖庫）。分類器：120 張上沒有任何第一關規則可當預設值，需要 1,000～2,500 張人工標註的照片（報告附錄）。ADR-0082 部分採納：`--lan` 不帶啟動權杖時原本沒有登入（已修，DESK-064～068）、沒有啟動權杖時也檢查 Host／Origin、核准類路由拒絕跨站請求、`get_capabilities` 回報 `approval_trust`；是否在這些模式強制配對或登入留給使用者。ACT-028：舊工作的活動列補上計畫狀態，不再重複列出。Python 3,113 通過（PG-013 本機仍超過門檻）、Vitest 995、Playwright 96／96 |
| 2026-12-22 | 找一個人（`feat/v1.0`，PR #12） | ✅（真實照片的準確度待使用者核對） | 使用者指定的最重要功能。後端原本每張參考臉只取 500 張、候選只看 200 張，介面也沒有入口。現在 `/people/find`：放一張照片 → 「這是某某嗎？」→ 用他所有的臉一起找 → 存成人物、逐張確認、選取後加相簿或整理；任何更動都可復原（ADR-0084 與四次補充）。20 萬張合成臉：1 張參考約 0.13～0.31 s、24 張約 0.5 s；分群約 50 萬張會超過 600 s。獨立審查兩輪：入口 4→7、結果 3→7、確認 3→6。使用者同意在本機讀取其照片做統計：2,992 張中，同照片不同人的相似度 ≥ 0.55 約 0.1%；以分群當答案，單張參考「確定」找回 18～42%，認出人後約 99%（偏樂觀，未經人工確認）。同時修正人臉同意機制（關閉或清除後不再讀寫）、合併繞圈、iPhone HEIC 查詢照片 |
| 2026-12-23 | 孩子的人臉（`feat/v1.0`，PR #12） | ✅（實機與 app 內以真權重切換待驗證） | 使用者回報「大人準、小朋友不行，會混也會漏」。以真實照片（同照片＝不同人、連拍單人照＝同一人，不需標註）查出主因是 HDBSCAN 分群：把兩個長得像的手足併成一組，圖庫變大後整組丟掉。ADR-0086 改為先嚴格分小群、再合併，常同框的兩群不得合併；連拍歸在同一人 37% → 69%。搜尋其中一人時不列更像「常同框者」的臉（`left_out`，可能 1,076 → 322 張）。已命名的人若混了兩個人，人物頁會建議拆分。ADR-0085：選用 InsightFace buffalo_l（非商用授權，同意後才下載，背景重算、7 天可換回）：1% 誤認下孩子配對多 11.4 點 [6.2, 17.3]，連拍歸在同一人 75%；門檻依模型分開，並擋掉模糊與誤偵測的臉（否則湊成 105 張的假人物）。另修：排隊中的下載不能暫停、暫停後馬上繼續會卡住（DL-035／036）。找一個人第三輪審查 7～8 分。預設 port 47800 在使用者機器上被 WSL 鏡像網路保留 |
| 2026-12-23 | 拆分、復原與搜尋索引（`feat/v1.0`，PR #12） | ✅（實機待驗證） | 拆開一個人改為可復原的更動（CI 上的舊版有缺陷），大量標註 2 萬張 179 s → 4.9 s（migration 0016），下載取消與暫停 2 秒內生效。搜尋改用「目前模型」的影像索引，不再取最新建立的那份（SRCH-SEM-054）；這也是 E2E-S-002／003 偶發失敗的來源之一，另一個是測試 worker 沒停、繼續寫入後面的測試（VIS-006）。第五輪獨立審查：拆開 6 → 7.5、同意卡 6.5 → 7，沒有找到遺失照片、名字或確認的路徑；修正手機上沒有說明的「復原」（FACE-UI-111，P1）、拆出來的人已合併到別人時說要從哪裡復原（FACE-MGT-029）、存給已有的人之前先說原因。未改：「多看幾張」不說還有幾張、逐張確認不接續新找到的 |
| 2026-12-23 | 分類器大規模評估、一類一類看、新版裝到參考機（`feat/v1.0`，PR #12） | ✅（真實家庭圖庫的標註仍缺） | 以 Open Images 2,280 張人工標籤照片、事先寫定規則評估（`docs/research/classifier-eval-openimages-2026-12.md`）：第一關只調溫度、門檻、類別文字，沒有證據能少送 VLM 又不增加錯誤，這條路停止。ADR-0087：沒有 VLM 時改用訓練過的小分類頭，只給建議、一律等人確認（同來源 40.6% → 86.8%；台灣照片 28% → 47%，所以不自動採用）；待確認頁新增「一類一類看」（REV-094～099）。人物：資料還沒載完就說「不是」會跳過最後一張的確認（FACE-UI-117）。新版 `1312c34` 裝到參考機：先冷備份並在副本預演 migration 0011 → 0016，升級後各表筆數不變；發現外殼只等 60 秒，真實圖庫第一次升級要 90 秒而顯示啟動失敗，已修（DESK-072，未含在已安裝的版本） |
| 2026-12-24 | 一類一類看的三輪對抗審查、暫停競態（`feat/v1.0`，PR #12） | ✅（真實照片待使用者） | 獨立審查「一類一類看」第一版：連點兩下會確認下一類沒看過的 48 張（P1）。重做為每張都出現在畫面上才能確認、下一批要自己按、每批可復原、還有誰在等以伺服器為準（REV-100～107，ADR-0087 補充）；確認與復原 3 → 7.5 → 9 分，第三輪 16 項全部守住。暫停競態：Worker 回報進度的同時按暫停會被改回進行中（DL-039、OP-026），由 CI 的 FACE-UI-093 trace 查出，先讀後寫的地方改用鎖或 `only_from`。未改：打不開的縮圖略過後被算成「點掉的」 |
| 2026-12-24 | AI 控制與影片的對抗審查修正（`fix/reviews`） | ✅（真實影片與安裝版播放待驗證） | 兩位獨立審查員各審兩輪。AI 控制（ADR-0088）：19 項加第二輪 7 項；角色對每個 MCP 方法都生效、PAT 不能呼叫任何會改變狀態的 REST、限定資料夾的權杖看不到外面的人物與相簿、計畫只從指定的資料夾取檔（MCP-TOOL-055，舊版會拿別處的副本）、含系統保留名稱的樣板在提案時就拒絕。檔案安全：worker 說不出做了什麼時計畫仍可復原，復原以 journal 為準（OUT-EXE-024～031、OUT-UNDO-024／025；舊版可能在檔案還在新位置時顯示「已復原」）。影片（ADR-0089）：複製計畫原本永遠不能核准（P0，測試替身多了 API 沒有的欄位，改用 golden 共用真實回應）；新增播放（Worker 在衍生快取做瀏覽器能播的副本，API 以 Range 與隨機位址提供）、索引暫停與誠實的剩餘時間、日期與相對日期搜尋。影片評分：結果與播放 4→8、複製 2→8.5、建索引 5→8、手機 6.5→7.5（第二輪收尾後未再評）。VID-DRAFT-UI-001 與 VID-UI-017 因行為改變而改名，PR 需要 CODEOWNER 加 `test-change-approved` 標籤 |
| 2026-12-24 | HDR 影片的顏色、官方 MCP 用戶端（`fix/video-hdr-clients`） | ✅（手機實拍檔待驗證） | PR #14 已合併到 `feat/v0.5` 並裝到參考機（`0c27d93`，資料筆數不變）。以 Edge 159（與參考機 WebView2 同版）量測：HDR 影片播放暗了三分之一（灰 176 顯示 126），縮圖與搜尋影格偏淡；轉檔與取影格都改為先轉成一般影片的顏色（ADR-0090）。影片與 MCP 的 E2E 在 Edge 上 7／7。官方 MCP Python SDK 1.x 與 2.4.1 經 `opagent mcp` 連線、列工具、搜尋與錯誤回答都正確，2.x 成為固定的測試（MCP-TRN-017）。CI 的兩個機率性失敗以回歸測試修正（VIS-007、VIEW-165） |
| 2026-12-24 | 第三輪影片與動態審查（`fix/video-ux-3`） | ✅（修正後未再評分） | Fable 審查員在 Edge 上操作，6～8 分（ADR-0091）。修正：手機搜尋框 59 px → 點下展開成整列；影片複製的文字、去處、年月與勾選；大播放鈕；點章節後空白鍵。HDR 的 PR #15 已合併。未解：完整 E2E 中 FACE-UI-039 的 `POST /faces/find` 有一次超過 5 秒沒有回應，之後 20 次（含負載下）都在 80 ms 內，沒有找到原因 |
| 2026-12-24 | 第四輪審查：待確認與找一個人（`fix/review-count`） | ✅（真實照片待使用者） | 同一位 Fable 審查員重評：找一個人 8.5、結果與播放 8.5、建索引／搜尋／複製 8、手機 7.5、依內容整理與整理動態 6.5。它看到側欄的待確認數字不對，追查後是更嚴重的問題：先前分析或預覽過的照片，在新計畫裡不會被問，拿不準的直接放進「其他」（REV-109／110，P1）。找一個人的冷啟動：一張參考照片也先載入 scipy（安裝版第一次 2.8 秒），已改為用到才載入（FACE-PERF-015），先前偶發的 5 秒停頓很可能是它。PR #17 為 `feat/v0.5` → `main`，合併待使用者 |
| 2026-12-24 | 影片搜尋的動態、復原與複製的進度（`feat/video-search-motion`） | ✅（修正後未再評分） | 換一個查詢時，兩次都有的影片滑到新位置，新的依序進場（MOTION-062～064）。復原原本一路顯示「已復原 0／N」，現在以 journal 為準逐步增加（OUT-UNDO-026、E2E-B-011）；影片複製每秒回報已寫入的位元組並有剩餘時間，重新啟動後從原處接著算（VID-COPY-021／022）；側欄待確認數字隨每次回答更新（REV-111）。未改：建立計畫時整理頁沒有進度、`/search` 換結果時略跳、手機待確認按鈕仍顯示按鍵名稱、很大的影片索引預估偏短 |
| 2026-12-24 | 合併到 `main` 前 CI 找到的兩個問題（`fix/e2e-undo-race`） | ✅ | 跳到還沒載入的月份時，月份載入、高度改變後畫面沒有重新對準，時間軸顯示成別的月份；現在到使用者自己捲動之前都會對準（VIEW-166）。E2E-B-011 在復原進行中清點檔案會偶發 ENOENT，是測試的競態（VIS-008）。注意：兩個 PR 的 head 是同一個 commit 時，`gh pr checks` 會把兩邊的結果混在一起，要以基準分支區分 |
| 2026-12-25 | #17 合併到 `main`、介面小問題（`fix/ux-round-5`） | ✅（第四輪已評分） | 第四輪 Fable 評分：找一個人 8.5，依內容整理、整理動態、影片 8，搜尋動態、手機、整體視覺 7.5。待處理：信心門檻滑桿只影響預覽（ORG-039 的既有決定，是否改為生效待定）、影片複製與索引的預估偏差、復原完成時的文字重疊、手機 `/videos` 結果位置不固定。#1–#11 已關閉。建立整理計畫時寫得出進度（ORG-054、ORG-UI-100）；換查詢時搜尋結果不再跳 44／32 px（SRCH-UI-096）；手機待確認按鈕不寫按鍵名稱（REV-112）；在搜尋結果頁清除或接著打字時，焦點原本過一秒會被標題搶走，手機鍵盤跟著收起（VIEW-167）。影片索引預估實測：只有關鍵影格間隔很長的 4K 會低估約 1.7 倍，跑過一次後自動修正，不改。E2E 重設時檔案還開著會等（VIS-009）。參考機的 `mtkbtsvc` 漏了數百萬個 handle，會造成 `ERR_NO_BUFFER_SPACE` 與偶發沒有回應的請求，先排除它再判斷 E2E 失敗。`main` 的 release-please 需要 repo 允許 Actions 建立 PR，registry-pin 需要 GitHub App 設定（待使用者） |
| 2026-12-25 | 信心門檻真的生效（`fix/plan-thresholds`） | ✅（真實圖庫的效果待使用者） | #21 已合併。整理時調整的門檻存進那次的計畫，資料夾與待確認用同一組（ADR-0092，取代 ORG-039 的試算規則）。同時修正：套用基準測試的門檻後，預覽與計畫不一致、照片不問就進「其他」；調高「待確認」反而多自動採用；另一個工作先存了結果時不會問。計畫頁寫出門檻來源與還沒回答的張數 |
| 2026-12-25 | 第五輪介面審查的修正（`fix/ux-round-7`） | ✅（修正後未再評分） | Fable 第五輪：找一個人 8.5，影片播放 8.5，依內容整理、整理動態、影片 8，搜尋動態、手機、視覺、相簿 7.5，問 AI、地圖 6.5，重複照片 5.5。修正：整理可以暫停並接著做（ADR-0093；API 原本收到暫停就結束計畫）、做到一半的計畫在整理頁與待確認頁找得回來、問 AI 的兩個張數說明原因、重複照片寫出檔名與資料夾並可開啟位置、調高門檻時說有幾張樣本不會問。地圖改用較細的國界並列出照片所在的國家（MAP-023），手機影片頁少一列，「那年今日」按鈕不再蓋住張數。未改：`/search` 換查詢時結果上方的說明行數不同，格線仍會移位（SRCH-UI-078 規定的保留高度要一起改） |
| 2026-12-25 | 暫停的獨立審查、第六輪介面審查（`fix/ux-round-7`） | ✅（修正後未再評分；整個 app 關閉後續做未在安裝版驗證） | 獨立審查重現五個問題並修正（ADR-0093 補充，OUT-EXE-035～038），其中一個是舊問題：Worker 當掉後沒有人收回它手上的整理或復原，計畫會永遠停在「整理中」。第六輪 Fable：依內容整理 8.5，手機、視覺 8，地圖 7.5，問 AI 7，重複照片 6.5，其餘不變。修正：暫停畫面的「{who}，{when}」、進度卡在暫停時說正在寫入、經過時間含暫停、重複照片加上尺寸與放大、觸控裝置看不到「從相簿移除」 |
| 2026-12-27 | 第七輪介面審查：首次使用（`fix/ux-round-8`） | ✅（修正後未再評分） | #22、#23 合併到 `main`。審查員試圖弄壞暫停、取消與復原，沒有找到遺失檔案的路徑；首次使用第一次評分 7.5。修正：沒有看圖模型時整理頁說出名稱與大小並可直接下載（PF-086、ORG-UI-109／111；原本寫「需要 classify（{size}）」）；手機上看得到分析完成與下一步（ACT-031／032）；停止影片複製後不再留下排隊中的工作，舊的在 worker 啟動時清掉（VID-COPY-023）；同一資料夾還有整理時可打開那一份（ORG-UI-110），暫停中的列在整理頁（ORG-UI-112）；歡迎頁寫模型名稱與整數分鐘（STUDIO-010）；換查詢時照片滑到新位置（MOTION-066／067，剛進頁的第一次結果不滑）。README 徽章只寫量過的事。未改：重複照片頁只能看、暫停時進度卡蓋住部分側欄、影片複製不能暫停 |
| 2026-12-27 | 重複照片重做、最後一份不進垃圾桶（`feat/duplicates-ask`） | ✅（真的資源回收筒、NAS、OneDrive 佔位檔未實測） | 頁面可改留另一張、看總量、只看一種、並排比較、複製檔案清單（SRCH-DUP-014～023）。第八輪介面審查發現三種操作順序會讓一張照片在圖庫裡一份都不剩；ADR-0094：每個動作記下會留下哪一份，核准時檢查，Worker 移動前再讀檔核對，近似照片依 journal 判斷（TRASH-023～033）。另一位審查員三輪攻擊：約 380 次隨機操作沒有遺失檔案，找到並修正系統與 NAS 的垃圾桶、重疊的資料夾、近似的連鎖、大小寫不同的路徑。同時修正：磁碟滿了或拔掉時整理停下並可接著做（OUT-EXE-039／040），超過 65,535 個檔案的計畫也回報得了（OUT-EXE-041）。未改：特地留下的照片在頁面上看不出是哪份計畫留下的 |
| 2026-12-27 | 問 AI：對話、追問與照實回答（`feat/ask-thread`） | ✅（真模型的回答品質未測） | 第八輪審查 6.5 分，修正後第九輪 7.5 分，再修其中四項（未再評分）。對話在關閉與重新整理後還在，有「新對話」；追問沿用主題與條件並顯示成標籤（ASK-CONV-001／002）；回答裡的照片可打開；「問這張」每張各自保留問答；沒用到的地點、刪除、模型與上傳等問題照實回答並帶到能做的地方（ASK-RET-012～014、ASK-ACT-016、ASK-UI-077～083）；月份區間（SRCH-PLAN-036，搜尋也適用）。重複照片第九輪 8.5 分，三種會移走最後一份的順序以真檔案確認都已擋下。未做：依地點搜尋、把條件帶進整理精靈、面板打開時地圖不重新置中、「那年這個月」按鈕在一列兩個月份時蓋住標題 |

### 仍待決定／待驗證（可用 sub-agent 討論的依 §5.8 處理；屬於使用者本人決定的記到 `docs/BLOCKERS.md`）
- 人臉測試影像的授權來源（09 Q-T1）；中文日期表達的精確範圍，例如「過年」（Q-T5）。
- Windows 程式碼簽章經費與 SignPath 申請時程（08）；人臉功能的法規需要有經驗的人審閱。
- 11 §4 列出的其他待驗證項；所有「待 M0 確認」的門檻。

---

## 9. Git 與發版

- 分支命名：`feat/<slice>-<topic>`、`fix/…`、`spike/m0-…`；PR 合併方式用 squash，**PR 標題就是 Conventional Commit**，release-please 依此產生 CHANGELOG。
- 不要直接 push 到 `main`；不要改寫別人分支的歷史。
- commit 結尾附上 session 提供的 attribution 行。
- 版本規則：v0.0.x 任何變更都升 patch；0.x 的破壞性變更升 minor。`v0.1.0` 的發版門檻是 11 §5 的 DoD 全綠，加上 09 的 release gate。
