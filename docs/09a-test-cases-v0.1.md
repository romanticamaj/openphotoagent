# 09a — v0.1 測試案例目錄（Test Case Catalog, v0.1）

> 狀態：Draft v0.1（2026-11-01）｜角色：測試架構師
> 上層文件：[09 — TDD 與測試套件](09-tdd-and-test-suite.md)（流程、工具、替身、CI、統計）。v0.2 以後的案例在 [09b](09b-test-cases-v0.2-plus.md)。
> 輸入：[11 §1 覆蓋矩陣](11-feature-coverage-review.md)（`#n` = 能力編號）與 [11 §5 v0.1 DoD](11-feature-coverage-review.md)（`DoD 5.x`）；02 §4/§6/§7/§10、03 §2/§3/§4/§10、06 §1–§5、08 §1–§6、10 §2–§5、04 §1/§8。
> 本文每一列都要能直接轉成一個測試函式（或一個參數化測試的一組參數）。「待 M0 確認」表示門檻數值要等 spike 量測後回填，但測試結構現在就要寫。

## 0. 讀法

### 0.1 欄位

| 欄 | 意義 |
|----|------|
| ID | `<模組>-<子模組>-<三位數>`；一旦合併就**不得重用或改號**（刪除時在表中標「廢止」） |
| 前置／輸入 | fixture、替身設定（見 09 §3）、輸入值或操作步驟。`hw:<profile>` = FakeGPU 探針（09 §3.4）、`clk` = FakeClock、`hf:<scenario>` = 錄製 HF 伺服器情境（09 §3.5）、`img:<set>` = golden 影像（09 §3.6）、`fb:<mode>` = FakeInferenceBackend 模式（09 §3.1） |
| 預期 | 斷言。數字是硬門檻；「golden」= 比對 `fixtures/golden/<module>/<ID>.json` |
| 層 | U unit · P property-based · C contract · I integration（真 PG / 真 FS）· E E2E（Playwright web build）· D 桌面煙霧（tauri-driver / WebdriverIO）· V visual · A a11y · F performance · S security · X chaos（當機、斷線、磁碟滿）· N nightly 真模型（GPU runner）· M 手動清單 |
| # | 11 §1 的能力編號；`DoD` 指 11 §5 的條目 |

### 0.2 版本

本文全部為 **v0.1**，除非該列另標版本（例如部分錯誤碼的 preflight 案例屬於 v0.2／v0.4／v0.5，為了讓錯誤碼目錄完整而放在同一張表）。

### 0.3 程式位置對照（細節見 09 §2.2）

| 前綴 | 被測程式 | 測試目錄 |
|------|----------|----------|
| CORE-* | `packages/core` | `packages/core/tests/{unit,property}/` |
| FS-* | `packages/fs-sandbox`（SafePath） | `packages/fs-sandbox/tests/{unit,property,os}/` |
| OUT-* | `packages/fs-sandbox`（executor、journal）+ `packages/output-actions` | `packages/fs-sandbox/tests/{executor,chaos}/` |
| SCAN-* | `apps/worker/scanner` | `apps/worker/tests/scanner/` |
| Q-* | `apps/api/scheduler` + `apps/worker/connection` | `apps/api/tests/integration/queue/` |
| INF-* | `packages/inference-sdk`、`packages/inference-adapters` | `packages/inference-sdk/conformance/`、`packages/inference-adapters/tests/` |
| MDL-*／DL-*／DOC-*／DIAG-* | `apps/worker/models`、`apps/worker/downloads`、`apps/worker/doctor` | `apps/worker/tests/{models,downloads,doctor}/` |
| PF-* | `apps/api/preflight` | `apps/api/tests/preflight/` |
| OP-*／ETA-* | `packages/core/operation`、`packages/core/eta`、`apps/api/operations` | `packages/core/tests/eta/`、`apps/api/tests/operations/` |
| ORG-*／REV-* | `apps/api/organize`、`apps/api/review` | `apps/api/tests/organize/` |
| SRCH-* | `packages/core/search`、`apps/api/search` | `packages/core/tests/search/`、`apps/api/tests/integration/search/` |
| UI-*／VIEW-*／ACT-*／E2E-* | `apps/web`、`packages/viewer` | `apps/web/src/**/*.test.tsx`、`apps/web/e2e/` |
| A11Y-*／VIS-*／I18N-*／PERF-* | 全前端 / 全系統 | `apps/web/e2e/{a11y,visual}/`、`tests/perf/` |
| DESK-*／PG-*／PACK-*／UPD-*／DOCK-* | `apps/desktop`（Rust + Python 啟動層）、`packaging/` | `apps/desktop/src-tauri/tests/`、`apps/desktop/smoke/`、`tests/desktop/` |

---

## 1. CORE — 純函式核心（`packages/core`，branch coverage ≥ 95%）

### 1.1 CORE-HASH：`config_hash` 與 `model_fingerprint`（02 §3.2、ADR-003、08 §4.3）

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| CORE-HASH-001 | key 順序不影響 hash | 同一 `task_config`，`generation_params` 的 key 以兩種順序建構 | `config_hash` 相同；實作為 canonical JSON（key 排序、UTF-8、無多餘空白）→ BLAKE3 hex | U | #51 |
| CORE-HASH-002 | canonical 化對任意結構穩定 | Hypothesis 產生任意巢狀 JSON 值，隨機打亂 dict 順序與插入空白後序列化 | hash 恆等；不同語意值（任一葉節點改變）hash 不同（10k 例無碰撞） | P | #51 |
| CORE-HASH-003 | 數值正規化 | `1` vs `1.0`、`0.1` vs `0.1000000000000000055` | 兩組各自 hash 相同（數值以最短 round-trip repr 表示） | U | #51 |
| CORE-HASH-004 | 非法數值 | `temperature=NaN` 或 `Infinity` | 拋 `ConfigError(code="CONFIG_NON_FINITE")`，不產生 hash | U | — |
| CORE-HASH-005 | Unicode 正規化 | 類別描述以 NFC 與 NFD 兩種形式輸入「Café 美食」 | hash 相同（hash 前一律 NFC） | U | #51 |
| CORE-HASH-006 | 影響推論的欄位改變 → 失效 | 分別改 `prompt_template_ref`、`generation_params.max_tokens`、`label_set` 版本、類別 `description`、`structured_output_schema` | 每一項都讓 `config_hash` 改變 | U | #46 |
| CORE-HASH-007 | **只改門檻不重算** | 只改 `thresholds.accept` 0.80→0.70、`thresholds.review` | `config_hash` 不變 | U | #46、DoD 5.3 |
| CORE-HASH-008 | 只改輸出規則不重算 | 只改 `output_rule.path_template`、`target_id`、`conflict_policy` | `config_hash` 不變 | U | #46 |
| CORE-HASH-009 | fingerprint 用 `numerics_epoch` | pack 版本 `b7001-1`→`b7002-1`，`numerics_epoch` 同為 3 | `model_fingerprint` 不變 → 快取保留 | U | #51、08 §4.3 |
| CORE-HASH-010 | epoch 改變 → fingerprint 改變 | `numerics_epoch` 3→4；或權重 sha256 改變；或 adapter 版本改變 | fingerprint 改變 | U | #51 |
| CORE-HASH-011 | 快取鍵三元組 | `cache_key(asset_hash, config_hash, fingerprint)` 任一元素改變 | 鍵改變；三者相同時鍵相同 | U | #51 |
| CORE-HASH-012 | 跨語言／跨平台 golden | `fixtures/golden/config_hash.json`（20 筆 config → 預期 hash） | Python 3.12 於 Linux／Windows／macOS 全部符合；若 TS 端有預覽用實作，同一 golden 全部符合 | C | #51 |

### 1.2 CORE-TPL：`path_template` 渲染（02 §3.2、§6.3；Python 與 TS 共用 golden，#38）

> 語法：`{var}`、`{var:<strftime>}`；UI 友善別名 `{date:YYYY}`／`{date:YYYY-MM}`／`{date:MM}`／`{date:DD}` 在驗證時編譯成 `{taken_at:%Y}` 等（**本文提議，回寫 02 §3.2**）。v0.1 變數白名單：`category`、`category_key`、`taken_at`、`date`、`stem`、`ext`、`country`、`admin1`、`city`、`tag:<prefix>`、`source`。`{person}` 系列見 09b。`{category}` 渲染為 workspace 語系的顯示名稱，`{category_key}` 渲染為 ASCII key（提議）。

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| CORE-TPL-001 | 基本渲染 | `{category}/{taken_at:%Y}/{taken_at:%Y-%m}/{stem}{ext}`；category=美食、taken_at=`2025-07-14T10:00+08:00`、stem=`IMG_0001`、ext=`.HEIC` | `美食/2025/2025-07/IMG_0001.HEIC` | U | #38 |
| CORE-TPL-002 | `{date:YYYY}` 別名 | `{category}/{date:YYYY}/{stem}{ext}` | 與 `{category}/{taken_at:%Y}/{stem}{ext}` 渲染結果逐字相同 | U | #38 |
| CORE-TPL-003 | 拍攝時區不轉 UTC | taken_at=`2025-12-31T23:30+09:00` | 年份資料夾為 `2025`（以拍攝當地時間），不是 UTC 的 `2025`→`2026` 錯位 | U | #40 |
| CORE-TPL-004 | 缺日期 → mtime 並標來源 | 無 EXIF 日期、mtime=`2024-03-02`、preset `by-date` | 渲染 `2024/2024-03/…`；回傳 `date_source="mtime"` 供 sidecar 與 UI 標註 | U | #40 |
| CORE-TPL-005 | 缺值 fallback | 無 GPS，模板 `{country}/{stem}{ext}`，`fallback_values={"country":"未知地點"}`。另測 `{admin1}` 地區與指定替代字串 | `未知地點/IMG_0001.jpg`。地區與替代字串也須清理斜線，缺值且無替代時用 i18n 預設 `_未知`／`_unknown` | U | #38 |
| CORE-TPL-006 | 非法字元清理 | 變數值 `a/b\c:d*e?f"g<h>i\|j` | 該段變成 `a_b_c_d_e_f_g_h_i_j`；渲染結果的路徑段數不增加 | U | #38、DoD 5.3 |
| CORE-TPL-007 | 控制字元與 bidi | 值含 `\x00`–`\x1f`、`\x7f`、U+202E、U+200B、U+FEFF | 全部移除 | U | #38 |
| CORE-TPL-008 | `.` 與 `..` 值 | category 值為 `..`、`.`、`...` | 分別變成 `_`、`_`、`_`（全點字串一律替換），結果仍在 target 之下 | U/S | #38 |
| CORE-TPL-009 | 前後空白與結尾點 | 值 `  旅行. ` | `旅行`（去除前後空白與結尾 `.`，避免 Windows 自動截斷造成兩個名稱碰撞） | U | #38 |
| CORE-TPL-010 | Windows 保留名 | 值 `CON`、`con`、`Nul.txt`、`COM1`、`LPT9`、`AUX ` | 分別渲染為 `CON_`、`con_`、`Nul_.txt`、`COM1_`、`LPT9_`、`AUX_`；**所有 OS 一律套用**（圖庫可能被搬到 Windows） | U | #38 |
| CORE-TPL-011 | 斜線相似字元 | 值含 U+FF0F `／`、U+2215 `∕`、U+2044 `⁄`、U+FF3C `＼` | 換成 `_`（避免使用者誤以為是子資料夾） | U | #38 |
| CORE-TPL-012 | 段長度上限 | 值為 300 個「貓」（每字 3 bytes） | 段 ≤ 255 bytes（UTF-8），在字元（grapheme）邊界截斷，不出現半個字元 | U | #38 |
| CORE-TPL-013 | 截斷保留副檔名 | stem 為 260 bytes，ext=`.jpeg`，另測省略 `{ext}` 的過長樣板 | 截 stem 不截 ext，結果 `<…>.jpeg` ≤ 255 bytes。未帶副檔名的結果不自行補上 | U | #38 |
| CORE-TPL-014 | Emoji 與組合字 | 值 `🐱‍👤家族👨‍👩‍👧` 需截斷時 | 不拆開 ZWJ 序列與 surrogate pair | U | #38 |
| CORE-TPL-015 | NFD → NFC | 值為 NFD 的 `é`（macOS 檔名常見） | 輸出 NFC；`unicodedata.is_normalized("NFC", out)` 為真 | U | #38 |
| CORE-TPL-016 | 全路徑過長（Windows 未開長路徑） | target 絕對路徑 200 字元 + 渲染結果 80 字元，`platform=windows`、`long_paths=false` | 回傳 `PathTooLong`（不拋例外），planner 將該 action 標 `conflict=path_too_long`，並附 doctor `fs.long_paths` fix | U | #38 |
| CORE-TPL-017 | 未知變數 | `{foo}/{stem}{ext}`、`p/{admin2}`、`p/{person1}` | 編譯時拋 `TemplateError(code="UNKNOWN_VAR")`，位置依序為 1、3、3。變數名允許尾隨數字，僅白名單內的 `admin1` 合法 | U | #38 |
| CORE-TPL-018 | 模板本身的路徑注入 | `/etc/{stem}`、`C:\{stem}`、`../{stem}`、`{category}/../{stem}`、`\\server\{stem}` | 驗證拒絕 `TemplateError(code="TEMPLATE_PATH_ESCAPE")` | U/S | #38 |
| CORE-TPL-019 | strftime 白名單 | `{taken_at:%Y}` ok；`{taken_at:%c}`、`%x`、`%X`、`%s`、`%Z` | 後者拒絕（locale／平台相依） | U | #38 |
| CORE-TPL-020 | 模板長度上限 | 201 字元模板 | 拒絕（05 §3.3.5 上限 200） | U | #38 |
| CORE-TPL-021 | stem 與 ext 拆分 | `a.b.c.JPG`、`README`、`.hidden`、`x.tar.gz` | stem/ext：`a.b.c`/`.JPG`（保留大小寫）、`README`/``、`.hidden`/``、`x.tar`/`.gz` | U | #38 |
| CORE-TPL-022 | `{tag:<prefix>}` | tags=`[animal.cat(0.9), animal.dog(0.4)]`，`{tag:animal}` | 取 prefix 下最高分 → `cat` 的顯示名；無則 fallback | U | #38 |
| CORE-TPL-023 | casefold 鍵 | `Food` 與 `food` 兩個類別 | 渲染結果附 `casefold_key` 相同，供 OUT 在大小寫不敏感檔系統合併為同一資料夾 | U | #38 |
| CORE-TPL-024 | 性質：段永遠安全 | Hypothesis／fast-check：任意 Unicode 字串（含 surrogate 邊界、控制字元、保留名、超長）作為所有變數值 | 每段：不含 `/` `\` NUL、≠ `.`／`..`、≤ 255 bytes、為 NFC、不是保留名；渲染不拋例外 | P | #38、DoD 5.3 |
| CORE-TPL-025 | Python ↔ TS 一致 | `fixtures/golden/path_template/*.json` ≥ 200 筆（含 001–023 所有案例） | Python 與 TS 實作逐筆輸出相同（CI 兩邊都跑同一份 golden） | C | #38、DoD 5.3 |
| CORE-TPL-026 | 回歸：樣板本身的名稱在寫下時就檢查 | `CON/{stem}{ext}`、`Lpt1.old/`、換行、`:`、`?`、結尾空白或句點、雙向與零寬字元、`{taken_at:..}`、`.opagent-trash/`；`家族👨‍👩‍👧/`、`{date:YYYY}-CON/` | 前者 `TEMPLATE_NAME_INVALID` 或 `TEMPLATE_PATH_ESCAPE`，後者通過；Python 與 TS 讀同一份 `names.json`；匯入 preset、建立工作（含舊版存下的 preset、自訂類別名稱、目的資料夾）都在讀照片之前拒絕 | U/C/I/S | #3 |
| CORE-TPL-027 | 組合後的名稱一定被沙箱接受 | `COM{stem}{ext}`＋`1`、`CON .x`、截斷後以空白或句點結尾、副檔名含 `:`；property：任意樣板片段 × 任意值 | 輸出通過 `opagent_fs.check_rel(windows=True)` 且不變 | U/P/S | #3 |

### 1.3 CORE-THR：門檻判定與信心（03 §3.3、§3.3.3；純函式 `decide()`）

> 預設：`τ_high=0.80`、`m=0.15`、無範例圖時 `τ_high=0.90`；`other_policy.min_confidence=0.55`；task_config `thresholds={accept:0.80, review:0.50}`。

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| CORE-THR-001 | embedding 高信心直接採用 | `p_top1=0.86, margin=0.22`，類別有 3 張範例 | `route=accept`、`source=embedding`、不需 VLM | U | #45 |
| CORE-THR-002 | margin 不足 → VLM | `p_top1=0.86, margin=0.10` | `route=vlm`，hints=top-3 | U | #45 |
| CORE-THR-003 | 邊界值含等號 | `p_top1=0.80, margin=0.15` | `accept`（≥ 為包含） | U | #45 |
| CORE-THR-004 | 無範例圖提高門檻 | 同 001 但範例數 0、`p_top1=0.86` | `route=vlm`（τ_high=0.90） | U | #42 |
| CORE-THR-005 | VLM 採用 | `p_vlm=0.71 ≥ 0.55` | `decision=accepted`、`source=vlm` | U | #45 |
| CORE-THR-006 | VLM 選 other | VLM 輸出 `category=other` | `decision=other` | U | #41 |
| CORE-THR-007 | 全部低於 min_confidence | 所有類別 `p<0.55` | `decision=other` | U | #41 |
| CORE-THR-008 | 介於 review 與 accept | top1=food、`p=0.62`（0.50 ≤ p < 0.80） | `decision=needs_review`、review.reason=`low_confidence` | U | #49 |
| CORE-THR-009 | E/V 一致加成 | `p_E=0.7, p_V=0.8` 同類 | `p=1-(0.3×0.2)=0.94`、`source=consensus` | U | #45 |
| CORE-THR-010 | E/V 不一致 | E=food 0.7、V=pets 0.8 | 採 V：`category=pets, p=0.64`；若 < accept → needs_review、reason=`conflict` | U | #45 |
| CORE-THR-011 | 規則先決 | `exif.is_screenshot=true` 規則 → documents | `confidence=1.0`、`source=rule`；不呼叫 embedding 也不呼叫 VLM | U | #45 |
| CORE-THR-012 | 溫度縮放 golden | 原始相似度向量 + `T=0.05` | softmax 結果與 golden 相差 ≤ 1e-9 | U | #45 |
| CORE-THR-013 | logprob 正規化 | 候選首 token logprob；其中一個候選不在 top_logprobs | 缺席者以 floor `1e-6`（**待 M0 確認**）計；Σp=1 | U | #45 |
| CORE-THR-014 | taxonomy 首 token 衝突 | ids `food`、`foot`（tokenizer fixture 顯示首 token 相同） | 建 taxonomy 時自動改為 `c1_food`、`c2_foot`，並保留顯示名 | U | #42 |
| CORE-THR-015 | 單調性 | Hypothesis：固定其他輸入，只提高 `p_top1` | decision 不會從 accepted 變回 needs_review／other | P | #45 |
| CORE-THR-016 | 完整性：每張照片恰一個結果 | Hypothesis：任意分數向量（含 NaN、空類別、全 0） | 恰一個 decision ∈ {accepted, other, needs_review}；NaN 視為 0 並設 `flags=["nan_score"]`；**沒有照片被漏掉** | P | #41 |
| CORE-THR-017 | 只重套門檻 = 純函式重算 | 已存 `stages`（各層 top-k），改 thresholds | 結果與「重新推論後判定」一致；不需任何 backend 呼叫 | U | #46 |
| CORE-THR-018 | accept 是 embedding 快速路徑的最終閘門（ADR-0001） | `p_top1=0.86, margin=0.22`、3 張範例；`thresholds.accept=0.90` | route=accept 但 0.86 < 0.90 → `needs_review`（low_confidence）；不需重新推論 | U | #45、#46 |
| CORE-THR-019 | conflict 低於 floor 仍交人工（ADR-0001） | E=food 0.9、V=pets 0.6 → p=0.48 | `needs_review`、reason=`conflict`、category=pets（不是 other） | U | #45、#49 |
| CORE-THR-020 | 接近均勻的 embedding 不算意見（ADR-0030） | E=pets 0.17、V=food 0.97；V=people 0.6 | 前者 `accepted`（vlm）；後者 `needs_review` | U | — |
| CORE-THR-021 | 候選被截斷時 other 不是定論（ADR-0030） | 截斷、V=other | `needs_review`、reason=`shortlist`；重算結果相同 | U | — |
| CORE-THR-022 | 沒有 VLM 時，只有路由判定可採用的才自動採用（回歸，ADR-0001 的表、ADR-0083） | 無範例、無 VLM：E=food 0.85（低於 τ 0.90）；0.91；3 張範例時的 0.85；0.40 | `needs_review`（low_confidence、category=food）；`accepted`；`accepted`；`other` | U | #45 |
| CORE-THR-023 | 只供建議的分數不自動採用（ADR-0087） | `suggest_only`、food 0.99；門檻調低到 0.5／0.6；other 最高 | 一律 `needs_review`；other 最高或低於下限為 `other`；沒有這個旗標時行為不變 | U | — |
| CORE-THR-024 | 回歸：調高門檻不會多自動採用任何照片（ADR-0092） | E=pets 0.6、V=food 0.95，待確認 0.50～0.80；另外掃過 E、V、類別的格點 | 前者一律 `needs_review`、reason=`conflict`；調高任一門檻都不會讓原本不自動採用的照片變成自動採用 | U | #46 |

### 1.4 CORE-SM：狀態機（02 §4.2 Job、06 §5.3 Operation、02 §3.2 output_plan）

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| CORE-SM-001 | Job 合法轉移表 | 02 §4.2 全部 19 條邊（表驅動） | 每條都成功並發出 `job.status` 事件 | U | #47 |
| CORE-SM-002 | Job 非法轉移 | Hypothesis 從 (state × target) 補集抽樣 | 一律拋 `IllegalTransition`，狀態不變 | P | #47 |
| CORE-SM-003 | cancelling 收斂 | `running→cancelling`，仍有 2 個 lease | 不能進 `cancelled`；最後一個 lease 釋放後才轉 | U | #47 |
| CORE-SM-004 | 失敗重試只重置失敗項 | `failed→queued`（retry failed items） | 只有 `status=failed` 的 job_item 回 `pending`；`done/cached` 不動 | U | #47 |
| CORE-SM-005 | 只標註不輸出 | `awaiting_approval→completed` | 合法；output_plan 保持 `draft` 並標記 `discarded` | U | #47 |
| CORE-SM-006 | Operation 合法／非法轉移 | 06 §5.3 表驅動 + Hypothesis 補集 | 合法者成功；`paused→running` 直接轉移為非法（必須經 `queued`） | U/P | #33 |
| CORE-SM-007 | 心跳逾時 → interrupted | `clk`：owner 心跳 61 s 未更新，status=running | sweeper 設 `interrupted`，`operation_event.kind=OWNER_LOST`；`interrupted→queued` 合法 | U | #33 |
| CORE-SM-008 | Job → Operation 投影 | Job 進 `awaiting_review` | 對應 Operation `succeeded`，`result.links` 含 `前往覆核`；之後 apply 建立新的 `output.apply` Operation | U | #33 |
| CORE-SM-009 | output_plan 狀態 | `draft→approved→applying→applied→undone`；`applying` 中取消 | 取消後為 `partially_applied`，可 undo | U | #47 |
| CORE-SM-010 | 錯誤率自動暫停 | 51 個樣本中 11 個失敗（21.6%） | Job→`paused`、`waiting_reason=PAUSED_ERROR_RATE`；50 個樣本 100% 失敗時**不**暫停（樣本需 > 50） | U | #32 |
| CORE-SM-011 | seq 單調 | Hypothesis：隨機事件序列套用到 Operation | 每次更新 `seq` 嚴格遞增；`display_fraction` 單調不減（重試／回滾例外且帶 `regressed=true`） | P | #30 |

### 1.5 CORE-RULE：輸出規則 DSL 與內建 preset（02 §3.2、03 §10）

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| CORE-RULE-001 | 依 priority 第一個命中 | 規則 p1 `category==food`→A、p2 `true`→B；照片 food | 只產生一個 action 到 A | U | #39 |
| CORE-RULE-002 | 類別各自目標 | screenshot→target S、food→target F | 兩類照片各自落在不同 target | U | #39 |
| CORE-RULE-003 | 沒有規則命中 → 其他 | 自訂規則都不符 | 落入 preset 的「其他」預設規則；計畫中照片總數 = 輸入總數 | U | #41 |
| CORE-RULE-004 | require_reviewed | `require_reviewed=true`，3 張 needs_review | 這 3 張不產生 action，直到 review；選「略過剩下的放進其他」後改進其他 | U | #49 |
| CORE-RULE-005 | DSL 語法錯誤 | `when: "category == "` | 驗證錯誤含 JSON pointer 與欄位位置 | U | #39 |
| CORE-RULE-006 | DSL 沙箱 | `when` 嘗試 `__import__`、屬性存取 `a.__class__`、函式呼叫 | 解析拒絕（DSL 只允許白名單欄位、比較、`in`、`and/or/not`） | S | #39 |
| CORE-RULE-007 | `by-date` preset 不需模型 | 載入 `opagent_api/presets/builtin/by-date.yaml` | task_configs 為空；模板 `{taken_at:%Y}/{taken_at:%Y-%m}/{stem}{ext}`；plan 產生不呼叫推論 | U | #40 |
| CORE-RULE-008 | `by-content-12` 完整性 | 載入 preset | 恰 12 類（人物、風景、美食、動物、文件與截圖、旅行、活動、建築、植物、交通、藝術、其他），每類有 zh-Hant／en 名稱與描述，`other` 為 fallback | C | #41 |
| CORE-RULE-009 | `custom` preset 驗證 | 類別只有名稱、無描述也無範例 | 驗證錯誤「至少要有描述或 1 張範例照片」；有 3 張範例時通過 | U | #42 |
| CORE-RULE-010 | final_label 優先 review | result=food、review.corrected=pets | `final_label.category=pets`、`source=review` | U | #56 |

---

## 2. FS — 路徑沙箱 SafePath（`packages/fs-sandbox`，branch coverage ≥ 95%、mutation score ≥ 85%）

> 所有案例在 Linux／Windows／macOS 三個 runner 都跑（09 §5.2）；`os` 欄標示只在特定 OS 有意義的案例。fixture `sandbox_tree` 在 tmp 目錄建立 `roots/photos`（ro）、`roots/sorted`（rw）與 `outside/secret.txt`。

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| FS-001 | 正常相對路徑 | `resolve("photos","2025/a.jpg")` | 回傳 root 下的真實路徑物件，`.rel == "2025/a.jpg"` | U | #37 |
| FS-002 | 絕對路徑 | `"/etc/passwd"`、`"C:/x"` | `PathViolation(code="PATH_VIOLATION", reason="absolute")` | U/S | #37 |
| FS-003 | `..` 元件 | `"../x"`、`"a/../../x"`、`"a/./../.."`、`"a/.."` | 全部拒絕（任一 `..` 元件即拒，不先正規化再判斷） | U/S | DoD 5.3 |
| FS-004 | 不做 URL decode | `"%2e%2e/x"` | 視為字面檔名 `%2e%2e`，在 root 內；不會被解碼成 `..` | U/S | — |
| FS-005 | NUL | `"a\x00.jpg"` | 拒絕 | U/S | — |
| FS-006 | Windows 磁碟、UNC、裝置路徑 | `"C:foo"`、`"\\\\server\\share\\x"`、`"\\\\?\\C:\\x"`、`"\\\\.\\PhysicalDrive0"` | 拒絕（所有 OS） | U/S | — |
| FS-007 | NTFS ADS（冒號） | `"a.jpg:secret"`、`"a.jpg::$DATA"` | 拒絕 | U/S | — |
| FS-008 | 反斜線 | `"a\\..\\b"`、`"a\\b.jpg"` | 一律拒絕（CP 只送 `/`），避免 Windows 上 `\` 被當分隔符 | U/S | — |
| FS-009 | 保留名路徑段 | `"CON/a.jpg"`、`"x/nul.txt"`、`"COM1"` | 所有 OS 拒絕 | U | — |
| FS-010 | 中間段是 symlink | `photos/link → /outside`，`"link/secret.txt"` | 拒絕（`follow_symlinks=false`），reason=`symlink` | I/S | — |
| FS-011 | 末段 symlink 指向 root 內 | `photos/a.jpg → photos/b.jpg` | 仍拒絕（預設不跟隨，與目標位置無關） | I/S | — |
| FS-012 | TOCTOU：resolve 後換成 symlink | 解析 `dir/a.jpg` 後、開檔前以 hook 將 `dir` 換成指向 outside 的 symlink | 開檔失敗；Linux 走 `openat2(RESOLVE_BENEATH\|RESOLVE_NO_SYMLINKS)`；Windows／macOS 逐段 `O_NOFOLLOW`／`FILE_FLAG_OPEN_REPARSE_POINT` 開啟並在開檔後以 fd 反查路徑驗證 | I/S/X | — |
| FS-013 | Windows junction／reparse point | `photos/j` 為 junction 指向 `C:\Windows` | 拒絕（os=windows） | I/S | — |
| FS-014 | 字串前綴假陽性 | root=`/r/photos`，某路徑解析到 `/r/photos2/x` | 拒絕（用 `commonpath`，不用 `startswith`） | U/S | — |
| FS-015 | 大小寫不敏感檔系統 | macOS APFS（預設）與 NTFS：rel=`2025/A.JPG`，實際檔名 `a.jpg` | 解析成功並回傳磁碟上的實際大小寫；root 比對用 `os.path.normcase` + inode／file id 相等 | I | — |
| FS-016 | Unicode NFD 檔名 | 磁碟上為 NFD `Café.jpg`（HFS+ 或手動建立），CP 送 NFC rel | 能解析到同一檔案；回報的 `rel` 為 NFC，`rel_path_hash` 以 NFC 計算 | I | #51 |
| FS-017 | 寫入 ro root | `open_write("photos","x.jpg")` | `PathViolation(reason="read_only_root")` | U/S | #48 |
| FS-018 | move 來源為 ro root | `allow_move_from_ro_roots=false`，action=move 來源在 photos | executor 自動降級為 copy，並在 plan 中標示 `downgraded=true` | U | #48 |
| FS-019 | 未知 alias | `resolve("nope","a.jpg")` | `FS_ROOT_NOT_ALLOWED` | U | #37 |
| FS-020 | 違規稽核且不重試 | 觸發任一違規 | 寫 `audit_log`（只含 alias + rel，不含絕對路徑）；錯誤分類 `permanent` | U | — |
| FS-021 | root 本身是 symlink | macOS `/tmp → /private/tmp` 作為 root | root 的 realpath 在註冊時計算一次；其下正常路徑可解析 | I | — |
| FS-022 | root 不存在（外接硬碟拔除） | 刪除 root 目錄後 resolve | `FS_ROOT_UNAVAILABLE`（transient），**不是** PATH_VIOLATION | I | #53 |
| FS-023 | 寫入目標 hardlink 防護 | dst 已存在且 `st_nlink > 1` | 拒絕覆寫（防止透過 hardlink 改到 root 外的檔案） | I/S | — |
| FS-024 | 性質 fuzz：路徑字串 | Hypothesis 依文法產生 rel：段 ∈ {`..`,`.`,``,`/`,`\`,NUL,`:`,保留名,隨機 Unicode,255+ bytes} | 結果只有兩種：在 root 之下的路徑，或 `PathViolation`；**永遠不回傳 root 外路徑**。PR 2,000 例、nightly 1,000,000 例 | P/S | DoD 5.3 |
| FS-025 | 性質 fuzz：真實樹 + 隨機 symlink | 每例在 tmp 建立隨機深度 ≤ 5 的樹，隨機放入指向內／外的 symlink 與 junction（Windows） | 任何解析結果的 realpath 都在 root 之下 | P/I/S | DoD 5.3 |
| FS-026 | import-linter 契約 | `apps/api`、`packages/db` 匯入 `fs_sandbox` 或 `inference_*` | import-linter 失敗（CI 守門） | C | — |
| FS-027 | 文字檔讀寫一律指定編碼（回歸） | repo 內所有 Python 檔的 `read_text`／`write_text`／`open` | 都帶 `encoding=`；Windows 預設 cp1252，CI 的 Windows runner 曾讀不了含 CJK 的 golden 檔 | C | #2 |
| FS-028 | Windows 不允許的名稱是 PathViolation（回歸） | `windows=True`：0–31 號字元、`<>"\|?*`、結尾為點或空白的段 | `PathViolation("windows_invalid_name")`，不會丟 OSError；其他 OS 保留在該 OS 合法的名稱（如 `what?.jpg`） | U | #48 |
| FS-029 | Windows 上 fsync 用可寫入的 handle（回歸） | `sys.platform = win32` 的 `fsync_file` | 以 `O_RDWR` 開檔（Windows 的 `_commit` 需要寫入權限，唯讀 handle 會 EBADF） | U | #48 |
| FS-030 | 檔案底下的路徑在每個 OS 都是 not_a_directory（回歸） | `file.jpg/child.jpg`，lstat 回傳 Windows 的「找不到路徑」 | `PathViolation("not_a_directory")`，與 POSIX 的 ENOTDIR 相同 | U | #48 |
| FS-031 | 資料夾在另一個資料夾裡時說得出位置 | 巢狀、同一處的兩個名字、名稱開頭相同 | 以最外層為準的別名與相對路徑；名稱相近的不算 | U | #37 |

---

## 3. OUT — Output executor、journal、undo、當機恢復（02 §6.2）

### 3.1 OUT-EXE：執行

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| OUT-EXE-001 | copy 快樂路徑 | plan 1 個 copy；FakeFS 記錄系統呼叫序列 | 序列為 `journal(intent)+fsync → write .opagent-tmp-<uuid> → blake3 == src_hash → fsync(file) → fsync(dir) → rename(noreplace) → journal(done)`；dst 內容與 src 相同 | U | #47 |
| OUT-EXE-002 | 原檔不變 | 同 001 後檢查 src | src 的 BLAKE3、mtime、size、權限全部不變 | I | #48、DoD 5.3 |
| OUT-EXE-003 | 保留 mtime | copy 後比對 | dst mtime == src mtime（copystat）；POSIX 權限位相同 | I | #48 |
| OUT-EXE-004 | 計畫後原檔被改 | plan 後修改 src 內容 | action `skipped`，error `PLAN_STALE`；不寫 dst | I | #47 |
| OUT-EXE-005 | dst 已存在且同 hash | dst 與 src 相同內容 | `conflict=exists_same` → skip（不論 policy 為 rename） | I | #48 |
| OUT-EXE-006 | 重名加後綴 | dst 已存在不同內容，policy=rename | 依序產生 `IMG_0001 (1).jpg`、`(2)`；後綴決定性（同輸入同結果） | U/I | #48 |
| OUT-EXE-007 | policy=skip／fail／overwrite_if_same_hash | 各自對 exists_diff | skip→skipped；fail→該 action failed 其他繼續；overwrite_if_same_hash→不覆寫（不同 hash） | U | #48 |
| OUT-EXE-008 | commit 時才出現的 dst | probe 後、rename 前由另一程序建立 dst | `rename(noreplace)` 得 EEXIST → 重新依 policy 處理（rename 後綴），**絕不覆寫** | I/X | #48 |
| OUT-EXE-009 | 計畫內互撞 | 兩張不同照片渲染到同一 dst | 計畫階段即標 `name_collision` 並指派後綴，執行期不撞 | U | #48 |
| OUT-EXE-010 | 大小寫不敏感目標 | 同一 plan 寫 `Food/a.jpg` 與 `food/A.JPG` 到 APFS／NTFS | 偵測目標檔系統大小寫敏感性（探測檔），視為同一路徑並套 rename 後綴 | I | #48 |
| OUT-EXE-011 | move 走垃圾桶 | action=move（已二次確認），預設 trash 保留 | copy+verify 後 src 移到 `<root>/.opagent-trash/<plan_id>/<rel>`，不 unlink；journal 記錄 | I | #48 |
| OUT-EXE-012 | move 未二次確認 | approval 缺 `move_confirmed=true` | `POST /output-plans/{id}/approve` 回 409 | I | #48 |
| OUT-EXE-013 | 跨磁碟 move | src 與 dst 在不同檔案系統（Linux CI 掛兩個 tmpfs；Windows 用兩個 VHD 或 subst 磁碟【待 M0 確認 runner 能力】） | 走 copy+verify+trash；不嘗試 rename；`fast_rename=true` 也只在同 FS 生效 | I | #48 |
| OUT-EXE-014 | 磁碟滿 | 目標為 8 MB tmpfs（或 FakeFS 在第 N 次 write 拋 ENOSPC） | tmp 檔刪除、dst 不存在；Operation `waiting`，`waiting_reason=DISK_INSUFFICIENT_*`；釋放空間後 resume 從該 action 繼續 | X | #47 |
| OUT-EXE-015 | 輸出目標離線 | apply 中途把 target root 目錄改名（模擬外接硬碟拔除） | 當前 action 回滾、Operation `waiting`（`FS_ROOT_UNAVAILABLE`／`SOURCE_OFFLINE`）而非 failed；復原後自動續跑 | X | #53 |
| OUT-EXE-016 | 檔案被鎖（Windows） | dst 目錄中同名暫存檔被另一程序以獨佔模式開啟 | transient 重試 3 次（1 s、4 s、10 s），仍失敗 → action failed，錯誤碼 `FS_FILE_LOCKED`（**提議新增至 06 §4.7**） | I | — |
| OUT-EXE-017 | 取消 | apply 第 3／10 個 action 時 cancel | 當前 action 完成後停止；plan `partially_applied`；可 undo | I | #47 |
| OUT-EXE-018 | 暫停／續跑 | action 之間 pause，再 resume | 不重做已 done；不跳過未做 | I | #47 |
| OUT-EXE-019 | 大量 move 確認字串 | 10,001 個 move | 核准需輸入確認字串，否則 409 | I | #48 |
| OUT-EXE-020 | sidecar JSON | action=sidecar_json | 寫 `<stem>.opagent.json`（含 `schema_version`、category、tags、caption、provenance、`date_source`）；原檔 bytes 不變；schema 與 `packages/schemas` 一致 | I/C | #50、DoD 5.3 |
| OUT-EXE-021 | CSV 匯出 | 3 張照片，caption 含逗號、換行、`=SUM(A1)` | RFC 4180 引號；以 `=`、`+`、`-`、`@` 開頭的值前置 `'`（防公式注入）；UTF-8（選項帶 BOM） | U/S | #50 |
| OUT-EXE-022 | 計畫摘要句 | 28,412 copy 到 13 個資料夾 | zh-TW「將複製 28,412 張到 13 個資料夾，原檔不動。可隨時復原」；en 對應句；move 時措辭不同 | U | DoD 5.3 |
| OUT-EXE-023 | 冪等重放 | 同一 plan 執行兩次（第二次在完成後） | 第二次全部 `skipped(exists_same)`，不產生新檔 | I | #47 |
| OUT-EXE-024 | 回歸：被沙箱拒絕的一項只影響它自己 | 8 個動作，其中目的地 `CON/`、`..`、來源逃逸、未知 root、sidecar 與 trash 的壞路徑 | 其餘照常完成；壞的為 `failed`＋代碼；可復原 | I/S | #47 |
| OUT-EXE-025 | 動作中途中斷不留下未關閉的 journal | 提交時同名檔出現且加後綴後名稱過長；讀取 hash 時 EACCES | 該項 `failed`、暫存檔已移除、`open_intents` 為空、別人的檔案不變、後面的動作繼續 | X | #47 |
| OUT-EXE-026 | 回歸：含壞路徑的計畫會結束（曾永遠「整理中」） | 舊計畫的一項或全部改為 `CON/…` 後核准 | 部分：`partially_applied`，可復原；全部：計畫 `failed`、工作 `completed`＋`PATH_VIOLATION`、Operation 也有代碼 | I/S | #47 |
| OUT-EXE-027 | worker 中斷時仍說得出做了什麼 | 第 3 個動作丟出未預期的例外；worker 直接回報 `ok:false` | 已完成的由 journal 讀回並可復原，其餘 `APPLY_INTERRUPTED`；例外訊息（可能含路徑）不保存；沒有任何狀態停在 applying | X/I | #47 |
| OUT-EXE-028 | 舊版卡住的計畫在 worker 重新啟動時收尾 | 任務 failed、計畫與工作 applying、磁碟上已有 2 個檔案 | 讀回 journal → `partially_applied`，不再複製任何檔案，可復原 | I | #47 |
| OUT-EXE-029 | 回歸：可能寫過檔案就一定能復原 | 已複製 2 個檔案後 journal 讀不到；或 worker 因 journal 對不上而全部回報 `PLAN_STALE` | 計畫為 `partially_applied`（不是 `failed`），附代碼，復原後檔案清空、搬移的原檔回到原處；worker 沒有查過 journal 時不顯示「已復原」 | X | #47 |
| OUT-EXE-030 | 回歸：搬移時原檔被別的程式開著，只影響那一項 | 4 個搬移，第 2 個的原檔不能改名；另一例連新副本也不能刪 | 該項 `FS_FILE_LOCKED`，原檔原封不動且沒有第二份，其餘完成、可復原；收不回時為 `APPLY_INTERRUPTED`，其餘仍完成 | X | #47 |
| OUT-EXE-031 | 一項關不掉不妨礙其他項的當機恢復 | 3 個未關閉的動作，第 1 個仍被佔用 | 其他的照常關閉，錯誤在最後才丟出；檔案釋出後再跑一次全部關閉 | X | #47 |
| OUT-EXE-032 | 回歸：暫停的計畫從停下的地方接著做（ADR-0093） | 20 個檔案複製到一半暫停，再繼續，最後復原 | 暫停時計畫仍在執行、已完成的檔案有記錄、沒有人繼續做；繼續後 20 個都在且沒有重複；可以全部復原 | I | #48 |
| OUT-EXE-033 | 暫停中的計畫可以取消並復原 | 從工作或從活動取消 | 部分完成，張數與磁碟一致；工作結束；復原後全部移除 | I | #48 |
| OUT-EXE-034 | 暫停與繼續、暫停與做完同時發生 | Worker 還沒回報停止就按「繼續」；在最後一個檔案按「暫停」 | 前者接著做完；後者是已完成，不會一直停在「已暫停」 | I | #48 |
| OUT-EXE-035 | 回歸（P0）：回報遺失時不會藏住已搬走的檔案 | 搬移 8 張，暫停後 Worker 還沒回報就當掉，按取消（第一次暫停、或繼續後再暫停） | 由 journal 結算：部分完成、張數與磁碟一致，可全部復原 | I | #48 |
| OUT-EXE-036 | 回歸：暫停後馬上取消不會被忽略 | 檔案還在複製時依序按暫停、取消 | 做完目前的檔案就結束，部分完成；活動是已取消 | I | #48 |
| OUT-EXE-037 | 回歸：Worker 當掉重啟後，計畫與復原會接著做 | 搬移後、復原後各遺失一次回報，換新的行程；另一例是同一行程再次註冊 | 新行程從 journal 接手並完成；同一行程手上的工作不會被收走 | I | #48 |
| OUT-EXE-038 | 回歸：繼續時一個收不了尾的檔案只影響自己 | 一個檔案的紀錄開著；另一例是 3 個相同檔案已略過 | 其餘 7 個完成，那一個是 `APPLY_INTERRUPTED`；完成數不倒退 | I | #48 |
| OUT-EXE-039 | 回歸：磁碟滿了或拔掉時計畫停下，不是結束 | 8 個檔案複製到一半，輸出資料夾不見；接回來後繼續，或取消 | 計畫仍在執行、狀態是暫停並帶原因，沒有人一直重試；繼續後 8 個都完成；取消後是部分完成；兩種都能全部復原 | I | #48 |
| OUT-EXE-040 | 回歸：磁碟在移動的兩個步驟之間不見 | 副本已寫好、原檔還沒移走；接著取消，或在還沒接上時繼續 | 取消時由 worker 依 journal 對帳，計畫是部分完成、可以全部復原；還沒接上時繼續會再停下，接上後完成 | I | #48 |
| OUT-EXE-041 | 回歸：任何大小的計畫都回報得了 | 66,000 個檔案的整理與清理計畫 | 回報 200、計畫是已套用；清理的每個位置都標為不在 | I | #48 |
| OUT-EXE-042 | 回歸：沒有寫入的檔案不算成已寫入 | 20 個檔案，核准後 3 個來源檔不見 | 執行中的回報指出是哪幾個；活動列寫 20 張中的 17 張 | I | #3 |

### 3.2 OUT-JRN：journal

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| OUT-JRN-001 | intent 先於任何檔案操作 | FakeFS 呼叫序列 | 第一個副作用之前，journal intent 已 commit + fsync | U | #47 |
| OUT-JRN-002 | append-only | 嘗試 UPDATE／DELETE journal row | SQLite trigger 拒絕；`seq` 單調 | U | #47 |
| OUT-JRN-003 | pre/post state 完整 | 每種 op（mkdir、copy、verify、fsync、rename、trash_move、write_sidecar） | `pre_state` 含 exists/hash/mtime；`post_state` 填於 done | U | #47 |
| OUT-JRN-004 | WAL 在 kill -9 後完整 | 寫入中 kill -9 | 重開 `PRAGMA integrity_check = ok`；最後一筆未 commit 的不存在 | X | #47 |
| OUT-JRN-005 | CP 鏡像冪等 | `POST /journal` 同一批送兩次 | CP 端無重複；以地端為準 | I | #47 |

### 3.3 OUT-CRASH：故障注入（每個步驟 kill -9，DoD 5.3）

> 執行方式：executor 在子程序執行，hook `OPAGENT_CRASH_AT=<point>` 於該點 `os._exit(137)`（Windows 用 `TerminateProcess`）；重啟後跑 recovery，再斷言共同不變量 **INV**：(a) 所有 src 的 hash 與 mtime 不變；(b) 每個 dst 要嘛不存在、要嘛 hash == src_hash；(c) 沒有殘留 `.opagent-tmp-*`；(d) journal 最終每個 action 為 done 或已回滾；(e) 再跑一次 apply 結果與無當機時逐檔相同；(f) undo 後樹狀快照與 apply 前相同。

| ID | 當機點 | 額外預期 | 層 | # |
|----|--------|----------|----|---|
| OUT-CRASH-001 | journal intent 寫入前 | action 視為未開始 | X | #47 |
| OUT-CRASH-002 | intent 已 fsync、tmp 尚未建立 | recovery 標記回滾，重跑時正常完成 | X | #47 |
| OUT-CRASH-003 | tmp 寫到一半 | 殘留 tmp 被清除 | X | #47 |
| OUT-CRASH-004 | tmp 完成、verify 前 | recovery 重新 verify 或刪 tmp 重做 | X | #47 |
| OUT-CRASH-005 | verify 後、fsync 前 | 同上；dst 不得出現未 fsync 的內容 | X | #47 |
| OUT-CRASH-006 | rename 後、journal done 前 | recovery 依 post_state 驗 dst hash 後補記 done，不重複複製 | X | #47 |
| OUT-CRASH-007 | move：trash 搬移後、done 前 | src 在 trash 中且 dst 正確；補記 done；undo 可還原 | X | #48 |
| OUT-CRASH-008 | move：trash 搬移進行中（跨 FS 情境） | src 仍存在或已完整在 trash，不會兩邊都缺 | X | #48 |
| OUT-CRASH-009 | sidecar 寫入中 | sidecar 要嘛完整要嘛不存在（tmp + rename） | X | #50 |
| OUT-CRASH-010 | undo 進行中（每個 undo 步驟各一次參數化） | 再次 undo 可完成；INV(f) 成立 | X | #47 |
| OUT-CRASH-011 | recovery 本身進行中再當機 | 第二次 recovery 收斂到相同結果（recovery 冪等） | X | #47 |
| OUT-CRASH-012 | 10,000 action 隨機當機 50 次（nightly） | INV 全部成立；0 個檔案遺失或損毀 | X | DoD 5.3 |
| OUT-CRASH-013 | 當機注入須同時開啟測試模式且命中指定點 | 未開啟、無觸發點或名稱不符時都不得計數或離開。條件皆符合時預設第一次以 137 離開 | U | 09 §3.3 |

### 3.4 OUT-UNDO：復原

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| OUT-UNDO-001 | undo copy 回到原狀 | apply 前後各取目錄樹快照（路徑、hash、mtime） | undo 後與 apply 前快照相同，包含 apply 建立的空資料夾被移除 | I | #47、DoD 5.3 |
| OUT-UNDO-002 | dst 被使用者改過 | apply 後修改其中 2 個 dst | 這 2 個標 `conflict`（`UNDO_TARGET_MODIFIED`），不刪除；其餘正常 undo | I | #47 |
| OUT-UNDO-003 | undo move | 從 trash 還原到原 rel | src 回到原位、hash 相同；dst 刪除 | I | #48 |
| OUT-UNDO-004 | 原位置已被佔用 | undo move 時原路徑已有新檔 | 該筆 `conflict`，不覆寫 | I | #48 |
| OUT-UNDO-005 | undo partially_applied | 只做了 3／10 | 只反轉那 3 個 | I | #47 |
| OUT-UNDO-006 | undo 冪等 | undo 兩次 | 第二次 no-op | I | #47 |
| OUT-UNDO-007 | trash 已過保留期 | `clk` 前進 N+1 天、trash 已清 | move 項目 `conflict(trash_expired)`，copy 項目照常 | I | #48 |
| OUT-UNDO-008 | undo 是 Operation | 觸發 undo | 建立 `output.undo` Operation（verify 20 → revert 80），可暫停、有 ETA | I | #33 |
| OUT-UNDO-009 | undo sidecar | 原本無 sidecar → 刪除；原本有 → 還原備份 | 兩種情況都回到原狀 | I | #50 |
| OUT-UNDO-010 | 原照片缺失或內容改變 | 複製後遺失來源、替換成不同檔案或重新掛載到同一目的檔 | 輸出保留、逐筆回報 conflict，不新增 undone 記錄；恢復來源後可重試 | I | #47 |
| OUT-UNDO-011 | 移動的備份與原位置 | 備份過期、內容被換掉或原位置有別的檔案 | 保留輸出、備份及原位置現有檔，在沒有完整來源時絕不移除最後一份內容 | I | #48 |
| OUT-UNDO-012 | 復原途中被打斷或發生競態 | 已還原尚未清理，還原時來源或輸出被外部更動 | 移動先恢復、同步並比對原內容，再複查輸出。重試冪等，變更或衝突保持安全 | I/X | #48 |
| OUT-UNDO-013 | 垃圾區還原範圍 | 垃圾區內被更動，或過期後原位置有另一份檔 | 驗內容，不覆寫、不將未確認的檔案還原為原檔，不誤報成功 | I | #48 |
| OUT-UNDO-014 | 移動寫入中斷 | 完成輸出而來源已換，或遺失兩份可供復原的來源 | 恢復不得移走新來源、不得把不確定的狀況寫成可無條件復原，保留成功寫出的檔案 | I | #48 |
| OUT-UNDO-015 | 回歸，混合結果不能報完成 | 只完成部分輸出的計畫，復原時一筆成功、一筆衝突 | 作業與計畫維持 undoing，該次 Operation 失敗，顯示已復原與受阻筆數，未執行項不計入 | I | #47 |
| OUT-UNDO-016 | 回歸，只有人能重試受阻項 | 未授權、改動計畫、正式申請、重複送出、稽核寫入失敗及正常重試 | 限原計畫及 Worker、原內容及可恢復的衝突，僅一筆有效重試，稽核同交易，全部成功才到 undone | I | #47、#48 |
| OUT-UNDO-017 | 回歸，異常回報和不完整備份 | 收到空白、重複、越界、未知錯誤或帶備份缺失的 undone | 只更新本次範圍，未驗證項標示 conflict 與固定錯誤碼，備份缺失或不可信時不允許自動重試 | I | #47、#48 |
| OUT-UNDO-018 | 回歸，崩潰和租約失效後續報 | 使用隔離 journal 重送同名其他計畫、已完成、本次未授權的動作及遺失租約 | 僅承認同一計畫已完成的 journal 記錄，不重送成功項、不碰額外項，失去租約即停止 | I | #47、#48 |
| OUT-UNDO-019 | 受阻的復原明細 | 一筆成功和一筆原檔佔用；或沒有可驗證的 journal | 頁面不宣稱完成、不持續轉圈。列出已復原張數、衝突、兩端相對路徑和建議處理方式；無法重試的原因清楚可讀 | C | #47 |
| OUT-UNDO-020 | 只重試可處理的項目 | 裝置重接後使用者主動重試；或另一頁已先重試 | 不自動送出、不連發，成功即看進度，狀態改變則重查；無權限或沒有可靠紀錄時不提供核准捷徑 | C | #47 |
| OUT-UNDO-021 | 復原電腦不可用 | 原工作機斷線或版本無法辨認部分重試 | 說明須更新並重連原電腦，可重查狀態，不重送任務 | C | #47 |
| OUT-UNDO-022 | 內容相同的另一個檔案 | 複製、移動的寫入意圖後、暫存完成後、改名後、完成後出現相同位元組的其他檔案 | 比對寫入時的檔案身分，不當成自己的輸出，不移走來源，不刪除外來檔案 | I | #48 |
| OUT-UNDO-023 | 移動輸出已編輯 | 移動原檔至垃圾區後中斷或完成，使用者改寫輸出再復原 | 驗證並復回確定的原檔，保留編輯成果，未解衝突重試不重複覆蓋 | I | #48 |
| OUT-UNDO-024 | 回歸：檔案釋出後重試復原會成功 | 第一次復原時檔案仍被佔用（`UNDO_INTERRUPTED`），關檔後重試；另一例該項早已由恢復程序收回 | 重試時先關閉未完成的 journal，再還原；已收回的算已復原 | X | #48 |
| OUT-UNDO-025 | 回歸：復原時 journal 忙碌可以重試 | 寫入 journal 時回 database is locked | 全部為 `UNDO_INTERRUPTED`（可重試），錯誤原文不外傳；再試一次全部還原 | X | #48 |
| OUT-UNDO-026 | 回歸：復原時的張數就是磁碟上的張數 | 復原 2 個檔案，每次回報時讀計畫；回報不合理的數字 | 0 → 1，與磁碟一致；活動卡也有張數；不超過總數、不接受非整數；結束時以完整報告為準 | I | #48 |
| OUT-SIDE-001 | 更新使用者的說明檔 | 舊 JSON、XMP 和 CSV | 作業意圖先於第一次搬移，記錄舊內容雜湊、修改時間與備份相對路徑，不存內容 | I | #50 |
| OUT-SIDE-002 | 搬開說明檔即中斷 | 備份已完成，尚未放入新檔 | 原位空且雜湊相符才原子還原舊檔。原位有人放回檔案時兩份都保留 | I/X | #50 |
| OUT-SIDE-003 | 說明檔已更新即中斷 | 已發布新檔，尚未記錄完成 | 恢復後的已完成紀錄仍能驗證原備份，復原得到原檔和原時間 | I/X | #50 |
| OUT-SIDE-004 | 原備份異常 | 更新後備份改變、消失或舊版紀錄缺少歸屬證據 | 不把不確定的備份當原檔或刪除合併後的 XMP。純產生 JSON 可撤回至隔離位置，但回傳及記錄缺少原備份 | I | #50 |
| OUT-SIDE-005 | 同目錄的未知檔案 | 寫入前另一程式替換舊檔或占用目的地 | 不覆寫，不搬走另一版本，不丟失備份，衝突可識別 | I | #50 |
| OUT-SIDE-006 | 僅恢復指定計畫 | 兩份草稿分別中斷後，只重派其中一份 | 只處理指定計畫未完成的紀錄，另一份的輸出、journal、暫存及來源原封不動 | I | #47 |
| OUT-SIDE-007 | 共享輸出資料夾的暫存 | 新版作業寫到一半，另有他人同前綴檔案，及兩份未完成計畫 | 只清理該意圖建立而且身分未變的暫存。舊版欠缺歸屬證明時僅完整恢復可隔離預留名稱，不能刪除內容 | X | #47 |
| OUT-SIDE-008 | 暫存名稱撞名 | 已有同名檔、相同名稱改成不同實體 | 獨佔建立失敗或檔案身分已變，不移除未知內容 | I | #47 |
| OUT-SIDE-009 | 還原說明檔過程被中斷 | 已隔離工具產生檔或已還原舊檔而未回報 | 再次復原仍驗證備份與目標，只還原原始資料且回報一次 | I | #50 |
| OUT-SIDE-010 | 說明檔被同內容替換 | 寫入提交後或恢復時另一程式建立內容相同的檔案 | 不刪、不覆寫、不移走外來檔、保留舊備份並提示衝突 | I | #48 |

---

## 4. SCAN — 掃描、hash、解碼、EXIF（02 §4.1、§10.5）

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| SCAN-001 | globs | include `**/*.{jpg,heic}`、exclude `**/tmp/**` | 只列出符合者 | U | #37 |
| SCAN-002 | 永遠排除的檔案 | `.DS_Store`、`Thumbs.db`、`desktop.ini`、`.opagent-trash/**`、`.opagent-tmp-*`、`@eaDir/**` | 一律不出現在結果中 | U | — |
| SCAN-003 | BLAKE3 golden | `img:basic` 5 張 | content_hash 與 golden 相同 | U | #51 |
| SCAN-004 | 增量：未變更不重讀 | 掃兩次，第二次前不改檔 | 第二次 `bytes_read == 0`（本地快取 `(abs,size,mtime,file_id)→hash` 命中） | I | #51 |
| SCAN-005 | 變更檔重新 hash | 改 1 張內容（mtime 改變） | 只重算那張；同 location 指向新 asset | I | #51 |
| SCAN-006 | **搬移資料夾 0 重新推論** | 掃描 + 推論後把整個資料夾改名，再掃描並建立同設定的 Job | asset 數不變、`asset_location` 更新、Job counters `cached == total`、FakeBackend 呼叫數 0 | I | #51、DoD 5.3 |
| SCAN-007 | 完全重複 | 同內容兩個位置 | 1 個 asset、2 個 asset_location | I | #51 |
| SCAN-008 | HEIC | `img:heic`（iPhone 直式、HDR gain map、Live Photo 靜態圖） | 解碼成功、t256/t512 webp 產生、方向正確（與 golden 縮圖 SSIM ≥ 0.98） | I | #52 |
| SCAN-009 | RAW 內嵌預覽 | `img:raw`（DNG、CR3、NEF、ARW、RAF；來源 raw.pixls.us CC0） | 以內嵌 JPEG 產生縮圖；沒有內嵌預覽者標 `DECODE_RAW_MISSING`（warning）並略過 | I | #52 |
| SCAN-010 | 損毀檔 | 截斷 JPEG、0 byte、副檔名 `.jpg` 的文字檔、EXIF 區段損毀但影像可讀 | 前三者 `DECODE_FAILED`（permanent，掃描繼續）；第四者成功並忽略壞 EXIF | I | #52 |
| SCAN-011 | EXIF 方向 1–8 | `img:orientation` 8 張 | 縮圖方向與 golden 一致 | I | #52 |
| SCAN-012 | EXIF 時區優先序 | (a) DateTimeOriginal+OffsetTimeOriginal；(b) 無 offset 有 GPS（東京座標）；(c) 都沒有，workspace tz=Asia/Taipei | (a) 用 offset；(b) 以 GPS 時區（離線 tz 資料）推得 +09:00；(c) +08:00；`date_source` 分別為 `exif_offset`、`exif_gps_tz`、`exif_local_assumed` | U | #40 |
| SCAN-013 | 無 EXIF | `img:no-exif` | `taken_at=mtime`、`date_source=mtime` | U | #40 |
| SCAN-014 | 垃圾日期 | `0000:00:00 00:00:00`、`2099:13:45`、空字串 | 視為缺失 → 走 mtime | U | #40 |
| SCAN-015 | 權限錯誤 | 一個子資料夾 chmod 000（POSIX）／ACL deny（Windows） | 列入略過清單 `FS_PERMISSION_DENIED`，其餘照常；macOS TCC 的 EPERM 觸發 doctor `fs.roots` fix | I | #37 |
| SCAN-016 | OneDrive 雲端佔位檔 | Windows：設 `FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS` 的檔案（CI 以 `attrib`／API 模擬【待 M0 確認可模擬】） | 不開檔讀取；略過原因 `cloud_placeholder` 出現在掃描報告 | I | #54 |
| SCAN-017 | Photos Library 封裝 | 資料夾 `Photos Library.photoslibrary` | 略過 `photos_library_package`；UI 提示文案 | U | #54 |
| SCAN-018 | 來源中的 symlink | `follow_symlinks=false` | 略過並列出 | U | — |
| SCAN-019 | 分頁與游標續跑 | 3,500 檔；掃描到第 2 頁時 kill -9 worker | 重啟後從游標續掃，總數 3,500，不重複 upsert | X | #33 |
| SCAN-020 | 來源離線 | 掃描中把 root 改名 | Operation `waiting`、`SOURCE_OFFLINE`；改回後 30 s 內自動繼續 | X | #53、DoD 5.3 |
| SCAN-021 | ThumbHash 與感知 hash | 任一 JPEG | 寫入 `asset.thumbhash`（≤ 25 bytes）、`phash`、`dhash`；同圖縮放 50% 後 pHash Hamming ≤ 6 | U | #87 |
| SCAN-022 | 影片 v0.1 略過 | `.mp4`、`.mov` | 略過原因 `video_unsupported_v0_1`（或 `FFMPEG_MISSING` warning），不算錯誤 | U | #99 |
| SCAN-023 | Unicode 與長檔名 | NFC、NFD、255 bytes 檔名、emoji 檔名 | 全部被索引；`rel_path` 存 NFC | I | — |
| SCAN-024 | 輸出資料夾不被掃描 | 輸出 target 位於來源 root 之下（使用者仍堅持時） | 掃描自動排除該 target 子樹；preflight 另有 `OUTPUT_TARGET_INSIDE_SOURCE` | I | #47 |
| SCAN-025 | 掃描進度型態 | 10,000 檔，無上次總數 | enumerate 階段 `indeterminate` 並回報「已找到 N 張 · X 張/秒」；數完後轉 determinate；有上次總數時直接 rough | I | #30 |
| SCAN-026 | junction 不被跟隨（回歸） | Windows：來源 root 內有指向 root 外的 junction（`mklink /J`，不需要權限） | 不走進去、不中止掃描；列入略過，原因 `symlink` | U | Windows |
| SCAN-027 | 掃描快取批次提交（回歸） | 超過兩個批次的檔案；每個檔案時以第二條連線檢查快取；掃描中途丟例外；重新掃描 | commit 次數 ≤ 檔案數／批次＋1；任何時刻落後已掃描數不超過一個批次（kill -9 只需重算這些）；掃描結束或丟例外時全部落地；重掃讀 0 bytes（參考機實測：每檔一次 fsync 在 4 TB 硬碟上約 590 ms／檔，批次後約 150 ms；NVMe 上兩者都約 10 ms） | U | #33、Windows |
| SCAN-028 | 回歸：系統的垃圾桶不算圖庫 | 圖庫是整顆磁碟，內有 `$RECYCLE.BIN`、`System Volume Information`、`.Trashes`、`.Trash-1000`、`.Trash` | 裡面的檔案都不列出，不分大小寫；名稱相近的一般資料夾照常 | I | #59 |
| SCAN-029 | 回歸：重疊的資料夾共用快取時，路徑仍是自己的 | 先掃描子資料夾，再掃描包含它的資料夾 | 第二次讀 0 位元組，路徑以第二個資料夾為準 | I | #59 |

## 5. Q — 佇列與 Job 生命週期（02 §4.3；真 PostgreSQL）

> fixture：`embedded_pg`（template DB 複製）＋ `fake_worker(n)`（同進程模擬 Worker 協定 client）＋ `clk`。

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| Q-001 | SKIP LOCKED 不重複派工 | 1,000 個 pending item；8 個 fake worker 並行 `POST /leases {max_items:16}` 直到清空 | 每個 item 恰被 lease 一次；無 deadlock；總耗時 < 10 s | I | #3 |
| Q-002 | lease 過期回收 | lease 後不續租，`clk` 前進 121 s，sweeper 執行 | item 回 `pending`、`attempts+1`；`opagent_lease_expired_total` +1 | I | #3 |
| Q-003 | 心跳續租 | 每 30 s heartbeat 帶 lease ids，持續 5 分鐘 | lease 不過期 | I | #3 |
| Q-004 | 冪等回報 | 同一 `(job_item_id, attempt, idempotency_key)` 回報兩次 | `result` 只有 1 列；第二次回 200（已接受） | I | #3 |
| Q-005 | 過期後遲到的結果 | lease 過期並由 worker B 重新領取後，worker A 才回報 | 以 `(asset_id, task_config_hash, model_fingerprint)` unique 去重；不產生重複；counters 正確 | I | #3 |
| Q-006 | transient 重試與退避 | `fb:inject(OOM, times=2)` | 退避 10 s、60 s（`clk`），第 3 次成功；`attempts=3` | I | #3 |
| Q-007 | OOM 批次減半 | `fb:inject(OOM)` 於 batch=16 | 重試時 batch=8；再 OOM → 4；記錄於 provenance | I | #3 |
| Q-008 | permanent 不重試 | `fb:inject(BAD_INPUT)` | item `failed`、`error_code=DECODE_FAILED`、attempts=1 | I | #3 |
| Q-009 | 暫停（graceful） | 執行中 pause | 不再發新 lease；已 lease 批次完成後停止；Job `paused`、Operation `paused` | I | #47 |
| Q-010 | 暫停（immediate） | `pause_mode=immediate` | 當前 batch 中止、lease 歸還、item 回 pending（attempts 不增加） | I | #47 |
| Q-011 | 重啟後續跑 | 50% 時重啟 api 與 worker 程序 | 進度從 DB 繼續；最終 `done+cached+failed+review+skipped == total` | X | #3、DoD 5.1 |
| Q-012 | 取消 | 執行中 cancel | `cancelling`→`cancelled`；已寫入 result 保留；之後同設定新 Job 命中快取 | I | #47 |
| Q-013 | Worker 斷線 | 處理中切斷 WS 60 s 再恢復 | 已 lease 批次在 worker 端完成並存 outbox；重連後補傳；CP 去重接受 | X | #3 |
| Q-014 | 快取命中不派工 | 先跑完 Job A，再建立同 config 的 Job B | Job B 所有 item 為 `cached`；`POST /leases` 回 204；Operation `infer` 階段 `skipped` | I | #51 |
| Q-015 | **只調門檻不重算** | Job 完成後只改 thresholds 再「重套」 | 不建立任何 job_item 派工；只重跑 postprocess；preflight 回 `JOB_NOTHING_TO_DO`（warning）與「只重套門檻」fix | I | #46 |
| Q-016 | 換模型 variant → 重算 | 改 VLM variant（fingerprint 不同） | 只有需要該 VLM 的 item 重新派工；embedding 結果仍命中 | I | #51 |
| Q-017 | model affinity | worker 回報 `loaded_models=[siglip2]`；佇列有 embed 與 vlm item | 先派 embed item | I | — |
| Q-018 | interactive lane | 批次執行中送出「10 張預覽」 | 預覽 item 在下一個 lease 優先派出；不中斷當前 batch；預覽完成 < 20 s（FakeBackend 延遲 100 ms/張） | I | #46 |
| Q-019 | 背壓 | worker 本地佇列上限 4 batch | 前處理快於推論時，第 5 個 batch 不領取 | U | — |
| Q-020 | 同來源衝突 | 來源 X 已有 running Job，再建立一個 | preflight `JOB_CONFLICT_RUNNING`，fix「排在它後面」 | I | #32 |
| Q-021 | counters 不變量 | Hypothesis 產生隨機事件序列（lease、result、fail、expire、cancel） | 任一時刻 `done+cached+failed+review+skipped+pending+leased+running == total` | P | #30 |
| Q-022 | kill -9 worker 不產生重複結果 | 推論中 `kill -9` worker（chaos runner） | lease 到期後由新 worker 續做；`result` 無重複；最終計數正確 | X | #3、DoD 5.1 |
| Q-023 | 10 張預覽分層抽樣 | 1,000 張來源（多資料夾、多月份）、`seed=42` | 10 張涵蓋最多資料夾與月份；同 seed 結果相同 | U | #46 |
| Q-024 | 預覽只改門檻 / 樣板 | 預覽完成後改 thresholds 或 path_template | 結果 < 200 ms 更新，FakeBackend 呼叫數 0（不跑 GPU） | I/F | #46、DoD 5.3 |
| Q-025 | 預覽改類別描述（ADR-0030） | 改某類 description | 圖像 embedding 命中快取；只重算該類文字 embedding；候選含該類的照片重問 VLM（全類別時即全部送 VLM 的照片） | I | #46 |
| Q-026 | 電池暫停 | FakePower：拔電源 | 10 s 內重型 Operation 為 `paused`、`waiting_reason=PAUSED_ON_BATTERY`；搜尋仍可用；接回 → 自動繼續 | I | #9、DoD 5.2 |
| Q-027 | GPU 被占用 / 全螢幕 | `hw:game-running-5gb`、FakeFullscreen=true | `PAUSED_GPU_CONTENDED`；GPU 釋放後自動繼續；選「改用 CPU」可繼續 | I | #9、DoD 5.2 |
| Q-028 | 只在閒置時處理 | `only_when_idle=true`，FakeIdle 秒數 = 5 | `PAUSED_NOT_IDLE`；閒置達門檻後繼續；「現在就處理」覆寫 | I | #32 |
| Q-029 | outbox 使用 WAL（回歸） | 開啟 worker outbox；另一個連線在交易中寫入 | `journal_mode` 為 `wal`；目錄中不會出現 `outbox.db-journal`（IMG-002 曾在寫入當下看到它） | U | #3 |
| Q-030 | 簡體字的說明存成繁體（回歸，驗證第 55 輪：「开心」） | 結果說明「两个小孩很开心地玩积木」與英文說明 | 存成「兩個小孩很開心地玩積木」；英文不變 | I | #— |
| Q-030 | 停止的 worker 釋放資料庫檔案（回歸） | `close()` 後刪除 worker 資料夾；連續呼叫兩次 | 刪除成功、不報錯（Windows 不能刪開啟中的檔案，e2e 每個案例的 reset 都因此 WinError 32） | U | Windows |

---

## 6. INF — 推論層（03；FakeInferenceBackend 於 PR，真模型於 nightly）

### 6.1 INF-REG：Model registry

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| INF-REG-001 | 內建 YAML 與 lock 全部通過 schema | `opagent_registry/builtin/models/*.yaml`、`opagent_registry/builtin/runtimes/*.yaml`、`gpu_classes.yaml`、`opagent_registry/builtin/pins.lock` | 全部通過 JSON Schema；catalog 不含 `size`／`sha256`；每個 lock 條目指向存在的 variant 與檔案；合併後每個 `pinned` variant 的每個檔案都有 `size > 0` 與 64-hex `sha256`（ADR-0002） | C | #15 |
| INF-REG-002 | 缺 sha256 拒絕 | 使用者 YAML 檔案缺 sha256；內建 lock 條目 sha256 缺漏或格式錯；內建 variant 沒有 lock 條目 | 使用者檔：該模型標 `invalid`，不影響其他；內建 lock 條目不完整：載入錯誤（CI 失敗）；內建 variant 無 lock 條目：載入為 `unpinned`（ADR-0002） | U | #24 |
| INF-REG-003 | 使用者自訂 YAML | 在 `models/custom/` 放合法 YAML | Models 頁出現、跑過 compat；`source=user` | I | #24 |
| INF-REG-004 | 自訂 YAML 壞掉 | 語法錯誤／欄位錯誤 | 顯示錯誤與檔名行號，registry 其餘照常 | U | #24 |
| INF-REG-005 | 每任務預設 | `tasks_default_rank` 與 `task_default_model` 覆寫 | caption、classify、embed 各自解析到指定 variant | U | #25 |
| INF-REG-006 | 預設組合授權 | 檔位預設組合的所有 variant | `license.weights` 皆為 Apache-2.0 或同等寬鬆，`redistributable=true`；否則 CI 失敗 | C | #21 |
| INF-REG-013 | 發版前全部釘選 | release gate：所有內建 variant 與 runtime pack | 每個內建 variant 都是 `pinned`；每個 runtime pack 都有 sha256；否則 release gate 失敗（與 INF-REG-001 合起來等價於原本的「全部有 sha256」，ADR-0002） | G | #15 |
| INF-REG-014 | 空的 catalog 不會讓 recommend 當掉（回歸） | 沒有任何 model 與 runtime 的 registry | 回傳建議並列為未釘選，不丟 KeyError（曾讓 job.start 回 500） | U | #24 |
| INF-REG-015 | 新的 VLM 可選用、已釘選、不是預設（ADR-0083） | 內建 catalog 的 `qwen3.5-9b`、`qwen3.5-4b`、`gemma-4-12b-it`；`launch.reasoning` 為 `false`、`none`、0、清單 | 三個模型皆 `valid`、Apache-2.0、可散布、`pinned`（檔案大小與 sha256 來自 lock），`launch.reasoning` 為 `"off"`，沒有 `tiers` 與 `tasks_default_rank`，不在任何檔位的預設組合；classify 的預設仍是 `qwen3-vl-8b-instruct`；`launch.reasoning` 只接受字串 `on`／`off`／`auto`，其他值是 schema 錯誤 | C／U | #15、#24 |
| REG-ARC-001 | 目錄可以指到 release zip 的一個成員 | buffalo_l；缺 `archive_size`；指到別的主機、別的路徑、pickle | 只有辨識模型，來源是官方 release；zip 大小也要釘選；不合規的參照不能載入 | C | #20 |

### 6.2 INF-CONF：InferenceBackend／Adapter 一致性套件（`packages/inference-sdk/conformance`）

> 同一套測試對每個 adapter 執行：FakeBackend（PR）、llama.cpp CPU（PR，用 tiny GGUF 測試模型【待 M0 確認可用的小模型】）、ORT CPU（PR，用 tiny ONNX）、llama.cpp CUDA/Vulkan/Metal、openai-compatible（nightly）。

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| INF-CONF-001 | `describe()` 欄位完整 | — | adapter_key、model_fingerprint、task_types、preferred_input、max_batch、est_vram_mb、supports_structured_output 都有值 | C | #23 |
| INF-CONF-002 | load 可重入 | — | 連續 `load()` 兩次不重複佔用資源；`unload()` 後 `run_batch` 拋 `ModelUnavailable` | C | #23 |
| INF-CONF-003 | 一對一輸出 | — | N 張輸入 → N 個 ItemOutput，item_id 集合相同（順序不保證） | C | #23 |
| INF-CONF-004 | 空批次 | — | `run_batch([])` 回 `[]`，不載入模型 | C | — |
| INF-CONF-005 | 錯誤映射 | 注入 OOM／timeout／壞輸入／runtime crash | `InferenceError(code=OOM\|TIMEOUT\|BAD_INPUT\|RUNTIME, retryable=T/T/F/T)`；對應 06 錯誤碼 `MODEL_OOM`、`RUNTIME_TIMEOUT`、`DECODE_FAILED`、`RUNTIME_CRASHED` | C | #23 |
| INF-CONF-006 | deadline | `deadline_s=0.5`，模型延遲 2 s | TIMEOUT；子行程請求被取消 | C | — |
| INF-CONF-007 | embedding 形狀 | — | 維度符合 registry；L2 norm ∈ [0.999, 1.001] | C | #64 |
| INF-CONF-008 | 決定性 | temperature 0、固定 seed，同圖跑兩次 | FakeBackend 逐字相同；真模型 category 相同且 caption 相同率 ≥ 95%（nightly，**待 M0 確認**） | C/N | #43 |
| INF-CONF-009 | 結構化輸出 | 對 `img:golden-100` 用 fused schema | FakeBackend 100%；真模型 nightly ≥ 99% JSON 合法（S3） | C/N | #43、DoD 5.3 |
| INF-CONF-010 | 同 schema 跨 runtime | 同一任務分別經 llama.cpp 與 openai-compatible（指向同一 llama-server） | `ItemResult` 通過同一 pydantic schema；欄位集合相同 | C/N | #23 |
| INF-CONF-011 | 不接觸路徑 | 靜態檢查 `BatchRequest`／`ImageInput` 傳入 adapter 時 `path is None` | adapter 程式碼中無 `open(`／`Path(` 於影像輸入（ruff 自訂規則 + 執行期斷言） | C/S | — |
| INF-CONF-012 | `health()` | — | 回傳 `vram_used_mb`（無 GPU 時為 0） | C | — |
| INF-CONF-013 | 載入進度回報 | `load(opts, reporter)` | 至少回報一個子階段；無法取得時以時間模型進度且 ≤ 95% 直到 ready | C | #33 |
| INF-LOCAL-001 | 依磁碟上的模型建立真 adapter（回歸） | 無模型；VLM 檔案齊全且有 runtime | 無模型時兩者皆無；有時為 `LlamaCppServerAdapter`，參數含權重、mmproj、`--jinja`；fingerprint 含 variant | U | #15、不變量 7 |
| INF-LOCAL-002 | 缺 runtime 要回報，不假裝（回歸） | 有 VLM、無 llama-server；override／pack／內建三處 | 回報 `RUNTIME_NOT_INSTALLED`；順序為 override > GPU pack > 內建 | U | 不變量 8 |
| INF-LOCAL-003 | SigLIP2 tokenizer 固定長度（回歸） | 短句與超長句 | int64、長度 64，padding 與截斷 | U | M0-S4 |
| INF-LOCAL-004 | embedding 取 `pooler_output`（回歸） | 第一個輸出是 last_hidden_state 的 ONNX | 影像與文字都取到正規化的 embedding | U | M0-S4 |
| INF-LOCAL-005 | 下載完成的模型免重啟生效（回歸） | 模型出現、相同模型重建、換模型 | 換上新 adapter 並重新註冊；相同模型不動；舊 adapter 關閉 | U | DoD 5.2 |
| INF-LOCAL-006 | 模型只放在獨立顯卡上（回歸） | 獨顯＋內顯、內顯排在前面、兩張獨顯、只有內顯、沒有裝置；強制 CPU | 選最大的獨顯；只有內顯時用內顯；沒有裝置時不加參數；`OPAGENT_LLAMA_CPU` 時為 `--device none` | U | 吞吐量 |
| INF-LOCAL-007 | worker 重啟後語意搜尋仍可用（回歸） | 新啟動的 worker，模型尚未載入；閒置 | `embed_text` 自行載入；閒置時預熱，第一次查詢不必等 | U | #24 |
| INF-LOCAL-008 | 背景下載不換掉使用中的指派（回歸） | 分類或搜尋中完成另一版本的背景下載，或等待租約期間取得第一個搜尋模型 | 監督執行緒不替換 adapter，主迴圈在工作之間接收已驗證的新能力，保留現役模型與指紋，不漏掉首個索引工作 | U | #25 |
| INF-LOCAL-009 | 失敗不啟用（回歸） | 下載暫停、取消、失敗 | 不重建推論介面，不指派部分下載的模型 | U | #17 |
| INF-LOCAL-010 | 桌面真實啟動路徑核驗（回歸） | 以內建測試釘選和等長損壞快照啟動桌面 Worker，再重掃與替換檔案 | 僅建構完整核驗過的 adapter。同程序重掃沿用未變更檔案的核驗結果，檔案一變即重新核驗 | U | ADR-0068 |
| INF-LOCAL-011 | 分開核驗、安裝與指派狀態（回歸） | 已安裝但損壞的搜尋模型和已指派 CPU 的視覺語言模型 | 清單能區分狀態，分類的組合指紋映射至實際視覺語言模型，推薦排除損壞項並允許重裝 | I | ADR-0068 |
| INF-LOCAL-012 | SigLIP2 文字先轉小寫再斷詞（回歸，classifier-eval-2026-12） | `Cat BEACH` 與 `cat beach`；tokenizer 檔自帶空白 normalizer，輸入 `A,  B. c` | 兩者 token 相同，不落到 `<unk>`；檔案原有的 normalizer 保留；標點與連續空白不動（上游 `Siglip2Tokenizer` 只在前面加 Lowercase） | U | #45、#64 |
| INF-LOCAL-013 | 性質：大小寫不改變 token | Hypothesis：ASCII、Latin-1、Latin Extended-A、希臘（不含 Σ）、西里爾、CJK 的任意字串 | `encode(text) == encode(text.lower())`；沒有字因為大小寫落到 `<unk>` | P | #45、#64 |
| INF-LOCAL-014 | 類別文字與搜尋查詢走同一個轉小寫的地方 | `load_local` 建出的 embedder：`embed_texts`、Cascade 的類別文字、`embed_text` RPC | `Cat Beach` 與 `cat beach` 的向量相同；`CAT` 與 `cat` 的查詢向量相同，與 `beach` 不同 | U | #45、#64 |
| INF-LOCAL-015 | 需要關閉思考的模型以 `--reasoning off` 啟動（回歸，classifier-eval-2026-12 §5） | variant 宣告 `launch.reasoning: "off"`；預設模型；CPU 模式；catalog 的 `qwen3.5-9b` | 有宣告的才帶 `--reasoning off`（CPU 模式也帶）；預設模型的命令列不變 | U | #15 |

### 6.3 INF-JSON：fused 結構化輸出驗證與修復（03 §3.0、§2.3）

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| INF-JSON-001 | 合法輸出 | 符合 `opagent.fused.v1` | 解析為 CaptionOut + TagOut + ClassifyOut | U | #43 |
| INF-JSON-002 | markdown 圍欄與前後文字 | ```` ```json {...} ``` ```` 加上「以下是結果」 | 修復成功，`repaired=true` | U | #43 |
| INF-JSON-003 | 截斷 | 因 max_tokens 截斷的 JSON | `json-repair` 成功則用；失敗 → 以 temperature 0 重問「只輸出 JSON」一次 → 仍失敗拋 `OutputParseError`，保存 raw，item `failed` | U | #43 |
| INF-JSON-004 | enum 外的類別 | `category="美食"`（顯示名）或 `"Food"` | 依 alias／顯示名映射回 `food`；無法映射 → `other` 並 `flags=["enum_violation"]` | U | #41 |
| INF-JSON-005 | 多餘欄位 | `additionalProperties` | 移除並記 warning，不視為失敗 | U | — |
| INF-JSON-006 | 長度上限 | 25 個 tags、單 tag 60 字、caption 900 字 | tags 截為 20、單 tag ≤ 40、caption ≤ 400（於字元邊界） | U | #43 |
| INF-JSON-007 | schema key 順序 | 送出給 runtime 的 schema | `caption → tags → category`（03 §3.0 預設） | U | #43 |
| INF-JSON-008 | 性質：解析器不崩潰 | Hypothesis 以合法 JSON 為種子做 byte 級突變 | 只會得到合法結果或 `OutputParseError`；不拋其他例外 | P | #43 |
| INF-JSON-009 | caption 語言與長度設定 | CaptionConfig `lang=zh-Hant, length=short`／`en, long` | prompt 渲染含對應指示；FakeBackend 回傳後語言標記正確 | U | #43 |
| INF-JSON-010 | 同義詞合併 | tags `["狗","犬","dog"]` | canonical key 皆為 `animal.dog`，只保留一個 | U | #44 |
| INF-JSON-011 | 新詞上限 | 受控詞彙外的新 tag 12 個，上限 5 | 只保留分數最高 5 個，其餘丟棄並計數 | U | #44 |
| INF-JSON-012 | 圖中文字標記 | 模型回傳 `contains_image_text=true` | 寫入結果欄位，供搜尋與 05 §3.9 injection 偵測使用 | U | #43 |
| INF-JSON-013 | confidence 是必填且 prompt 有要求（回歸） | `fused_schema`、`render_fused_prompt` | 必填欄位含 confidence；關閉時不含；prompt 有說明 | U | M0-S3 |
| INF-JSON-014 | 沒有內容的回答是解析失敗（回歸，classifier-eval-2026-12 §5） | runtime 回 `content` 為 null、空字串或空白，`finish_reason=length`、有 `reasoning_content`；第二次回合法 JSON | 以 temperature 0 重問一次；仍為空 → `OutputParseError`（`BAD_INPUT`、不可重試），訊息說明 token 用在思考、要關閉 reasoning，不出現字串 `None`；第二次合法時照常採用並標 `retried` | U | #43 |
| INF-JSON-015 | 類別值被截斷時要重問，不當成 other（回歸） | `…"category":"pe` 被修復成 enum 外的值；重問後合法；兩次都截斷；完整 JSON 但類別在 enum 外 | 重問後採用合法答案；兩次都截斷 → `OutputParseError`；完整的 JSON 仍依 INF-JSON-004 對應為 `other` 並標 `enum_violation` | U | #43 |

### 6.4 INF-CAS：cascade 路由（03 §3.3）

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| INF-CAS-001 | 規則層命中不推論 | 截圖規則命中 | embed 與 VLM 呼叫數 0；`source=rule` | I | #45 |
| INF-CAS-002 | 高信心不送 VLM | `fb:scores(high)` 100 張 | VLM 呼叫數 0 | I | #45、DoD 5.3 |
| INF-CAS-003 | 低信心送 VLM（ADR-0030） | `fb:scores(low)` | VLM 收到全部類別 + other，不把 embedding 的候選寫進 prompt | I | #45 |
| INF-CAS-004 | VLM 仍低 → 待確認或其他 | `fb:vlm(p=0.4)` | `needs_review` 或 `other`（依 CORE-THR）；不失敗 | I | #49 |
| INF-CAS-005 | 每筆記錄決策層與 fingerprint | 任意 Job | 每個 result 有 `source` 與 `model_fingerprint`；Lightbox 資訊面板 API 可讀出 | I | #45、#89、DoD 5.3 |
| INF-CAS-006 | 無 VLM（快速模式） | 只安裝 SigLIP2 | cascade 停在 embedding；低信心 → needs_review；Job 不失敗 | I | #28 |
| INF-CAS-007 | 序列模式呼叫順序 | `hw:rtx4060-laptop` + 8B variant（degraded `VRAM_SEQUENTIAL`） | 呼叫序列：load(embed) → 全批 embed → unload → load(vlm) → 只處理需要的 item | I | #28 |
| INF-CAS-008 | prototype 權重 α | 範例數 0、2、5、8 | α = 1.0、golden 內插值、0.4、0.4；≥ 8 張時使用 k-medoids(k=2) 多原型 | U | #42 |
| INF-CAS-009 | 反例降權 | 有 negative_examples 且與反例更相近 | 該類分數降低（golden） | U | #42 |
| INF-CAS-010 | 全庫預估命中數 | 自訂類別 + 3 張範例，1,000 張已有 embedding | 只用向量運算（不呼叫 VLM）回傳預估命中數與分布，< 500 ms | I/F | #42、#46 |
| INF-CAS-011 | 不同 hints 的分組併發（回歸） | 8 張照片各有不同 hints | 同時進行的請求 > 1，且不超過 runtime 的 slot 數 | I | 吞吐量 |
| INF-CAS-012 | 上限內提供全部類別（ADR-0030） | 16 類 | 17 個選項，`truncated=false` | I | #45 |
| INF-CAS-013 | 超過上限取分數最高（ADR-0030） | 20 類 | 16 類 + other，依分類表順序，`truncated=true` | I | #45 |
| INF-CAS-014 | VLM 看得到類別說明（ADR-0030） | 類別有描述 | 請求帶每類的名稱與描述 | I | #45 |
| INF-CAS-015 | 信心來自 token 機率（ADR-0030） | 有 logprobs | 取 `category` 值首 token，對候選正規化；caption 內的同名文字不算 | U | #45 |
| INF-CAS-016 | 沒有 logprobs 時退回自評（ADR-0030） | runtime 不支援 | 回 None，由呼叫端改用自評 | U | #45 |
| INF-CAS-017 | 開頭相同的類別（回歸，驗證第 1 輪） | people 與 pets 都以 token `pe` 開頭，模型產生 `pe`+`ople` | P(people) 取整條路徑（≈0.96），不是第一個 token 平分（0.49） | U | #— |
| INF-CAS-018 | VLM 逾時要重試，不留猜測（回歸，參考機） | VLM 一律 TIMEOUT；之後恢復 | 不寫入 result（快取鍵下沒有東西可重用），job_item 記 RUNTIME_TIMEOUT 並依退避重試；恢復後再分析得到 VLM 的類別，沒有「其他」；升級時 migration 0004 移除舊安裝留下的這類猜測（job_item 記錯誤碼、待確認移除、照片重新索引為未分析） | I | #— |
| INF-CAS-019 | VLM 的回答讀不出來時照片失敗，不留猜測（回歸，classifier-eval-2026-12 §5） | VLM 一律 `BAD_INPUT`（adapter 對 `OutputParseError` 的回報）；之後恢復 | 不寫入 result，job_item 為 `failed`、`DECODE_FAILED`（INF-JSON-003「item failed」）；恢復後再分析得到 VLM 的類別，沒有「其他」 | I | #43、#45 |
| INF-CAS-020 | zero-shot 分數用 embedding 模型自己的溫度（ADR-0083） | embedder 的 `describe().zero_shot_temperature=0.02` 與沒有這個值的 embedder；某一類有範例圖；全庫預估 | `stages.temperature` 分別為 0.02 與 0.05，`stages.sim` 相同，`softmax(sim/T)` 等於 `stages.emb`；有範例圖時維持 0.05；預估的送審張數與實際路由一致 | I | #45、不變量 7 |
| INF-CAS-021 | SigLIP2 的溫度來自模型目錄（ADR-0083） | 內建 `siglip2-so400m-384`；`load_local` 建出的 embedder；目錄沒有這個值的模型 | 目錄值 0.02，embedder 回報 0.02；不在 fingerprint 與 `INFERENCE_FIELDS` 內；沒有值時為 None（沿用 0.05） | U | 不變量 7 |
| INF-CAS-022 | 只靠文字分數決定的結果不沿用（ADR-0083） | 只有 embedder 的 Worker；embedder 加 VLM 的 Worker | 沒有 VLM 的 cascade fingerprint 與修正前不同（舊結果不是快取命中）；有 VLM 的不變；embedder 的 fingerprint 不變（影像向量照用） | U | 不變量 7 |
| INF-CAS-023 | 沒有 VLM 時由小分類頭給建議（ADR-0087） | 內建 12 類、向量指向 food／pets／other | 前兩張待確認並帶建議，第三張其他；`stages` 有 `suggest_only`、`head` 與原本的 `sim`；全庫預估用同一規則 | I | #43 |
| INF-CAS-024 | 小分類頭只用在它學過的範圍 | 少一類、有範例圖、有 VLM、模型目錄沒有指定 | 都走原本的路徑，`stages` 不變 | I | #43 |
| INF-CAS-025 | 隨附的權重就是量過的那一份 | 讀取隨附檔；壞檔、pickle、過大的標頭 | id 含雜湊 06b4aae7a220；壞檔為 ValueError | U | #43 |
| INF-CAS-026 | 小分類頭只在由它決定時進快取鍵（不變量 7） | 沒有 VLM／有 VLM，各有無小分類頭 | 沒有 VLM 時鍵不同；有 VLM 時鍵不變 | U | #43 |

### 6.5 INF-CAL、INF-VRAM、INF-OOM、INF-RT：校準、資源、降級、runtime 選擇

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| INF-CAL-001 | 溫度擬合 | 合成 logits + 標籤（已知最佳 T=0.07） | 擬合 T ∈ [0.06, 0.08]；ECE 低於預設 T | U | #45 |
| INF-CAL-002 | Platt 序列化 | 擬合後存入 `taxonomy.calibration`，重新載入 | 套用結果相同 | U | #45 |
| INF-CAL-003 | 真模型校準 | nightly，`img:by-content-12`（每類 50 張） | ECE ≤ 0.10（**待 M0 確認**），記錄於 benchmark 報告 | N | #45 |
| INF-VRAM-001 | 預算公式 golden | total 16 GB、safety 0.92、external 1.5 GB、desktop 0.8 GB | budget = 12.42 GB（±0.01） | U | #14 |
| INF-VRAM-002 | 並載判定 | need(vlm)=8.5、small slot=1.5、budget=14.7 | 並載；compat `ok` | U | #14 |
| INF-VRAM-003 | LRU 卸載與引用計數 | 已載 A（使用中）、B（閒置），需要載入 C | 卸載 B 不卸載 A；large slot 優先於 small slot | U | — |
| INF-VRAM-004 | 閒置卸載 | `clk` 前進 10 分鐘 large slot 閒置 | 自動 unload，發 `model.unloaded` | U | — |
| INF-VRAM-005 | worker 真的會卸載閒置的 VLM（回歸，參考機） | 分析結束後 FakeClock 前進 599 秒、再 1 秒 | 599 秒時仍載入；600 秒卸載一次；下一個工作照常自行載入（之前 llama-server 分析完幾小時仍佔 17.6 GB RAM） | U | — |
| INF-VRAM-005 | 實測回寫 | 載入後 NVML 量到 9.1 GB（估算 8.5） | 寫入 `perf_observation`；下次 compat 用 9.1 且 `source=observed` | I | #15 |
| INF-VRAM-006 | Mac 統一記憶體 | `hw:m3-16`（recommendedMaxWorkingSetSize=10.7 GB fixture） | budget = 10.7 − 其他 app − 4 GB 保留 → golden；8B Q5 為 blocked、4B Q4 為 ok | U | #13 |
| INF-VRAM-007 | DXGI／Vulkan provider | `hw:amd-rx7800-win`（DXGI Budget fixture）、`hw:intel-arc-linux`（VK_EXT_memory_budget fixture） | 解析出 total/used/budget；無資料時 compat 用總量並標 `estimated` | U | #26 |
| INF-VRAM-008 | 外部佔用不改等級 | `hw:game-running-5gb` | compat 等級不變；`fits_now=false`、`fits_now_reason=GPU_BUSY_EXTERNAL` | U | #14 |
| INF-OOM-001 | llama-server 崩潰 | FakeRuntime 第一次請求 SIGKILL | 重啟一次並 `--parallel` 減半；第二次崩潰 → 改用下一個 variant；provenance 記錄 fallback | I | #28 |
| INF-OOM-002 | ORT OOM | `fb:inject(OOM)` 持續 | batch 16→8→4→2→1，仍 OOM → 降 `max_pixels` 一檔；最後失敗為 `MODEL_OOM` | U | #28 |
| INF-OOM-003 | CUDA pack 連續崩潰 → Vulkan | CUDA FakeRuntime 崩潰兩次 | doctor 產生「改用 Vulkan」建議；選擇後 Job 繼續並完成 | I | #28、DoD 5.2 |
| INF-OOM-004 | 假 llama-server 的跨重啟狀態在並行請求與 SIGKILL 下不損壞（回歸） | 多執行緒同時更新狀態檔並持續讀取；16 個執行緒同時搶 `--crash-first-n 1` 的崩潰 | 讀到的永遠是完整 JSON；恰好一個請求取得崩潰（INF-OOM-001 曾因此約 1/12 失敗） | U | #9 |
| INF-OOM-005 | RUNTIME 故障在每個 OS 都真的結束行程（回歸） | 假 llama-server 與 torch sidecar（`--fake-pipeline`）注入 `RUNTIME` 後送一個請求 | 請求得不到回應，行程在 10 s 內結束（Windows 沒有 `signal.SIGKILL`，曾只丟 AttributeError、行程繼續活著，崩潰復原路徑沒有被走到） | U | #28 |
| INF-RT-001 | 5070 Ti（Win，驅動 580，cc 12.0） | `hw:rtx5070ti-win11` | packs=`[llamacpp-cuda13]`；VLM=Qwen3-VL-8B Q5_K_M；ORT=DirectML；只推薦一個組合，附下載 GB 與分鐘數 | U | #13、#22 |
| INF-RT-002 | RTX 4060 8 GB 筆電 | `hw:rtx4060-laptop` | Qwen3-VL-4B Q4_K_M；8B Q4 為「序列模式」選項 | U | #13 |
| INF-RT-003 | Mac M2／M3 16 GB | `hw:m2-air-16`、`hw:m3-16` | 不需要 pack（Metal 內建）；4B Q4；CoreML | U | #13 |
| INF-RT-004 | Mac 8 GB | `hw:m1-8` | 2B 或 Gemma 4 E2B；建議「快速模式」 | U | #13 |
| INF-RT-005 | 無 GPU | `hw:no-gpu-linux` | 預設不跑 VLM（快速模式）；`GPU_NOT_FOUND` warning；`PERF_CPU_ONLY_SLOW` 若選 VLM | U | #28 |
| INF-RT-006 | AMD／Intel | `hw:amd-rx7800-win`、`hw:intel-arc-linux` | `llamacpp-vulkan` | U | #22 |
| INF-RT-007 | 舊驅動 | `hw:nvidia-drv535` | cuda13 不可用；若符合 cuda12 → 建議 cuda12；否則 `GPU_DRIVER_TOO_OLD` 並附 Vulkan 退路 | U | #28 |
| INF-RT-008 | Blackwell + cuda12.4 pack | `hw:blackwell-cuda12pack` | `GPU_ARCH_UNSUPPORTED`，primary fix = 下載 cuda13 pack | U | #22 |
| INF-RT-009 | Linux NVIDIA | `hw:linux-rtx3090` | cuda13（或 12）pack + 建議 `ort-cuda` | U | #22 |
| INF-RT-010 | 不支援平台 | `hw:intel-mac`、`hw:linux-arm64` | 明確「不支援」訊息與文件連結；不崩潰 | U | #1 |
| INF-RT-011 | 性質：永遠有退路 | Hypothesis 組合 hw 探針欄位 | 恰一個推薦組合；必有一條 CPU 可執行路徑（llama.cpp CPU 或 SigLIP 快速模式） | P | #28 |
| INF-RT-012 | 不推薦未釘選 variant | 最佳 variant 為 `unpinned`，次佳為 `pinned` | 跳過 unpinned，推薦次佳 pinned variant；說明列出「尚未釘選」（ADR-0002） | U | #28 |

---

## 7. MDL、DL、DOC、DIAG — 模型管理、下載、環境醫生、診斷（06 §1–§3）

### 7.1 MDL：Model Manager

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| MDL-001 | compat 判定順序 | 平台不符的 variant | 立即 `blocked RUNTIME_UNSUPPORTED_PLATFORM`；不再評估後續硬性條件，但仍收集 prep | U | #14 |
| MDL-002 | compat golden 矩陣 | 6 個 hw profile × 8 個 variant（48 組參數） | 每組 `level`、`reasons[]`、`prep[]` 與 `fixtures/golden/compat_matrix.json` 相同 | U | #14 |
| MDL-003 | prep 不影響等級 | 未下載、未裝 pack、未同意授權 | `level` 不變，prep 依序列出 | U | #14 |
| MDL-004 | compat 快取失效 | 改變 hardware digest／安裝 pack／registry 版本 | `inputs_hash` 改變 → 重算；其他情況命中快取 | U | #14 |
| MDL-005 | 四處一致 | 選擇器、模型卡、精靈、preflight 四個 UI 位置 | 皆讀同一個 compat 物件；E2E 斷言四處的徽章文字與 reason code 相同 | E | #14 |
| MDL-006 | 模型卡資訊 | 未下載的 variant | 顯示大小、VRAM／RAM、授權、能力；速度欄標「估算」，有 perf_observation 時標「實測」 | C/E | #15 |
| MDL-007 | 刪除 | 模型使用中 → 刪除 | `MODEL_IN_USE` blocker；Job 完成後刪除成功、空間釋放、`model.removed` | I | #19 |
| MDL-008 | 搬移目錄 | 10 GB（稀疏檔 fixture）搬到另一目錄 | `model.move` Operation：prepare→copy→verify→switch，有進度與 ETA；完成後 `model.load` 成功 | I | #19、DoD 5.2 |
| MDL-009 | 搬移取消回滾 | copy 50% 時取消 | 原目錄完整可用；目標暫存清除 | I | #19 |
| MDL-010 | 搬移中當機 | copy 中 kill -9 | 重啟後從檔案清單續跑，或回滾；不出現兩邊都不可用 | X | #19 |
| MDL-011 | 授權同意 | 預設組合（Apache-2.0）／非商用權重 | 前者不需勾選；後者 `LICENSE_CONSENT_REQUIRED`，同意後寫 `license_acceptance(license_hash)`；授權文字改變（hash 不同）需重新同意 | I | #21 |
| MDL-012 | `list_models()` 相容欄位 | 呼叫 | 含 compat 物件與舊欄位 `fits_now` | C | #14 |
| MDL-013 | 回歸：徽章載入中 | 首次設定的方案卡，模型資料尚未回來 | 不顯示「? 未檢查」徽章，改顯示載入中；資料回來後才顯示與其他三處相同的徽章（MDL-005 偶發失敗） | U | #14 |
| MDL-016 | 推薦組合只算還要下載的量（回歸） | 組合中的模型已安裝 | `download_bytes` 扣除已安裝者；全裝好時為 0，畫面不再要求下載 | I | #15 |
| MDL-017 | 回歸：分析正在用的模型不能移除；連按兩下只移除一次 | 分析進行中；完成後連按兩次 | 409 `MODEL_IN_USE`；同一個工作 | I | #21 |
| MDL-017 | 方案卡顯示實際的執行方式（回歸） | 推薦 CUDA pack、尚未安裝 | `packs` 仍是建議；`runtime` 為內建的 Vulkan | I | #15 |
| MDL-018 | 模型清單看得懂（回歸，驗證第 1 輪） | 一個已安裝的 vlm、一個未安裝的 embedding | 類型顯示「看懂照片（說明、分類、標籤）」「以文搜圖」而非 key；已安裝的標「已安裝」 | C | #— |
| MDL-019 | 每種模型類型都有看得懂的名稱（回歸，驗證第 41 輪） | 模型目錄的所有 kind | 兩種語言都有對應名稱；不顯示 text_embedder | U | #— |
| MDL-014 | 搬移時硬連結的 snapshot 只複製一次（回歸） | snapshot 是 blob 的硬連結（沒有 symlink 權限時下載器的退路，DL-018） | 預估的總量與目標磁碟的實際用量都只算一份；搬移後 snapshot 與 blob 仍是同一個檔案（曾複製兩份，模型佔用的空間加倍） | U | #19、Windows |
| MDL-015 | 沒有 symlink 權限也能搬移含 symlink 的模型資料夾（回歸） | `os.symlink` 回傳權限錯誤 | 依序退回硬連結、複製，與下載器相同；搬移成功（曾直接失敗） | U | #19、Windows |

### 7.2 DL：Download Manager（`hf:<scenario>` 錄製伺服器）

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| DL-001 | resolve 精確總量 | `hf:ok` | 開始前即知總 bytes；小檔（config、tokenizer）先下 | I | #17 |
| DL-002 | 完整下載 | `hf:ok` | sha256 驗證通過 → installation 寫入 → `model.installed` 事件 → compat 失效 | I | #17 |
| DL-003 | 暫停與續傳 | 下載到 40% 暫停，再續傳 | 續傳請求帶 `Range: bytes=<written>-` 與 `If-Range`；伺服器日誌顯示已下 bytes 未重送 | I | #16、DoD 5.2 |
| DL-004 | 斷網續傳 | `hf:drop-at-50%`（伺服器在 50% 切斷連線） | 退避 2 s 後重試並從斷點續傳；總傳輸量 ≤ 檔案大小 × 1.02 | X | #16、DoD 5.2 |
| DL-005 | 真取消 ≤ 2 s | 下載中取消 | 伺服器觀察到 socket 關閉時間 ≤ 2 s；預設刪除 `.part`；選「保留」時保留 | I | #16、DoD 5.2 |
| DL-006 | sha 不符 | `hf:bad-sha` | 刪檔自動重下 1 次 → 仍不符 → `DL_CHECKSUM_MISMATCH`；**不**寫 installation | I | #17、DoD 5.2 |
| DL-007 | 遠端檔案變更 | `hf:etag-changed`（If-Range 回 200） | 捨棄該檔重下，warning `DL_REMOTE_CHANGED` | I | #17 |
| DL-008 | 429 | `hf:429-retry-after-5` | 等 5 s（`clk`）；分段數減少；`DL_RATE_LIMITED` | I | #17 |
| DL-009 | 401／403／404 | `hf:401`、`hf:403-gated`、`hf:404` | `HF_AUTH_REQUIRED`、`HF_GATED_ACCESS_PENDING`、`DL_NOT_FOUND`（permanent） | I | #17 |
| DL-010 | 磁碟預檢 | FakeDisk free = 需求 − 1 MB | 下載前 blocker `DISK_INSUFFICIENT_MODELS`；伺服器未收到任何 GET | I | #17、DoD 5.2 |
| DL-011 | 執行中磁碟被吃掉 | 下載中 FakeDisk free 降到剩餘需求以下 | `paused`（auto）`waiting_reason=DISK_INSUFFICIENT_MODELS`；恢復空間後（勾自動繼續）繼續 | X | #17 |
| DL-012 | 佇列預檢 | 兩個排隊下載共需 31 GB，free 24 GB | 第二個在排入時即顯示 blocker 文案「排隊的 2 個下載共需 31 GB」 | U | #17 |
| DL-013 | 分段並行 | 1 GB 檔，預設 4 段；全域 8 連線上限 | 伺服器同時最多 8 條連線；`.part.json` 每段 written 正確 | I | — |
| DL-014 | 重啟自動續傳 | 下載中 kill -9 worker 後重啟 | Operation `interrupted` → `auto_resume` 續傳；Activity Center 顯示「已自動繼續」 | X | #33 |
| DL-015 | 鏡像切換 | `hf:5xx-x3` 主來源，鏡像正常 | 第 3 次 5xx 後切換到鏡像，續傳同一 `.part`；warning 顯示切換 | I | #17（v0.2 鏡像 UI） |
| DL-016 | 只有鏡像 metadata | 官方不可達、鏡像提供 sha | `DL_UNVERIFIED_SOURCE`，需使用者確認才繼續 | I | #17 |
| DL-017 | finalize 原子性 | finalize 中 kill -9 | 重啟後狀態只可能是「未安裝（有 .part）」或「已安裝」 | X | #17 |
| DL-018 | Windows 無 symlink 權限 | 模擬 `CreateSymbolicLink` 失敗 | 改用 hardlink 或 copy；安裝成功 | I | — |
| DL-019 | 下載不打斷 Job | Job 執行中下載 1 GB 模型（本機錄製伺服器限速 100 MB/s） | Job 吞吐下降 < 10%；Job 不中斷（nightly 量測） | F | #18 |
| DL-020 | onboarding 下載順序 | 推薦組合含 SigLIP2 + VLM | SigLIP2 排第一；完成後立即開始建索引，以文搜圖在 VLM 完成前可用 | I/E | DoD 5.2 |
| DL-021 | 限速 | 設定 20 MB/s | 10 秒平均 ∈ [18, 22] MB/s | I | — |
| DL-022 | 優先下載 | 佇列第 2 位按「優先下載」 | 目前下載暫停（保留斷點），被提升者開始 | I | — |
| DL-023 | 退避中取消（ADR-0004） | 來源連線被拒，下載在退避重試中（`waiting: NET_UNREACHABLE`）→ 取消 | Operation 顯示 `waiting` + NET_UNREACHABLE 問題卡（retry／鏡像／代理）；取消後 ≤ 2 s 到 `cancelled`；不再對來源發出請求；`.part` 已刪除 | I | #24、#32 |
| DL-024 | 沒有 `os.pwrite` 的平台也能下載（回歸） | 移除 `os.pwrite`（Windows 本來就沒有），下載含換行位元組的 3 MB 檔 | 完成且 sha256 相符（fd 為 binary mode） | I | — |
| DL-025 | 桌面 Worker 回報模型可用容量（回歸） | 空間小於保留量、固定保留量及按百分比保留的三台模擬硬體 | Worker 註冊回報與下載器同一個容量公式，扣除保留量後最低為零。推薦只計放得下的版本 | I | #17 |
| DL-026 | 可用容量有變動時重查（回歸） | 初次預檢通過後，桌面端空間下降。使用原預檢指紋重查、嘗試安裝 | Worker 每十秒回報可用量，先前的預檢失效。推薦及排程同步反映受阻原因，不送出下載 | I | #17 |
| DL-027 | 重新驗證已存在的檔案（回歸） | 等長損壞、檔案截斷、快照副本損壞或所有檔案完好 | 完好檔案不下載。只有副本損壞時從本機修復。快取內容不符釘選的長度或 SHA-256 時，只下載需要替換的檔案並核驗 | I | #17 |
| DL-028 | 修復失敗不可登記為成功（回歸） | 既有損壞檔案，來源也提供錯誤內容或磁碟空間不足 | 兩次核驗失敗均不寫入安裝結果，不毀損舊檔案。修復前須有暫存空間，不足時不發出網路請求 | I | #17 |
| DL-029 | 停止桌面下載時釋放檔案（回歸） | 限速來源仍在寫入，舊 Worker 已被替換，隨即呼叫 close | 立刻停止等待中的傳輸，保留續傳資料。監督執行緒與下載子程序離開後才返回，不回報完成並可在 Windows 立即替暫存檔改名 | I | #16 |
| DL-031 | GitHub release zip 裡的一個檔（ADR-0085） | zip 內有多個檔，含同名的子資料夾與 `../` 路徑 | 只留下指定的成員；進度以 zip 的大小計；完成後沒有 zip；不把 Hugging Face token 送給 GitHub；已安裝時不再下載 | I | #20 |
| DL-032 | 不是釘選的成員就拒絕 | 內容不同、沒有這個成員、同名兩個、較大（壓縮炸彈）、較小、不是 zip、被截斷；payload 指到別的主機 | `DL_CHECKSUM_MISMATCH`，不登記安裝、不寫出超過釘選大小的資料；非 release asset 一律拒絕 | S | #20 |
| DL-033 | zip 的續傳與空間 | 暫停後再繼續；空間只夠 zip | 從停下的位置續傳；zip 加上模型的空間不足時，在任何請求之前停止 | I | #20 |
| DL-034 | 測試用的下載來源只能在行程內設定 | `WorkerAgent.archive_base`；payload、環境變數帶別的位址 | 預設 `https://github.com`；payload 與環境變數無效；換了來源仍檢查大小與 SHA-256 | S | #20 |
| DL-035 | 暫停後馬上繼續不會卡住（回歸） | Worker 還沒回報停止就按「繼續」 | 工作重新排入，從已下載的地方接著；不會停在進行中 | S | #20 |
| DL-036 | 排隊中的下載可以暫停（回歸） | 還沒開始的下載按「暫停」，Worker 來領工作，再按「繼續」 | 狀態為已暫停、不會被領走；繼續後才開始 | S | #20 |
| DL-037 | 取消與暫停在慢速、沒有回應的伺服器也有效（回歸：進度一直 0 B，取消後仍傳到完） | 換人臉模型與一般模型；2 MB/s、70 KB/s、停住不送 | 進度會動；2 秒內停止、暫存檔刪除、沒有安裝；暫停後從原位置繼續 | S | #20 |
| DL-038 | 還沒開始就取消的下載不會開始 | 排隊中取消，再由 Worker 詢問 | 沒有工作 | S | #20 |
| DL-039 | 回歸：回報進度的同時按暫停或取消，不會被改回進行中 | 進度回報卡在尚未提交的暫停／取消之後 | 狀態維持已暫停／取消中，這次回報就告訴 Worker 停下 | I | #25 |
| DL-040 | 回歸：Worker 回報已暫停的同一刻按繼續 | 「繼續」尚未提交時送達「已暫停」的回報 | 工作重新排隊並有人接手，不會停在進行中卻沒有人下載 | I | #25 |
| DL-041 | 下載讓給分析（回歸：nightly DL-019 在 4 核機器上慢 17%） | 下載進行中 | 下載程序的 CPU 優先順序低於 Worker | I | #25 |
| DL-042 | 下載進度每秒回報兩次（回歸：每次回報是一個請求和一筆交易，拖慢分析） | 10 秒內每 250 ms 一個進度事件，最後完成 | 回報 20 次；完成立即回報 | U | #25 |
| DL-043 | 回歸：下載行程沒有回應時，關閉仍會完成 | 暫停住的下載行程 | 8 秒後強制結束；已下載的部分留著可續傳 | I | #21 |
| DL-044 | 回歸：Worker 結束的同一刻按取消，不會永遠「正在取消」 | 取消後，Worker 回報完成、已暫停、失敗、等待 | 狀態是已取消；已裝好的模型留著，可以移除 | I | #21 |
| DL-045 | 回歸：先暫停再取消，已下載的部分真的刪除 | 已停住、正在停；旁邊有另一個下載 | 該下載的檔案不在了，另一個不受影響 | I | #21 |
| DL-046 | 回歸：還沒輪到的下載不說「進行中」 | 排隊中或下載到一半，暫停再繼續 | 狀態是排隊中，Worker 接手後才是進行中 | I | #21 |

### 7.3 DOC：Environment Doctor（`hw:<profile>` 探針注入，09 §3.4）

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| DOC-001 | check registry 完整性 | 列舉 37 個 check | 每個都有 i18n（zh-TW/en）、≥ 1 個 fix、ok 與 fail 兩個 fixture 測試（meta 測試掃描 registry） | C | #26 |
| DOC-002 | 5070 Ti | `hw:rtx5070ti-win11` | gpu.* ok；`recommended_packs=[llamacpp-cuda13]`；檔位 `nvidia_16g` | U | #26 |
| DOC-003 | Mac M3 16 GB | `hw:m3-16` | gpu.metal ok；統一記憶體預算；無 pack | U | #26 |
| DOC-004 | 無 GPU | `hw:no-gpu-linux` | `GPU_NOT_FOUND` warning（不阻擋）；CPU 組合 | U | #26 |
| DOC-005 | 驅動過舊 | `hw:nvidia-drv535` | `gpu.driver` blocker 只影響 `*.cuda` feature；`caption.vlm.llamacpp` 仍可（Vulkan／CPU） | U | #28 |
| DOC-006 | AMD／Intel | `hw:amd-rx7800-win`、`hw:intel-arc-linux` | 走 Vulkan；不崩潰 | U | #26 |
| DOC-007 | 不需要 torch | 在未安裝 torch 的環境執行 doctor；測試同時斷言 `"torch" not in sys.modules` | 全部 check 完成 | U | #26、DoD 5.2 |
| DOC-008 | check 自身崩潰 | 某 check 拋例外 | 該 check `CHECK_CRASHED`（warning）；其他照常 | U | #26 |
| DOC-009 | check 逾時 | 某 check sleep 5 s | 2 s 後 `unknown` + retry fix | U | — |
| DOC-010 | port 被佔 | (a) 被另一個 OPA 佔（`/healthz` 簽章相符）；(b) 被其他程式佔 | (a)「切換到正在執行的實例」；(b) `auto_fix(switch_port)` | I | #8 |
| DOC-011 | disk.models 門檻 | free < 下一個下載需求；free < 20 GB | blocker；warning | U | #17 |
| DOC-012 | macOS TCC | `fs.roots` 讀取回 EPERM | `auto_fix(open_tcc_settings)` | U | #37 |
| DOC-013 | Windows 長路徑 | `LongPathsEnabled=0` | info + `copy_command(reg add …)` | U | #38 |
| DOC-014 | 時鐘偏差 | 偏差 90 s／6 分鐘 | warning／blocker；`copy_command` 依 OS | U | — |
| DOC-015 | 電池 | `sys.power` on battery | info 文案 | U | #9 |
| DOC-016 | auto_fix 白名單 | 前端送任意 `fix_id` 以外的 payload；或白名單外動作 | 拒絕 400；需要提權的動作只會以 `copy_command` 出現 | S | #27 |
| DOC-017 | fix 稽核 | 執行任一 auto_fix | `audit_log` 有 actor、fix 類型、結果 | I | — |
| DOC-018 | feature 對應 | `runtime.llamacpp` fail | 只有 `caption.vlm.llamacpp` 不可用；`embed.onnx` 照常 | U | #26 |
| DOC-019 | 結果快取與事件 | doctor 結果 `expires_at`；狀態改變 | 發 `doctor.changed`，preflight `revalidate_on` 觸發重算 | I | #27 |
| DOC-020 | 五類真機 | nightly／release：NVIDIA、AMD（Vulkan）、Intel、Apple Silicon、純 CPU | 報告產生且不崩潰；附在 release notes | N/M | #26、DoD 5.2 |
| DOC-021 | Windows 回報實體記憶體（回歸） | Windows 上收集探針 | `ram_gb` 大於 0 | U | Windows |
| DOC-022 | 解析 Windows 版 nvidia-smi XML（回歸） | `<gpu id=…>`、WDDM 下 `used_memory` 為 N/A | 認得 GPU；外部佔用改用 `fb_memory_usage/used` | U | M0-T2 |
| DOC-023 | 問題只說一次（回歸，驗證第 1 輪） | 內文與標題相同；代價說明以按鈕名稱開頭 | 內文不重印；代價說明前不再加「名稱 —」 | C | #— |
| DOC-024 | 佔用 GPU 的程式精簡列出（回歸，驗證第 1 輪） | 12 個程式含 Windows 殼層、重複 | 去掉殼層與重複，最多列 5 個，超過時寫「等 N 個程式」（N 為總數）；只有殼層時回空字串 | U | #— |

### 7.4 DIAG：診斷包

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| DIAG-001 | 診斷包不含敏感資料 | 產生 zip（log 中植入 `/Users/alice/…`、`C:\Users\bob\…`、`/home/carol/…`、主機名、`opagent_pat_…`、IP、Bearer token） | zip 內 regex 掃描 0 命中；使用者名改 `~`、主機名改 hash；含 doctor 報告；不含任何影像 bytes（magic number 掃描） | S | #34、DoD 5.2 |
| DIAG-002 | 性質：redactor | Hypothesis 產生含路徑／token／IPv4／IPv6 的任意 log 行 | 輸出不含原值；非敏感文字保留 | P/S | #34 |
| DIAG-003 | Markdown 報告 | 「複製診斷報告」 | 含版本、部署形態、硬體摘要、所有非 ok check、最近 20 個失敗 Operation 的錯誤碼 | U | #34 |

## 8. PF — Preflight 與修復 CTA（06 §4；每個錯誤碼至少一個測試）

### 8.1 共用斷言（每一列都套用）

`PF-ASSERT`：(1) `POST /api/v1/preflight {action, params}` 回 `ready` 與 `blockers[]`／`warnings[]`，該 code 出現在正確的陣列（B → blockers、W → warnings）；(2) `fixes[]` 的 **type 序列**與本表「fixes 順序」完全相同，第一個 `primary=true`；(3) 每個 `choose_alternative` 都有 `consequence`；(4) 該 action 的實際 endpoint（例如 `POST /jobs`）在同一狀態下回 **409 `application/problem+json`**，`code` 與 `blockers` 相同；(5) `packages/i18n/errors.{zh-TW,en}.json` 有該 code 的標題、說明、主要 CTA；(6) Storybook 有該 code 的 ProblemCard story（VIS-003）。T（transient）者另斷言 `retryable=true`。

> 測試實作：`apps/api/tests/preflight/test_catalog.py` 以本表為參數（表格同時存成 `fixtures/golden/preflight_catalog.yaml`，CI 檢查兩者一致）。注入方式：`hw:` 探針、FakeDisk、FakeWorkerLink、FakeInstallations、FakeClock。

### 8.2 錯誤碼目錄（06 §4.7 #1–#62，加上 08 §10 與本文補充）

| ID | code | action | 注入狀態 | 嚴重度 | fixes 順序（type：目標） | 版 |
|----|------|--------|----------|--------|--------------------------|----|
| PF-001 | `WORKER_OFFLINE` | job.start | 本機引擎心跳 90 s 未更新 | B/T | `auto_fix:restart_runtime`（桌面）／`copy_command:worker run`（Docker）→ `retry`；下游 gates 為 `waiting` | v0.1 |
| PF-002 | `WORKER_VERSION_MISMATCH` | job.start | worker `protocol_version` 主版本不同 | B | `auto_fix:update`（桌面）／`open_docs:upgrade` | v0.1 |
| PF-003 | `GPU_NOT_FOUND` | job.start | `hw:no-gpu-linux` | W | `choose_alternative:cpu_combo` → `open_docs:gpu-setup`；`ready=true` | v0.1 |
| PF-004 | `GPU_DRIVER_TOO_OLD` | job.start（cuda variant） | `hw:nvidia-drv535` | B | `open_docs:driver-download` → `choose_alternative:vulkan` → `choose_alternative:cpu` | v0.1 |
| PF-005 | `GPU_ARCH_UNSUPPORTED` | job.start | `hw:blackwell-cuda12pack` | B | `download:llamacpp-cuda13` → `choose_alternative:llamacpp-vulkan` | v0.1 |
| PF-006 | `GPU_BUSY_EXTERNAL` | model.load | `hw:game-running-5gb`，free 2 GB | W/T | `retry` → `choose_alternative:smaller_variant`；`details.processes` 含 `game.exe` | v0.1 |
| PF-007 | `GPU_DOCKER_NO_PASSTHROUGH` | job.start | 容器內、無 `/dev/nvidia*`、compose 宣告 GPU | B | `copy_command:compose -f compose.cuda.yml` → `open_docs:nvidia-container-toolkit` | v0.1（Docker） |
| PF-008 | `VRAM_INSUFFICIENT` | job.start | 35B-A3B Q4 on 16 GB、無 offload | B | `choose_alternative:q4_k_m(8B)`（附 alt GB 與 consequence） | v0.1 |
| PF-009 | `VRAM_SEQUENTIAL` | job.start | 8B Q4 on `hw:rtx4060-laptop` | W | `open_docs:sequential-mode`；`ready=true`；estimate 含 +pct% | v0.1 |
| PF-010 | `RAM_INSUFFICIENT` | job.start | MoE offload 需 32 GB，RAM 16 GB | B | `choose_alternative:smaller_model` | v0.1 |
| PF-011 | `PERF_CPU_ONLY_SLOW` | job.start（VLM） | `hw:no-gpu-linux`、10,000 張 | W | `open_settings:external-endpoint` → `choose_alternative:continue_anyway`；訊息含 `{eta}` | v0.1 |
| PF-012 | `RUNTIME_PACK_MISSING` | job.start | 需要 `llamacpp-cuda13`，未安裝 | B | `download:llamacpp-cuda13`（附 size 與 est） | v0.1 |
| PF-013 | `RUNTIME_PACK_BROKEN` | job.start | pack self-test 失敗 | B | `auto_fix:install_pack(reinstall)` → `choose_alternative:cpu_build` | v0.1 |
| PF-014 | `RUNTIME_UNSUPPORTED_PLATFORM` | job.start | vLLM variant 於 Windows | B | `choose_alternative:llamacpp` | v0.1（vLLM pack v0.4） |
| PF-015 | `RUNTIME_CRASHED` | job.start（重試時） | runtime 近 5 分鐘崩潰 3 次 | B/T | `retry` → `open_docs:logs` | v0.1 |
| PF-016 | `RUNTIME_TIMEOUT` | job.retry_failed | 上一輪有 timeout 失敗項 | W/T | `retry:failed_items` | v0.1 |
| PF-017 | `ORT_EP_UNAVAILABLE` | job.start（embed） | DirectML EP 建立 session 失敗 | W | `download:ort-cuda`（Linux）／`open_docs` → `choose_alternative:cpu_ep` | v0.1 |
| PF-018 | `WSL_GPU_UNAVAILABLE` | job.start（vLLM） | Windows + WSL2 無 libcuda | B | `copy_command:wsl --install` → `choose_alternative:llamacpp` | v0.4 |
| PF-019 | `OLLAMA_NOT_RUNNING` | job.start（ollama variant） | `localhost:11434` 拒絕連線 | B/T | `copy_command:ollama serve` → `retry` | v0.1 |
| PF-020 | `EXTERNAL_ENDPOINT_UNREACHABLE` | job.start（openai-compatible） | endpoint 逾時 | B/T | `open_settings:endpoint` → `retry` | v0.1 |
| PF-021 | `DECODE_HEIC_MISSING` | scan | `pillow_heif` import 失敗 | W | `auto_fix:reinstall_core_dep` | v0.1 |
| PF-022 | `DECODE_RAW_MISSING` | scan | rawpy 不可用、來源有 120 張 RAW | W | `download:libraw`；訊息 `{n}=120` | v0.1 |
| PF-023 | `DECODE_FAILED` | job.start | 上次掃描有 7 張損毀 | W | `open_docs:skipped-list`（UI：查看清單） | v0.1 |
| PF-024 | `FFMPEG_MISSING` | scan | 來源有影片、無 ffmpeg | W | `download:ffmpeg` → `choose_alternative:keep_skipping` | v0.1 |
| PF-025 | `DISK_INSUFFICIENT_MODELS` | model.download | FakeDisk 不足 | B | `choose_alternative:smaller_variant` → `open_settings:manage-models` → `auto_fix:cleanup_downloads` → `open_settings:models-storage`（06 §2.5 順序） | v0.1 |
| PF-026 | `DISK_INSUFFICIENT_THUMBS` | scan | 縮圖需求 > free | B | `open_settings:thumbs-storage` → `choose_alternative:t256_only` | v0.1 |
| PF-027 | `DISK_LOW_THUMBS` | scan | 處理後低於 10% | W | `open_settings:storage` | v0.1 |
| PF-028 | `FS_PERMISSION_DENIED` | scan | macOS TCC EPERM／Linux EACCES | B | macOS：`auto_fix:open_tcc_settings`；其他：`open_settings:allowed-roots` | v0.1 |
| PF-029 | `FS_ROOT_NOT_ALLOWED` | scan | source 指向未註冊 alias | B | `open_settings:add-folder`（只經殼 IPC 新增） | v0.1 |
| PF-030 | `FS_ROOT_UNAVAILABLE` | scan／output.apply | root 不存在（外接硬碟拔除） | B/T | `retry` → `open_docs:mount` | v0.1 |
| PF-031 | `FS_NOT_WRITABLE` | output.apply | 輸出目錄唯讀 | B | `open_settings:choose-output` | v0.1 |
| PF-032 | `NET_UNREACHABLE` | model.download | 錄製伺服器關閉 | B/T | `retry` → `open_settings:mirrors` → `open_settings:proxy` | v0.1 |
| PF-033 | `NET_TLS_INTERCEPTED` | model.download | 伺服器出示自簽 CA（模擬企業 MITM） | B | `open_settings:custom-ca` | v0.1 |
| PF-034 | `HF_AUTH_REQUIRED` | model.download | `hf:401` | B | `open_settings:hf-token` | v0.1 |
| PF-035 | `HF_GATED_ACCESS_PENDING` | model.download | `hf:403-gated` | B | `open_docs:model-page` → `retry` | v0.1 |
| PF-036 | `LICENSE_CONSENT_REQUIRED` | model.download | 非商用權重、未同意 | B | `open_settings:license-dialog` | v0.1 |
| PF-037 | `MODEL_NOT_INSTALLED` | job.start | VLM 未下載，另有已安裝 Q4 | B | `download:variant`（label 含 GB 與 ETA）→ `choose_alternative:installed_q4`（附 eta_delta、quality） | v0.1 |
| PF-038 | `MODEL_DOWNLOADING` | job.start | 該 variant 下載 72% | B/T | `open_docs:view-download`（UI 跳到下載）；`revalidate_on` 含 `model.installed:<v>` | v0.1 |
| PF-039 | `MODEL_FILES_MISSING` | model.load | installation 存在、檔案被刪 | B | `download:redownload` → `open_settings:relocate` | v0.1 |
| PF-040 | `MODEL_CORRUPT` | model.load | 檔案 sha 與 manifest 不符 | B | `download:corrupt_files_only` | v0.1 |
| PF-041 | `MODEL_LOAD_FAILED` | model.load | FakeRuntime 載入回錯誤 | B | `retry` → `choose_alternative:other_variant` | v0.1 |
| PF-042 | `MODEL_OOM` | job.retry_failed | 上一輪 OOM | W/T | `choose_alternative:smaller_variant` → `choose_alternative:lower_resolution` | v0.1 |
| PF-043 | `MODEL_CAPABILITY_MISMATCH` | job.start | 指定 embed-only 模型做 caption | B | `choose_alternative:capable_model` | v0.1 |
| PF-044 | `MODEL_IN_USE` | model.delete／model.move | 有 Job 使用中 | B | `retry:after_jobs`（UI：任務完成後再執行） | v0.1 |
| PF-045 | `DL_CHECKSUM_MISMATCH` | model.download（重試） | 上次 sha 失敗兩次 | B | `retry:other_source` → `open_docs:report-issue` | v0.1 |
| PF-046 | `DL_RATE_LIMITED` | model.download | `hf:429` | W/T | `open_settings:hf-token`；自動 `retry(after_s)` | v0.1 |
| PF-047 | `DL_NOT_FOUND` | model.download | `hf:404` | B | `open_docs:update-catalog` | v0.1 |
| PF-048 | `DL_UNVERIFIED_SOURCE` | model.download | 只有鏡像 metadata | W | `choose_alternative:continue_unverified`（`destructive=false`，需明確確認）→ `retry`（取消） | v0.1 |
| PF-049 | `NET_PORT_IN_USE` | app.start | 偏好 port 被非 OPA 程式佔用 | B | `auto_fix:switch_port` | v0.1 |
| PF-050 | `TIME_SKEW` | model.download | 偏差 6 分鐘 | B（> 5 分）／W（> 60 s） | `copy_command:time-sync`（依 OS 分頁） | v0.1 |
| PF-051 | `JOB_NOTHING_TO_DO` | job.start | 快取命中 100% | W | `choose_alternative:reapply_thresholds` → `choose_alternative:force_rerun` | v0.1 |
| PF-052 | `JOB_CONFLICT_RUNNING` | job.start | 同來源已有 running Job | B | `open_docs:view-job` → `choose_alternative:queue_after` | v0.1 |
| PF-053 | `SEARCH_INDEX_INCOMPLETE` | search | 向量覆蓋率 87% | W | `auto_fix:reindex`（附 eta） | v0.1 |
| PF-054 | `SEARCH_MODEL_MISMATCH` | search | 索引 space ≠ 目前預設 embed 模型 | W | `auto_fix:reindex` | v0.1 |
| PF-055 | `PLAN_STALE` | output.apply | plan 後 3 個 src 被修改 | B | `retry:reprobe`（重新探測衝突） | v0.1 |
| PF-056 | `OUTPUT_TARGET_INSIDE_SOURCE` | job.start／output.apply | 輸出位置在來源 root 之下 | B | `open_settings:choose-output` | v0.1 |
| PF-057 | `UNDO_TARGET_MODIFIED` | output.undo | 2 個 dst 被改 | B | `open_docs:review-conflicts` → `choose_alternative:skip_conflicts` | v0.1 |
| PF-058 | `EGRESS_POLICY_BLOCKS` | job.start（雲端 endpoint） | workspace `results-only` | B | `choose_alternative:local_model` → `open_settings:privacy` | v0.5 |
| PF-059 | `PERMISSION_DENIED_ROLE` | output.apply | 使用者為 ws_reviewer | B | `open_docs:request-approval`（`requires_permission` 呈現） | v0.5 |
| PF-060 | `MCP_DISABLED` | mcp.connect | workspace `mcp.enabled=false` | B | `open_settings:enable-mcp` | v0.2 |
| PF-061 | `MCP_TOKEN_INVALID` | mcp.connect | PAT 已撤銷 | B | `auto_fix:regenerate_token`（UI 精靈） | v0.2 |
| PF-062 | `CHECK_CRASHED` | job.start | 某 doctor check 拋例外 | W | `retry:rerun_check` → `open_docs:copy-diagnostics` | v0.1 |
| PF-063 | `PACK_SIGNATURE_INVALID`（08 §10；**需回寫 06 §4.7**） | runtime.install | index minisig 驗證失敗 | B | `retry:other_mirror` → `open_docs:report-issue` | v0.1 |
| PF-064 | `PACK_INCOMPATIBLE`（08 §10；**需回寫 06 §4.7**） | runtime.install | pack_api 不在 `packs.lock` 允許範圍 | B | `auto_fix:install_pack(locked_version)` | v0.1 |
| PF-065 | `FS_FILE_LOCKED`（本文提議） | output.apply 重試 | dst 被其他程式獨佔 | W/T | `retry` | v0.1 |
| PF-066 | `DL_REMOTE_CHANGED`／`DL_MIRROR_FAILED`／`VRAM_OFFLOAD`（06 內文出現但目錄缺；**需回寫**） | model.download／job.start | 各自情境 | W／B／W | 各自 ≥ 1 fix；本列為三個參數化子案例 | v0.1 |

### 8.3 Preflight 行為

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| PF-070 | blocker 根因優先 | Worker 離線且模型未下載 | blockers 只列 `WORKER_OFFLINE`；model gate 為 `waiting`（「等待上一步」），不是錯誤 | U | #27 |
| PF-071 | fix schema 全域守則 | 掃描 PF-001–066 的全部回應 | 每個 blocker ≥ 1 fix；primary 恰一個且為第一個；`choose_alternative` 皆有 consequence | C | #27、DoD 5.2 |
| PF-072 | 合併下載 fix | 兩個 blocker 都可下載解決 | 額外提供合併 fix「全部準備好（下載 2 項 · 11.0 GB · 約 3 分鐘）」 | U | #27 |
| PF-073 | 伺服器端強制 | 不經 UI 直接 `POST /jobs` | 409 problem+json，blockers 與 preflight 相同 | I | #27 |
| PF-074 | preflight fingerprint | 帶上次 `fingerprint` 送出、狀態未變 | 伺服器略過重算；狀態改變後重算 | U | — |
| PF-075 | 效能 | 快取狀態，連續 1,000 次 | p95 < 50 ms | F | — |
| PF-076 | Worker RPC gate 逾時 | 資料夾可讀性 gate 的 RPC 延遲 5 s | 2 s 後該 gate `unknown` + `retry` | I | — |
| PF-077 | 自動解鎖 | UI：blocker=MODEL_DOWNLOADING；SSE 送 `model.installed` | 300 ms debounce 後重算；列轉綠；按鈕解鎖；`aria-live` 播報「已就緒，可以開始」；「就緒後自動開始」勾選時自動送出 | E | #27 |
| PF-078 | i18n 完整 | errors.zh-TW.json、errors.en.json 對照 06 §4.7 目錄 | 每個 code 兩種語言都有 title/message/cta；參數佔位符集合相同 | C | #27、#11 |
| PF-079 | `opa/no-bare-disabled` | ESLint fixture：`<Button disabled={x}>`、`<Button disabledReason={{code}}>` | 前者報錯、後者通過；CI 在 `apps/web` 全域開啟 | C | #27、DoD 5.2 |
| PF-080 | 停用狀態可近用 | Storybook interaction：所有 disabled 狀態 | 每個都有 `aria-describedby` 指向原因；鍵盤 focus 可開 popover | A | #27 |
| PF-081 | InferenceError 映射 | OOM、TIMEOUT、BAD_INPUT、RUNTIME | `MODEL_OOM`、`RUNTIME_TIMEOUT`、`DECODE_FAILED`、`MODEL_LOAD_FAILED`／`RUNTIME_CRASHED`；`job_item.error_code` 同一套 | U | #27 |
| PF-082 | problem+json 全域 | schemathesis 對全部 `/api/v1` 端點產生錯誤輸入 | 所有 4xx／5xx 都是 RFC 9457 + `code` 欄位；無 HTML 錯誤頁 | C | #27 |
| PF-083 | 永遠有退路 | 對 PF-004、005、012、013、017 的狀態各自選 `choose_alternative` | 套用後 preflight `ready=true`，且 FakeBackend 下 Job 可跑完 | I | #28、DoD 5.2 |
| PF-084 | 不需模型的工作不受 GPU 檢查阻擋（回歸） | `hw:nvidia-drv535`：依日期 vs 依內容 | 依日期 0 blocker；依內容仍顯示 GPU_DRIVER_TOO_OLD 與修復 | I | #27、#28 |
| PF-085 | problem+json 細節欄位與保留欄位同名（回歸） | `HTTPException` 的 detail 帶 `status`、`type` 或 `title`（例如 `PLAN_NOT_APPLIED` 帶計畫狀態） | 回應仍是 RFC 9457 的 4xx，`code` 正確，原本的值放在 `params`（UI 的訊息插值來源）；不會變成 500 | C | #27 |
| PF-086 | 回歸：缺模型的預檢指名模型與大小 | 依內容、沒有安裝模型 | `MODEL_NOT_INSTALLED` 的 `model` 為這次會用的 variant、`size` 為位元組，下載修復帶同一個 variant | I | #27 |

---

## 9. OP、ETA、ACT — Operation、時間、Activity Center（06 §5–§6）

### 9.1 OP：Operation 模型

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| OP-001 | 所有長操作都是 Operation | 觸發 download、scan、thumbnail、job.label、output.plan、output.apply、output.undo、model.move、runtime.install、doctor.run | 每個都建立 Operation（type 正確）並發 `operation.created` | C | #33、DoD 5.2 |
| OP-002 | 階段權重 | `job.label` 有估算 → 依時間權重；無估算 → 06 §5.2 預設權重 | golden fraction；跳過 `model_load` 時權重重新分配、phase=`skipped` | U | #30 |
| OP-003 | 快取命中不讓進度跳 | 31% 快取命中 | 在 `cache_lookup` 階段計入，`infer` 階段開始時不瞬間跳到 31% | U | #30 |
| OP-004 | 子操作 | Job 內含模型下載子操作 | 父進度 = Σ(子權重 × 子進度)，子權重以預估時間計 | U | #30 |
| OP-005 | 持久化節流 | 高頻進度 10 秒 | `operation` 表最多每 2 s 寫一次；狀態變化立即寫；`operation_event` 不存 tick，只每分鐘一個取樣點 | I | #33 |
| OP-006 | 重啟恢復 | 2 個進行中（下載 3.2/10.6 GB、Job 68%）時關閉 app 再開 | Activity Center 恢復卡片列出兩者；下載自動繼續（`auto_resume` 預設開）；Job 顯示「繼續」 | E/X | #33、DoD 5.2 |
| OP-007 | 保留期限 | `clk` 前進 31 天／91 天 | 成功者 30 天後刪；失敗者 90 天後刪；最多 500 筆 | I | #33 |
| OP-008 | SSE 重連補發 | 斷線 30 s，`Last-Event-ID` 重連 | 補發缺漏事件；超過 10 分鐘保留期時前端改抓 `GET /operations?status=active` | I | #33 |
| OP-009 | 舊事件丟棄 | 亂序送達 seq 812、810 | 前端忽略 810 | U | #33 |
| OP-010 | 推送節流 | 每 100 ms 進度變化 0.1% | ≤ 1 Hz；變化 ≥ 1% 立即；頁面 hidden 時降到 0.2 Hz；狀態事件不受影響 | I | — |
| OP-011 | 控制前先 preflight | 磁碟仍不足時按 resume | 409 + `DISK_INSUFFICIENT_*` blocker | I | #27 |
| OP-012 | 取消模式 | graceful vs immediate；immediate 會丟 > 1 分鐘工作量 | graceful 等目前批次；immediate 中止並歸還 lease；丟棄量 > 1 分鐘時需確認 | E | #47 |
| OP-013 | 經過時間扣除暫停 | `clk`：執行 120 s、暫停 60 s、再執行 30 s | `active_ms=150000`、`paused_ms=60000`；完成文案「花了 2 分 30 秒（暫停 1 分鐘未計入）」 | U | #31、DoD 5.2 |
| OP-014 | 前端時鐘校正 | SSE `server_time` 比本機快 4 s | 本地累加使用 offset，顯示不倒退 | U | #31 |
| OP-015 | 完成回寫觀測 | Operation 成功 | 寫 `perf_observation`（吞吐、載入時間、頻寬）與 `eta_calibration(actual/predicted_p50)` | I | #30 |
| OP-016 | 同 lane 重新排序 | `POST /operations/reorder` | 只在同 worker × lane 生效；跨 lane 回 400 | I | — |
| OP-017 | 等待原因目錄 | 參數化 13 個 code：QUEUED_BEHIND、WAITING_GPU_SLOT、WAITING_MODEL_DOWNLOAD、WAITING_MODEL_LOAD、WORKER_OFFLINE、DISK_INSUFFICIENT_*、NET_UNREACHABLE、PAUSED_BY_USER、PAUSED_ERROR_RATE、PAUSED_ON_BATTERY、PAUSED_GPU_CONTENDED、PAUSED_NOT_IDLE、SOURCE_OFFLINE | 每個都有 zh-TW/en 顯示文字與 CTA；`status=waiting` 或自動 paused 時 `waiting_reason` 必填（schema 驗證） | C/E | #32、DoD 5.2 |
| OP-018 | 等待中暫停／取消（ADR-0004，回歸） | `waiting` 的 Operation：(a) Worker 持有 lease；(b) 沒有 lease | (a) 暫停 → `pausing`、取消 → `cancelling`，Worker 確認後才到 `paused`／`cancelled`；(b) 直接到 `paused`（`waiting_reason=PAUSED_BY_USER`）／`cancelled`；兩者狀態都真的改變 | I | #32、#47 |
| OP-019 | 下載後的索引 Operation 會結束（回歸） | 嵌入模型下載完成 | `search.reindex` 不會永遠停在 queued | I | — |
| OP-020 | 分析資料夾有進度與時間（回歸，驗證第 2 輪） | 分析 3 張 | Operation 有 done/total、進入 running 時寫 started_at、有 ETA；活動中心名稱為「AI 分析」（不是「整理」） | I | #— |
| OP-021 | 預覽不是可繼續的工作；中斷的工作說是什麼（回歸，驗證第 17 輪） | 重新啟動時有進行中的預覽與整理 | 預覽被取消、不出現在中斷提示；整理的 Operation subject 帶 job_kind 與資料夾 | I | #— |
| OP-022 | 進度只算這次要分析的照片（回歸，驗證第 21 輪） | 已分析 3 張的資料夾再加 2 張 | Operation 進度 total 2、done 2（快取的不算） | I | #— |
| OP-023 | 進度卡的資料夾那一行也只算這次（回歸，驗證第 22 輪） | 已分析的資料夾再加 2 張，掃描完、AI 未開始 | `/analysis/status` 該資料夾 done 0、total 2 | I | #— |
| OP-024 | 「剛完成」只顯示這次分析的照片（回歸，驗證第 23 輪） | 已分析的資料夾再加 1 張，掃描完、AI 未開始 | `/analysis/status` 的 recent 是空的（不顯示上一次的照片）；沒有在跑時仍給最近的結果（IMP-030） | I | #— |
| OP-025 | 整理的 Operation 標明是否使用 AI（回歸，驗證第 72 輪） | 依日期整理 | subject.uses_ai = false | C | #— |
| OP-026 | 回歸：先看狀態、再設為進行中時，不會蓋掉這中間按的暫停 | 重新計算臉的 Worker 要下一批時按暫停 | 維持已暫停，之後不再給工作；其他先讀後寫的地方用同一個保護（`only_from`） | I | #25 |

### 9.2 ETA：估算（FakeClock 驅動，06 §2.3、§5.5）

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| ETA-001 | bytes EWMA（不等間隔） | 樣本 Δt ∈ {0.2, 0.25, 0.4, 1.0} s、τ=5 s | speed 與 golden 相差 ≤ 0.1%；暫停期間不採樣 | U | #17 |
| ETA-002 | fast/slow 混合 | 開始 10 s 內 vs 之後 | 前 10 s 用 fast；之後 `0.3·fast + 0.7·slow` | U | #17 |
| ETA-003 | 估算中 | 開始 < 3 s 或樣本 < 4（下載）；無先驗且 < 2 batch（items） | `state=estimating`，不顯示數字 | U | #30 |
| ETA-004 | 貝氏收縮 | 本機歷史 rate=2.5、觀測 3.5、n=30 | `rate=(30·2.5+30·3.5)/60=3.0`；registry 先驗 n0=10、時間模型 n0=5 | U | #30 |
| ETA-005 | 先驗來源順序 | 分別提供 (1) 同 task_sig 歷史；(2) 不同 task_sig；(3) registry perf_prior × GPU 係數；(4) 都沒有 | 依序採用；`basis` 欄位為 `history`／`history`（scaled）／`registry_prior`／`none`；(2) 依輸出 token 比例換算 | U | #29 |
| ETA-006 | 多階段加總 | 下載剩 2 GB + 載入 + embed 1,000 + infer 1,000 | ETA = Σ 各階段 p50；變異數相加 | U | #29 |
| ETA-007 | 信心區間 | σ_rel=0.2；以及 σ_rel=1.5 | p10/p90 = p50×(1∓0.256)；後者 σ 上限 0.9 | U | #30 |
| ETA-008 | 狀態遲滯 | 條件滿足 precise 9 s 後失效 | 不升級；滿 10 s 才升級；降級立即 | U | #30 |
| ETA-009 | stalled | batch 間隔 4 s，`clk` 前進 31 s 無進度 | `stalled` 並附原因（若已知）與「查看 log」「重試」 | U | #30 |
| ETA-010 | unknown | 掃描 enumerate 階段且無上次總數 | `unknown`：只顯示經過時間與已完成量 | U | #30 |
| ETA-011 | 四捨五入規則 | 45 s、7.4 分、23 分、1 小時 37 分、7 小時 12 分 | 「不到 1 分鐘」「約 7 分鐘」「約 25 分鐘」「約 1 小時 40 分」「約 7 小時 · 明天 02:30 完成」；en 對應；> 15 分加完成時刻 | U | #30 |
| ETA-012 | 防抖動 | rough 數字變動 8%；precise 變動 2 s | 不更新顯示 | U | #30 |
| ETA-013 | 誠實說明變慢 | 實測 rate < 先驗 / 2，遙測 GPU util 30%、CPU 100% | 附一行「比預估慢：HEIC 解碼是瓶頸」；GPU_BUSY_EXTERNAL 時對應文案 | U | #30 |
| ETA-014 | 暫停中 | Operation paused（電池） | ETA 顯示「暫停中」，數字凍結、不倒數 | U | #30 |
| ETA-015 | cascade 混合工作量 | 預估送 VLM 比例 30%，實測 45% | 剩餘工作量隨比例 EWMA 上修 | U | #30 |
| ETA-016 | 區間涵蓋率模擬 | Monte Carlo：200 次模擬 Job，每張耗時 lognormal(σ=0.4) 並含 10% 漂移 | 80% 區間事後涵蓋真值比例 ≥ 70%（v0.1 門檻；目標 80%） | P | #30、DoD 5.2 |
| ETA-017 | 佇列等待 | 前方 2 個 Operation p50 為 300 s、600 s | `queue.ahead_seconds_p50=900` | U | #32 |
| ETA-018 | 開始前預估 | `POST /estimates`：10,234 張、3,150 快取、312 不支援 | `items` 正確；breakdown 含 download/load/embed/infer/postprocess；無頻寬歷史時文案為「100 Mbps 約 15 分鐘 · 1 Gbps 約 1.5 分鐘」 | I | #29、DoD 5.2 |
| ETA-019 | 參考機涵蓋率實測 | release gate：三台參考機跑測試圖庫 | 記錄 `eta_calibration` 涵蓋率（≥ 70%）並寫入 release notes | N/M | #30、DoD 5.2 |
| ETA-020 | 即時 ETA（回歸，不變量 9） | 進度序列：穩定、過早、bytes、無總數、過密、停滯 | 由進度算出 state 與 p10／p50／p90；可以 JSON 保存 | U | — |
| ETA-021 | 校準樣本（回歸） | 第一次顯示的預估、暫停 | 保留第一次顯示的總時長預估；暫停時間不算入 | U | — |
| ETA-022 | 實際路徑寫入 ETA（回歸，不變量 9） | Worker 回報 task 進度；標註 job 回報結果 | `operation.eta` 與 `progress` 更新；內部欄位不外露 | I | — |
| ETA-023 | 完成時回寫（回歸） | Operation 經 `/tasks/{id}/complete` 成功、暫停後成功、失敗 | 成功才寫 `eta_calibration` 與 `perf_observation`；actual 不含暫停 | I | — |
| ETA-024 | 匯出校準資料 | `opagent ops export-calibration` | 輸出 M0-V7 需要的欄位 | I | — |
| ETA-026 | precise 的區間可信（ADR-0028） | 模擬 40 次 lognormal；δ 隨剩餘時間變化 | precise 顯示期間涵蓋率 ≥ 70%；δ 在 0.04～0.1 | U | — |
| ETA-027 | 掃描回報進度（回歸，不變量 9） | 掃描 3 張 | Operation 的 progress 有 done／total | I | — |
| ETA-028 | 匯出指令的預設資料夾（回歸） | 不帶參數 | 找桌面版的資料夾，不是 `~/.opagent` | U | — |
| ETA-029 | 從 Operation 開始時起算 ETA（回歸，驗證第 19 輪） | 開始時種下 0 的基準，之後兩次回報 | 第二次回報就有 rough 的剩餘時間；已在算的不重設 | U | #— |
| ETA-030 | 每幾張就回報結果（回歸，驗證第 19 輪） | 一次租到 10 張 | 分三次回報 4、4、2 張 | U | #— |
| ETA-031 | 進度卡顯示經過時間與「估算中」（回歸，驗證第 19 輪） | 分析進行 42 秒、ETA 估算中 | 顯示「已經過 42 秒」與「估算剩餘時間中…」 | C | #— |
| ETA-032 | 不到一分鐘時說約幾秒（回歸，驗證第 21 輪） | rough、38 秒、5 個樣本 | 「約 40 秒」（以 10 秒為單位）；樣本不夠時仍是「不到 1 分鐘」 | C | #— |
| ETA-033 | 啟動時間不留在速率裡（回歸，驗證第 22 輪：第一個估計約 2 倍） | 開始時種下基準，第一次回報含載入時間，第二次回報 6 秒 4 張 | 剩餘時間依第二段速率（約 42 秒），不是混入載入時間的約 85 秒 | U | #— |
| ETA-025 | 顯示剩餘時間（回歸，不變量 9） | Activity Center 收到 rough／precise／stalled | 畫面顯示時間文字，不是只有狀態字 | U | — |

### 9.3 ACT：Activity Center 與進度元件（Vitest + Playwright）

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| ACT-001 | 頂列指示器五種狀態 | 無操作／進行中／有暫停／有失敗未讀／有中斷 | 對應 06 §6.1 的圖示、色彩 token 與 aria-label | U/V | #33 |
| ACT-002 | 分組 | 3 個 Operation 分屬 GPU、下載、Control plane lane | 依「worker × lane」分組顯示 | U | #33 |
| ACT-003 | 失敗列渲染 fix | 失敗 Operation 帶 `HF_AUTH_REQUIRED` | 列中顯示 ProblemCard 的 fix 按鈕（不是只有「重試」） | U | #27 |
| ACT-004 | 恢復卡片 | 重啟後有 interrupted | 卡片列出並提供「全部繼續」「逐一檢視」 | E | #33 |
| ACT-005 | 鍵盤 | `⌘J`／`Ctrl+J` 開關抽屜；`Alt+↑/↓` 排序 | 可用且 focus 管理正確 | A | #90 |
| ACT-006 | OperationProgress 四變體 | inline、compact、card、full × 每個 eta.state | 視覺快照 light/dark；full 變體 stepper 顯示 skipped 為灰色虛線 | V | #30 |
| ACT-007 | 經過時間本地累加 | running，SSE 停止 5 s | 經過時間每秒前進；paused 時停止 | U | #31 |
| ACT-008 | 最近完成（回歸，驗證第 3 輪） | 一個完成的分析、一個失敗的下載，沒有進行中的 | 仍說「目前沒有進行中的工作」，並列「最近完成」：名稱（AI 分析）、狀態、完成時間；最多 10 筆、24 小時內 | C | #— |
| ACT-009 | 中斷提示說清楚是什麼、按了會怎樣、可以不用（回歸，驗證第 17 輪） | 一個中斷的 AI 分析 | 列「AI 分析（第19周）」與「會繼續分析剩下的照片，不會動任何檔案」；「不用了」取消它 | C | #— |
| ACT-010 | 進度卡不蓋住導覽（回歸，驗證第 19 輪：蓋住「設定」） | 分析進行中 | 進度卡在側欄的同一欄、導覽下方，導覽自己捲動 | C | #— |
| ACT-011 | 進度卡的階段名稱不斷行（回歸，驗證第 20 輪） | 準備中的長說明 | 「AI 分析」維持一行 | C | #— |
| ACT-012 | 掃描階段不說「等掃描完成」（回歸，驗證第 23 輪） | 掃描與 AI 分析都還沒有數字 | 掃描那一列說「正在找出資料夾裡的照片…」；只有 AI 分析那一列說「等掃描完成」 | C | #— |
| ACT-013 | 沒有要更新的照片時，完成訊息說都已分析過（回歸，驗證第 24 輪） | 重新分析一個都分析過的資料夾 | 完成卡寫「都已分析過，沒有要更新的照片」，不提供「整理到資料夾」 | C | #— |
| ACT-014 | 分析很快完成時仍說分析了幾張（回歸，CI 43032529913） | 卡片只看到 0 張就結束 | 讀這次分析的最後張數：3 張時說「分析完成：3 張照片」；0 張才說「都已分析過」 | C | #— |
| ACT-015 | 活動的名稱（回歸，驗證第 57 輪：預覽寫成「整理 完成」、出現 output.plan、dedup） | 預覽工作；各種內部類型 | 「預覽整理（未執行）」；output.plan、dedup、face.reembed、preview.stage、model.load 都有中文名 | U | #— |
| ACT-016 | 活動的工作列附上工作狀態與結果（回歸，驗證第 58 輪：依日期預覽寫成「整理 完成」） | 待核准的整理工作；捨棄後 | `subject.job_status` 為 awaiting_approval；捨棄後 completed 且 `outcome: discarded` | I | #— |
| ACT-017 | 整理工作依計畫狀態命名 | 待核准；已捨棄；已套用 | 「整理計畫待核准」；「已捨棄整理計畫（未變更檔案）」；「整理」 | U | #— |
| ACT-018 | 待核准的整理計畫狀態不寫「完成」（回歸，驗證第 59 輪） | 分析已完成、計畫待核准的工作 | 狀態「等你核准」；其他工作照常顯示 | U | #— |
| ACT-019 | 進度卡只有 AI 分析在等時寫「載入 AI 模型」（回歸，驗證第 70～71 輪） | job.label、output.apply、face.cluster、scan、掃描中 | dock.preparing、dock.waiting、dock.waiting、dock.scanning、dock.waitingScan | C | #— |
| ACT-021 | 選取列建的計畫列在活動（原誤用 ACT-020，與下一列重號；回歸，驗證第 128～129 輪：複製到資料夾的計畫不在最近完成） | 選 2 張 → 複製到資料夾；移到垃圾桶同 | output.plan 與 job 的 operation 都 succeeded，job 依結果命名（awaiting_approval） | I | #— |
| ACT-022 | 計畫那一列寫出幾張、到哪裡，按下開啟那個計畫（回歸，驗證第 131 輪：只寫「建立整理計畫 · 完成」，也點不開） | 選 2 張 → 複製到 sorted/picked；最近完成的那一列 | 工作的 `subject` 帶 `plan_id`、`photos` 2、`target`「sorted/picked」；列上「… · 2 張 → sorted/picked」，是按鈕，按下開啟 /plans/<id> 並關閉抽屜 | I＋U | #98 |
| ACT-023 | 一個計畫只佔一列（回歸，驗證第 131 輪：兩個計畫顯示成四列） | 工作列帶 plan_id p1；output.plan p1；output.plan p2 | 最近完成 2 列：p1 只留工作那一列，p2 的計畫列保留 | U | #98 |
| ACT-024 | 打開活動時焦點進到抽屜，Tab 一下到第一列；Esc 關閉後焦點回到「活動」（回歸，驗證第 132 輪：15 次 Tab，Esc 落到頁面） | 焦點在「活動」→ 開抽屜 → Esc | 焦點在抽屜內；第一個可聚焦的是計畫列；關閉後焦點回到「活動」 | U | #98 |
| ACT-025 | 「活動」按鈕帶 aria-expanded（回歸，驗證第 132 輪） | 抽屜關／開 | false／true | U | #98 |
| ACT-026 | 計畫那一列寫出計畫種類（回歸，驗證第 132～134 輪：複製到資料夾與依日期看起來一樣） | 選取列的複製計畫；列帶 plan_kind selection／by-date／trash | 工作的 subject.plan_kind 為 selection；列上分別寫「複製到資料夾」「依日期」「移到垃圾桶」 | I＋U | #98 |
| ACT-027 | 計畫那一列跟著計畫本身的狀態（回歸，UX 稽核 2026-12-21：計畫已捨棄，活動仍寫「整理計畫待核准 · 等你核准」） | 選 2 張 → 複製到 sorted/picked 建立計畫；`GET /operations?status=all`；再 `POST /output-plans/{id}/discard` | 工作列的 subject.plan_status 先是 `draft`，捨棄後是 `discarded` | I | #98 |
| ACT-028 | 沒有計畫指標的舊工作，那一列仍帶計畫的狀態（回歸，UX 稽核 2026-12-22：已完成的計畫同時列在「需要你」與「最近完成」） | 選 2 張 → 複製到 sorted/picked → 核准並套用；把 `job.plan_id` 設為 NULL，再設為不存在的計畫；`GET /operations?status=all` | NULL：subject 的 plan_id 是該工作的計畫、plan_status 為 `applied`，photos 2、target `sorted/picked`、plan_kind `selection`；計畫不存在：plan_status 為 `discarded`。計畫以一次查詢取得 | I | #98 |
| ACT-029 | 回歸：回答待確認不會塞滿活動清單 | 4 張待確認，回答 3 張 | 「建立整理計畫」仍只有 1 列；工作列說還有 1 張待確認 | I | #99 |
| ACT-030 | 回歸：暫停時進度卡說的是實話 | 整理暫停；做了 8 秒、開始於 22 秒前 | 標題「已暫停」、可回到計畫，不說正在寫入或估算；經過時間 8 秒 | C | #99 |
| ACT-031 | 回歸：手機上看得到分析完成與下一步 | 側欄收著（≤ 720 px），分析結束 | 完成卡不在側欄裡，讀屏會念，有「整理到資料夾」與「關閉」；進行中照舊在側欄 | C | #99 |
| ACT-032 | 同上，在真的瀏覽器 | 390 px，加入資料夾 | 卡片在畫面內；點「整理到資料夾」到整理頁，卡片消失 | E | #99 |
| API-UI-001 | 沒有內容的成功回應（204）不當成錯誤（回歸，驗證第 140 輪：回憶的「復原」每次都失敗，Unexpected end of JSON input） | fetch 回 204、沒有內容 | memoryFeedbackRemove 正常完成，回傳 undefined | U | #98 |
| ACT-020 | 不使用 AI 的整理在進度卡寫「整理」（回歸，驗證第 72 輪） | job.label、uses_ai false／true／沒有 | job.organize「整理」＋準備中…；其餘 job.label | C | #— |

### 9.4 ACT-UI：進度卡與活動列的用語（UX 稽核 152；Vitest）

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| ACT-UI-020 | 復原時進度卡不說「照片會陸續出現」（UX 稽核 152） | 進行中的 `output.undo`，進度 5／20 | 進度卡顯示「5 / 20」「正在復原整理」「正在把檔案還原成整理前的樣子」；沒有「照片會陸續出現」「正在處理照片」 | U | #98 |
| ACT-UI-021 | 複製檔案時說檔案正在寫入輸出資料夾；掃描與分析時仍說照片會陸續出現 | 進行中的 `output.apply` 5／20；之後換成 `scan` 1／9 加 `output.undo` | 套用時寫「檔案正在寫入輸出資料夾」，沒有「照片會陸續出現」；有掃描時寫「1 / 9」「正在處理照片」「照片會陸續出現」 | U | #98 |
| ACT-UI-022 | 計畫已不是草稿時，那一列不再寫「待核准 · 等你核准」，改寫計畫真正的狀態 | 工作列 job_status awaiting_approval，subject.plan_status 為 undone／draft／沒有 | undone：類型 `job.label`、狀態 `organize.planStatus.undone`，列上寫「已復原」，沒有「待核准」「等你核准」「完成」，「20 張 → sorted」的按鈕仍在；draft 或沒有 plan_status：照舊 `job.planWaiting`／`awaitingApproval` | U | #98 |
| ACT-UI-023 | 最近完成不寫內部名稱：連續的掃描合成一列並寫次數，套用與復原寫出是整理的哪一步 | 最近完成依序為 output.undo、output.apply、scan×3、待核准的計畫、scan | 共 5 列：「復原整理」「寫入整理的檔案」「掃描資料夾 · 3 次」、計畫、「掃描資料夾」（單獨一次不寫次數） | U | #98 |
| ACT-UI-024 | 計畫已經往下走之後，「最近完成」裡那一列不再請人核准，寫的是計畫現在的狀態；仍是草稿時才寫「等你核准」 | 最近完成有一列 awaiting_approval 的工作，plan_status 分別為 undone、applied、superseded、discarded（outcome discarded）、draft | 前四種不含「待核准」「等你核准」，分別寫「已復原」「已完成」「已被取代」「已捨棄」，按下仍以該 plan_id 開啟計畫；draft 寫「整理計畫待核准…等你核准」 | U | #98 |
| ACT-UI-025 | 活動抽屜有「關閉活動」按鈕；它排在各列之後，Tab 第一站仍是第一列 | 開啟抽屜，最近完成 1 列（20 張），按「關閉活動」 | 按鈕在 dialog「活動」之內，是抽屜裡最後一個按鈕，第一個按鈕是含「20 張」的那一列；`onClose` 被呼叫 1 次 | U | #98 |
| ACT-UI-026 | 有強制回應的對話框（例如 Lightbox）開著時，Ctrl+J 不會在它後面打開活動；關掉後照常（回歸，UX 稽核 155） | 抽屜關著，文件裡有 `role="dialog" aria-modal="true"` 的元素；按 Ctrl+J；移除該元素後再按 | 第一次 `onToggle` 沒有被呼叫；第二次被呼叫 1 次 | C | #98 |
| ACT-UI-027 | 等你核准的計畫列在抽屜最上面的「需要你」，寫出哪一種、幾張、到哪裡，按下開啟那份計畫；已核准或已復原的不算；同一份計畫只列一次 | 最近的工作：掃描 1、計畫 draft 1、applied 1、undone 1（`job_status=awaiting_approval`）；另測沒有 draft、兩筆同一 `plan_id`、沒有 `plan_status` | region「需要你」有 1 個按鈕，文字含「整理計畫待核准」「依日期」「20 張 → sorted」「等你核准」，是抽屜的第一個按鈕，按下以 `plan_id` 呼叫 `onOpenPlan`；沒有 draft 時沒有這個區塊；同一份計畫 1 列；沒有 `plan_status` 時仍算等待中 | C | #98 |
| ACT-UI-028 | 有計畫等你核准時，頂列的「活動」按鈕有數字，名稱也說出來，不再是「沒有活動」（回歸，UX 稽核 155） | `GET /operations?status=all` 有 2 份 draft 計畫與 1 份 applied；另測沒有 draft | `aria-label` 為「活動：2 個計畫等你核准」，`.activity-badge` 文字為 2 且 `aria-hidden`；沒有 draft 時名稱為「活動：沒有活動」、沒有數字 | C | #98 |
| ACT-UI-029 | 寬螢幕時活動與問 AI 一樣由頁面讓出 420 px；兩個面板同寬；讓出的過場只在沒有要求減少動態時才有（回歸，UX 稽核 155：一個推開、一個蓋住） | studio.css | `@media (min-width: 1100px)` 內 `.shell:has(> .activity-center) > .page` 設 `margin-right: min(420px, 100vw)`；`.activity-center, .ask-panel` 設 `width: min(420px, 100vw)`；`.shell > .page` 的 `transition: margin-right` 只出現在 `prefers-reduced-motion: no-preference` 之內 | C | #98 |

## 10. ORG、REV — 整理流程與待確認（killer ①；03 §10、04 §3.7、08 §8.1）

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| ORG-001 | 依日期免模型 | 全新 data dir、未下載任何模型、`img:basic` 50 張 | preflight `ready=true`；計畫 → 核准 → 完成；FakeBackend 與真 runtime 均未被呼叫 | I | #40、DoD 5.3 |
| ORG-002 | 依內容 12 類不漏照片 | `fb:scores(random, seed)` 500 張 | 每張恰一個目的地（含「其他」）；計畫總數 = 500 | I | #41 |
| ORG-003 | 預設輸出位置 | Windows／macOS／Linux | `<Pictures known folder>/OpenPhotoAgent 整理結果`（en：`OpenPhotoAgent Sorted`【文案待定】）；Windows 用 `FOLDERID_Pictures`（含 OneDrive 重導），Linux 用 `xdg-user-dir PICTURES` | I | DoD 5.3 |
| ORG-004 | 預設複製 | 新整理任務的預設 rule | action=`copy`；move 選項需在進階中開啟 | U | #48、DoD 5.3 |
| ORG-005 | 預設設定全庫原檔不變 | nightly：測試圖庫 10,000 張（09 §3.6），預設設定跑完整流程 | 每個原檔 BLAKE3 與 mtime 不變（前後快照比對） | N | DoD 5.3 |
| ORG-006 | sidecar golden | 5 張，JSON 與 CSV | 與 `fixtures/golden/sidecar/*` 相同（時間戳記欄位遮罩） | I | #50、DoD 5.3 |
| ORG-007 | 預估分布與總時間 | 10 張預覽完成 | 回傳全庫預估分布（各類張數，來自 embedding 快速路徑）與總時間 p50 及 basis | I | #46 |
| ORG-008 | 試跑一張串流 | 「試跑這張」 | `InferenceService.preview` 串流事件到 UI；interactive lane | I | #46 |
| ORG-009 | caption 寫入搜尋 | Job 完成 | caption 經 index_outbox 寫入 `search_doc.tsv`，全文可查到 | I | #43 |
| ORG-010 | 就地修正回饋 | `PATCH /assets/{id}/labels {category: pets}` | 寫 `review(status=corrected)`；下一次整理 final_label 用 pets；`search_doc` 更新 | I | #56、DoD 5.4 |
| ORG-011 | 未知的 preset（回歸） | 建立時就不存在；掃描中被刪除 | 建立時回 404 `PRESET_NOT_FOUND`，不建 job；掃描中刪除時 job 失敗，不會卡住 | I | — |
| ORG-012 | 全庫預估先算已知的結果（回歸，驗證第 16 輪：樣本都是人物、預估卻是其他 73） | 資料夾的照片已用同一設定與模型分析過 | 這些照片照實際類別計入；其餘才用快速路徑推估；`basis.known` 為已知張數 | I | #— |
| ORG-013 | 預覽進行中顯示進度（回歸，驗證第 16 輪；不變量 9） | 4 張樣本的預覽 | `/previews/{id}` 帶 `progress {done, total, elapsed_s}`；畫面顯示「正在分析樣本 N／M 張 · 已經過 X · 約剩 Y」，樣本完成後顯示正在估算全庫分布 | I/C | #— |
| ORG-014 | 準備狀態顯示模型名稱（回歸，驗證第 16 輪：原始 key） | `qwen3-vl-8b-instruct@q4_k_m` | 「Qwen3-VL 8B（看圖說明與分類）」；不認得的模型顯示 id（不含 variant）；原始 key 留在 title | C | #— |
| ORG-015 | 估算全庫分布時也顯示經過時間（回歸，驗證第 17 輪：約 33 秒沒有時間） | 樣本完成、估算尚未回來 | 「正在估算全庫分布… · 已經過 X」 | C | #— |
| ORG-016 | 全庫估算只讀還不知道的照片（回歸，驗證第 23 輪） | 已分析 6 張，再加入 2 張 | worker 最多讀 2 張（預覽樣本可能已分析其中一張）；已知 6 張照算，總數 8 | I | #— |
| ORG-017 | 整理的第一個畫面（ADR-0044；驗證第 55～56 輪：與匯入一模一樣） | 打開整理；選圖庫資料夾 | 標題「整理照片」、三個步驟（目前步驟 aria-current）、摘要列含輸出與「複製，原檔不動」；「從照片或相簿挑選」連到搜尋；資料夾樹在收起的「圖庫以外的資料夾…」裡；選資料夾後摘要列寫出來源、步驟到 ② | C | #— |
| ORG-018 | 捨棄計畫（ADR-0045；驗證第 57 輪：兩個計畫永遠待核准） | 待核准的計畫按捨棄；再核准；再捨棄 | 工作 completed、計畫仍 draft 且 `discarded`、沒有排入套用；核准回 409 `PLAN_DISCARDED`；再捨棄不改變任何東西 | I | #— |
| ORG-019 | 只有待核准的計畫能捨棄 | 套用中的計畫；不存在的計畫 | 409 `PLAN_NOT_DRAFT`；404 | I | #— |
| ORG-020 | 計畫頁的「捨棄計畫」（回歸，驗證第 57 輪：只有核准） | 待核准的計畫頁按「捨棄計畫」 | 顯示「已捨棄計畫，原檔沒有任何變更。」、沒有核准按鈕、可回到整理 | C | #— |
| ORG-021 | 計畫的目的地寫出資料夾名稱（回歸，驗證第 64 輪：「. (2)」） | 複製到 sorted 與 sorted/2024 | 樹狀列「sorted/2024」等完整名稱，不出現「.」；移到垃圾桶的計畫標題「移到垃圾桶的計畫」 | C | #— |
| ORG-022 | 依日期的整理寫「正在建立計畫…」（回歸，驗證第 73 輪） | preset by-date／by-content-12 | organize.planning／organize.running | C | #— |
| ORG-023 | 捨棄的計畫仍寫出原本要做什麼與資料夾（回歸，驗證第 132 輪：從活動打開只看到「已捨棄計畫…」） | 已捨棄的複製計畫，2 張到 1 個資料夾 | 「原本要複製 2 張到 1 個資料夾」與資料夾樹；沒有核准按鈕 | U | #98 |
| ORG-024 | 捨棄的計畫頁「回到整理」在資料夾樹之後（回歸，驗證第 134 輪） | 已捨棄的計畫 | 連結在資料夾樹之後 | U | #98 |
| IMP-001 | 資料夾預覽（ADR-0029） | 含子資料夾、影片、非照片、隱藏資料夾 | 正確的張數、大小、抽樣日期與樣本；超量時標示；路徑逃逸被拒 | U | — |
| IMP-002 | 樣本縮圖 | 照片；非照片；逃逸路徑 | 256 px JPEG；其餘被拒 | U | — |
| IMP-003 | 預覽經由 Worker | `/fs/preview`、`/fs/thumb` | 回傳 Worker 結果；未知 root 回 409 | I | — |
| IMP-004 | 快速工作不排在掃描後 | `only_kinds` | 只租到指定種類 | I | — |
| IMP-005 | 分析資料夾不產生計畫 | `POST /sources/{id}/analyze` | 掃描並標註；無計畫、無檔案；重複呼叫回同一工作；沒有模型時回 409 且可改掃描 | I | — |
| IMP-006 | 掃描中照片陸續出現（回歸） | 分頁大小 1 | 每頁送出後資產即增加 | I | — |
| IMP-007 | 多執行緒保持順序 | 4 執行緒、分頁 2 | cursor 依檔名遞增 | I | — |
| IMP-010 | 選資料夾時看得到內容（回歸） | 有照片、空、讀取失敗 | 顯示統計與縮圖；空資料夾不能加入；失敗時說明且可加入 | C | — |
| IMP-011 | 匯入頁 | 成功；模型未就緒 | 開始分析並回照片頁；顯示原因並可只加入照片 | C | — |
| IMP-012 | 全域進度卡（回歸，不變量 9） | 掃描中、縮小、完成 | 分階段數字與 ETA；完成後提示下一步 | C | — |
| IMP-013 | 導覽分組 | 人臉開關 | 三組；匯入在工作第一個；人物依開關出現 | U | — |
| IMP-014 | 匯入旅程（回歸） | 真實 stack | 預覽→加入→分析→照片出現→前往整理；輸出資料夾沒有檔案；空圖庫導向匯入 | E | — |
| IMP-020 | 分類頁（回歸） | 有結果、點分類、沒有結果 | 分類與標籤依數量排列，顯示未分析張數；可篩選；空狀態帶去匯入 | C | — |
| IMP-021 | 看得到 caption 與標籤（回歸） | 分類頁、單張資訊 | 每張顯示 AI 說明；資訊面板有說明與標籤 | C | — |
| IMP-022 | 標籤顯示名稱（回歸） | 詞彙 id、自由標籤 | `people.child` 顯示「小孩」；自由標籤不變 | U | — |
| IMP-023 | 補分析舊照片 | 有未分析的照片 | 一鍵對每個來源分析，已分析的走快取 | C | — |
| IMP-024 | 新分析讓舊的待確認失效（回歸） | 照片有舊的 pending review | 新結果進來時改為 superseded，不再算在待確認 | I | — |
| IMP-025 | 分類在網址裡（回歸，驗證第 1 輪） | `/explore?category=food`；再點一次取消 | 開頁就篩選美食；取消時網址跟著清掉 | C | #— |
| IMP-026 | 分類頁先列概念、不列泛用詞（回歸，驗證第 1 輪） | 標籤含 地板 187、小孩、坐姿、積木 | 概念（小孩、積木）在前；泛用詞（地板、坐姿）不列，同一份詞也在詞彙 blacklist；其他自由標籤照列（IMP-020） | C | #— |
| IMP-030 | 分析狀態（回歸） | 掃描中、分析中、完成 | 每個資料夾的狀態與數字、處理中的照片、最近的結果 | I | — |
| IMP-031 | 進度卡顯示細節（回歸，不變量 9） | 多個資料夾同時分析 | 一條整體進度；資料夾清單、目前照片、最新 AI 結果、失敗數 | C | — |
| IMP-032 | 資料夾預覽的名稱（回歸，驗證第 1 輪） | 選根資料夾 | 不重複寫「photos / photos」（只有子資料夾才顯示路徑）；數字在上、「張照片」在下維持不變（IMP-014） | C | #— |
| IMP-033 | 已在圖庫的資料夾（回歸，驗證第 1 輪：匯入與整理是同一個畫面） | 兩個來源，其中一個只分析了一部分 | `/sources` 帶照片數與已分析數；匯入頁可「分析剩下的照片／重新分析」；整理頁先說明整理會做什麼，從這些資料夾開始，下方「或選其他資料夾」仍是資料夾樹（E2E-B-001～008） | I/C | #— |
| IMP-034 | 子資料夾不另列（回歸，驗證第 2 輪） | 第8周 與 第8周/0409 都是來源 | 只列第8周；整理頁標題不重複 | C | #— |
| IMP-035 | 重新分析說明結果（回歸，驗證第 3 輪） | 已全部分析的資料夾按「重新分析」 | 留在匯入頁；說明「都已分析過，只會補上新增或有變動的照片」；有待分析時說「已開始分析，進度在左下角」 | C | #— |
| IMP-036 | 資料夾張數包含子資料夾帶進來的照片（回歸，驗證第 19 輪） | photos 已分析 3 張，再加入並分析 photos/new 的 2 張 | photos 的 `tree_photos` 5、`tree_analysed` 2（每張只算一次）；匯入的資料夾卡顯示這個數字 | I/C | #— |
| IMP-037 | 資料夾裡的新照片在卡片上看得到（回歸，驗證第 20 輪） | 圖庫 120 張、磁碟上 160 張 | 卡片顯示「有 40 張新照片」，按鈕變「分析剩下的照片」 | C | #— |
| IMP-038 | 分類頁的兩列有標題，選了之後寫出它與張數（回歸，驗證第 55 輪：分不出類別與標籤） | 有類別與標籤；點「美食」 | 標題「類別」「標籤」；照片上方「美食 3 張」 | C | #— |
| IMP-039 | 分類頁的已分析張數與匯入頁一致（回歸，驗證第 56 輪：845/845 對 665 + 180） | 20 組、每組 10 張的重複照片 | 統計查詢不收起重複照片（`collapse_duplicates: false`），已分析 845 | C | #— |
| IMP-040 | 側欄的「匯入」「整理」各有一行說明（驗證第 55～56 輪：新使用者分不出兩者） | 側欄 | 「把資料夾加進圖庫」「複製成整理好的資料夾」；連結名稱仍是「匯入」「整理」 | U | #— |
| IMP-041 | 匯入頁的標題階層：h1 之下兩個同級的區塊標題，不再有小標題直接疊在大標題上（UX 稽核 155） | 匯入頁（FolderPicker 以替身記錄 title） | 頁面自己的標題只有 h1「匯入照片」與 h2「已在圖庫的資料夾」（text-lg）；選資料夾區塊的標題是「或加入新的資料夾」；沒有相鄰的兩個 h2 | C | #— |
| REV-001 | 低信心建立 review | needs_review 結果 | `review(status=pending, reason=low_confidence)`；SSE `review.created`；計數「待確認 N 張」 | I | #49 |
| REV-002 | 一次一張與數字鍵 | 待確認頁 | `1–9` 選候選類別、`0` 其他、`Enter` 接受建議、`S` 略過；處理後自動下一張 | E | #49、DoD 5.3 |
| REV-003 | 逃生門 | 剩 40 張時「略過剩下的，全部放進『其他』」 | 40 張 `final_label=other`（`source=review_skip`）；Job 可進 planning | I/E | #49、DoD 5.3 |
| REV-004 | 不覆核也能輸出 | 有 pending review 時直接產生計畫 | 未確認者進「其他」，計畫可核准 | I | #49 |
| REV-005 | 執行中即可覆核 | Job running 時開啟待確認 | 已產生的 review 可處理；新的即時加入 | E | #49 |
| REV-010 | 從導覽進待確認（回歸，驗證第 1 輪） | 沒有 job 參數 | 不打 `GET /jobs/`（之前 405）；選項寫「0 其他」不是「0 其他（0）」 | C | #— |
| REV-011 | 每張照片說明為什麼要你確認（回歸，驗證第 5 輪） | 待確認的照片，`reason` 為 low_confidence／conflict／shortlist | 照片旁說明原因：把握不夠、兩個模型看法不同、類別太多只比對了前幾個 | C | #— |

### 10.1 ORG-UI：整理結果、復原確認與預覽載入的畫面（UX 稽核 152；Vitest）

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| ORG-UI-060 | 套用中：進度條是「已完成／總數」個檔案，不是只有轉圈 | 計畫 applying，5 個動作中 2 個完成 | 只有一個 progressbar，aria-valuenow 2、aria-valuemax 5；文字「已完成 2／5 個檔案」 | C | #48 |
| ORG-UI-061 | 完成（複製）：寫出複製了幾張到哪裡、原檔沒有變動，以及各目的資料夾的張數 | 計畫 applied，4 個複製：3 個到藝術、1 個到風景 | 標題「整理完成」；「已複製 4 張到 sorted」「原檔沒有變動」；資料夾清單「sorted/藝術 3 張」「sorted/風景 1 張」；沒有重名、略過、失敗的字樣 | C | #48 |
| ORG-UI-062 | 完成（移動／有例外）：寫出移動到哪裡，不說原檔沒有變動；重名、略過、失敗只在不是 0 時出現 | 計畫 applied，5 個移動：1 個正常、2 個 exists_diff、1 個 skipped（exists_same）、1 個 failed | 「已移動 3 張到 sorted/藝術」，提到 `.opagent-trash/`；沒有「原檔沒有變動」；「2 個重名已加後綴、1 個相同已略過、1 個失敗」 | C | #48 |
| ORG-UI-063 | 部分完成：只算真的寫入的張數，並說還有幾個沒處理 | 計畫 partially_applied，1 個完成、2 個 planned | 「已複製 1 張到 sorted/藝術」與「還有 2 個檔案沒有處理」 | C | #48 |
| ORG-UI-064 | 復原先問：說清楚會移除幾個複製出的檔案、原檔不受影響；取消不送出，焦點回到「復原」 | 計畫 applied（2 個複製）；按「復原」→ 取消；再按「復原」→ Esc | 對話框「復原這次整理？」寫「將移除這次複製出的 2 個檔案，原檔不受影響」；焦點先在「取消」，Tab 留在對話框內；取消或 Esc 都關閉對話框、焦點回到「復原」，沒有呼叫 undo | C | #48 |
| ORG-UI-065 | 復原確認（移動）：說會把幾個檔案放回原位；按「確定復原」才送出一次 | 計畫 applied：2 個移動完成、1 個 skipped；按「復原」→「確定復原」 | 對話框寫「將把 2 個檔案放回原位」，沒有「原檔不受影響」；undo 只以這個計畫呼叫一次，對話框關閉 | C | #48 |
| ORG-UI-066 | 復原後：寫出移除了幾個複製出的檔案、原檔沒有變動，並可再整理一次；狀態不重複寫兩次 | 計畫 undone（2 個複製已復原），undo_progress complete 2／2 | 「已移除 2 個複製出的檔案，原檔沒有變動」；「再整理一次」連到 /organize；標題「已復原」，另外的計畫狀態標籤不出現 | C | #48 |
| ORG-UI-067 | 復原中：有「已復原／總數」的進度；移動的計畫復原後說放回了幾個 | 計畫 undoing（移動），undo_progress running 1／2；之後 undone（2 個移動） | progressbar aria-valuenow 1、aria-valuemax 2，「已復原 1／2 個檔案」；復原後「已把 2 個檔案放回原位」 | C | #48 |
| ORG-UI-068 | 完成動畫只在這一頁親眼看到完成時播放一次，並且只在沒有要求減少動態時 | 直接開啟已 applied 的計畫；計畫在這一頁由 applying 變成 applied；organize.css | 事後開啟：`data-celebrate=false`；在頁面上完成：`data-celebrate=true`；`[data-celebrate=true]` 的 animation 只寫在 `prefers-reduced-motion:no-preference` 區塊內 | C | #48 |
| ORG-UI-069 | 預覽載入中：第一批數字到之前是佔位骨架，不是「0 張樣本／自動採用 0」，也不重複說正在估算 | 預覽 running，progress 0／0，沒有樣本與估計 | 顯示「正在讀取資料夾」與 aria-hidden 的樣本骨架；沒有「0 張樣本」、樣本摘要、「正在估算全庫分布」與「全庫預估分布」 | C | #46 |
| ORG-UI-070 | 兩個按鈕被同一個原因擋住時，原因只寫一次，兩個按鈕都指向它 | 預覽 running 1／5（正在分析樣本） | 「預覽」與「建立整理計畫」都 aria-disabled；按鈕區只有一則 note「處理中…」，兩個按鈕的 aria-describedby 都指向它；按「建立整理計畫」不會建立 | C | #46 |
| ORG-UI-071 | 還沒有時間估計值時，不顯示沒有數字的「預估總時間 約」 | 預覽 ready，estimate.time.p50_s 為 0 | 全庫分布照常顯示；沒有預估總時間那一行 | C | #46 |
| ORG-UI-072 | 門檻滑桿收在預設收合的「進階」裡，仍可操作 | 預覽 ready，有 1 張樣本，p50_s 2；展開後把自動採用門檻調到 0.6 | 門檻區是預設收合的 `<details>`，摘要含「進階」，內有 2 個滑桿與「只影響樣本預覽」；調整後樣本摘要寫「待確認 0」；預估總時間為「預估總時間 約 …」 | C | #46 |
| ORG-UI-073 | 樣本的判定是一個不換行的標籤（稽核：「自動採／用」斷成兩行） | 預覽 ready，樣本 decision accepted；organize.css | 標籤文字「自動採用」，class 含 `org-chip`；`.org-chip` 設 `white-space: nowrap` | C | #46 |
| ORG-UI-074 | 計畫的資料夾依上層收合成群組：預設只列上層，寫出各有幾個資料夾與檔案，展開才列出月份 | 草稿計畫，20 個月份資料夾（2023 有 12 個、2024 有 8 個），各 1 個檔案；展開第一組 | 預設 2 個收合的原生 `<details>`，summary 為「sorted/2023 12 個資料夾 · 12 個檔案」「sorted/2024 8 個資料夾 · 8 個檔案」；展開後列出 12 個月份（第一個含 2023-01），看得到來源檔 `photos/trip/0.jpg`，summary 共 14 個 | C | #46 |
| ORG-UI-075 | 核准與復原的按鈕列貼在視窗底部，不必捲過整份清單；清單最後一列不被蓋住 | 草稿計畫，之後換成已套用的計畫；organize.css | `plan-actions` 帶 class `org-actionbar`，草稿時有「核准並開始」「捨棄計畫」，套用後有「復原」；`.org-actionbar` 為 `position: sticky; bottom: 0`，`.org-plan` 設 `padding-block-end` | C | #46 |
| ORG-UI-076 | 套用中的張數讀活動卡同一個來源（進行中的 operation）；不是這份計畫的套用不拿來用 | 套用中的 20 檔計畫，動作列尚未更新；進行中有 `output.apply` 18／20。另一次：動作列 1 個 done，進行中的套用為 5／7（總數不同）、19／20 但 plan_id 是別的計畫、scan 9／20 | 第一種寫「已完成 18／20 個檔案」，progressbar 的 `aria-valuenow` 為 18，以 `status=active` 查詢；第二種退回動作列的「已完成 1／20 個檔案」 | C | #46 |
| ORG-UI-077 | 核准、完成、復原之後焦點由頁面移到對應的標題，不留在 `<body>`；一開始就已完成的計畫不搶焦點 | 草稿計畫聚焦後按「核准並開始」→ 計畫變 applied → 按「復原」「確定復原」→ 計畫變 undone；另開一份已完成的計畫 | 焦點依序在 h1（`tabindex="-1"`）、「整理完成」標題、「已復原」標題；`.org-plan [tabindex="-1"]:focus` 設 `outline: none`；直接開啟已完成的計畫時焦點仍在 `<body>` | C | #46 |
| ORG-UI-078 | 選好資料夾後焦點到下一步的標題，不留在 `<body>`；標題不畫外框 | 在整理精靈選好來源並進入「依日期」；organize.css | 焦點在 h1「整理照片」，`tabindex="-1"`；`.org-workspace [tabindex="-1"]:focus` 設 `outline: none` | C | #46 |
| ORG-UI-079 | 依日期的「預覽」會建立計畫草稿並開啟計畫頁，按鈕下方先說清楚核准前不會動檔案；依內容的「預覽」只在這一頁看樣本，預覽前不說會建立計畫 | 依日期：按「預覽」。依內容：等「預覽」可用 | 依日期：提示含「建立計畫草稿並開啟計畫頁」「核准之前不會複製或移動任何檔案」，由按鈕的 `aria-describedby` 指到；按下後以 by-date 建立計畫並導向 `/plans/$planId`，不呼叫樣本預覽。依內容：沒有提示，「預覽」是主要動作，「建立整理計畫」是次要 | C | #46 |
| ORG-UI-080 | 樣本預覽成功後，主要動作是「建立整理計畫」，「重新預覽」退為次要；建立的計畫仍是待核准的草稿 | 依內容預覽回 ready（1 個樣本）；按「重新預覽」，再按「建立整理計畫」 | 「建立整理計畫」`data-primary=true` 且排在「重新預覽」（false）之前，沒有「預覽」按鈕；提示含「核准之前不會複製或移動任何檔案」；重新預覽使預覽被呼叫第 2 次；建立時以 by-content-12 與目的地 sorted 呼叫 | C | #46 |
| ORG-UI-081 | 資料夾選擇器的「選擇此資料夾」在目前路徑旁邊、統計與樣本縮圖之前，捲動時留在上方 | 選擇器進入 photos／trip（478 張）；FolderPicker.css | 預覽區的標頭含「photos / trip」與唯一的「選擇此資料夾」按鈕，按鈕在統計「478」之前；`.folder-preview-head` 為 `position: sticky; top: 0`；按下以 (`photos`, `trip`) 回呼 | C | #46 |
| ORG-UI-082 | 預覽載入中「處理中…」只寫一次，進度只有一行，標題列不因多一行原因而跳動；第一份進度回來前同一個位置寫「正在準備預覽…」 | 預覽回 running（進度 0／0）；另一次預覽請求尚未回應；organize.css | 「處理中…」只有 1 處，整頁只有 1 個 `role=status`，在 `org-status` 內；「重選來源」`aria-disabled`，`aria-describedby` 指向動作列的那一則說明，工具列沒有自己的 note；`.org-status` 設 `min-height`；尚未回應時 `org-status` 先是空的，送出後寫「正在準備預覽…」 | C | #46 |
| ORG-UI-083 | 計畫的每一列目的地有最多 6 張要放進去的照片縮圖：走縮圖 API、延後載入、固定大小、不被朗讀；張數仍寫在文字裡（UX 稽核 155） | 20 個月份資料夾的草稿；3 張 2 個資料夾的草稿；沒有 asset_id 的影片動作；organize.css | 群組列與資料夾列各有 `plan-thumbs`，src 為 `/api/v1/assets/{id}/media?variant=t256`，alt 為空、`loading="lazy"`、寬高相同、`aria-hidden`；列的文字不變；沒有 asset_id 時不畫；CSS 以 rem 固定寬高 | C | #46 |
| ORG-UI-084 | 完成摘要的每個上層資料夾旁有已寫入照片的縮圖；只有一個資料夾時縮圖在摘要句下方；沒寫入的不算 | 已套用：3 張寫入 2 個上層資料夾、1 張略過；已套用：2 張同一資料夾 | `done-folders` 每列文字不變並各有縮圖（只含 done 的動作）；單一資料夾時沒有 `done-folders`，摘要內有 2 張縮圖 | C | #46 |
| ORG-UI-085 | 完成畫面只有一個主要動作：web 是「試試搜尋」，桌面版是「在檔案總管開啟」；「復原」是次要；資料夾只在摘要列一次，逐檔清單收在「檔案明細」 | 已套用的 20 個月份計畫；web 與 `__OPA_PLATFORM__` 為 desktop；草稿計畫 | 按鈕列只有一個 `data-primary=true`；桌面版主要動作排第一並以 (輸出 root, "") 呼叫 revealInFileManager；`plan-files` 是預設收合的 details，內含 `plan-tree`；`done-folders` 只有一份；草稿沒有 `plan-files` | C | #46 |
| ORG-UI-086 | 計畫載入中與載入失敗都留在同一個頁框裡，有同一個 h1，內容到了標題不會跳 | 計畫請求尚未回應；之後回草稿；另一次請求失敗 | 載入中即有 narrow 頁框、h1「整理計畫」與「處理中…」；資料到達後是同一個頁框元素；失敗時 alert 在頁框內並有「重新檢查」 | C | #46 |
| ORG-UI-087 | 依日期按「預覽」後、計畫還在建立時，頁面仍有 h1「整理照片」，步驟列在標題下方，不往上跳 | 選資料夾、依日期、按預覽；job 回 running | 執行中的畫面頁框內有唯一的 h1「整理照片」，步驟列排在它之後 | C | #46 |
| ORG-UI-088 | 第 2 步右欄示範整理後的資料夾：標明是範例，依方式、輸出位置與類別名稱更新；不發任何請求 | 選資料夾；未選方式；依日期；子資料夾填 trips；依內容（preset 類別）；自訂類別「畢業典禮」且沒有可寫入的 root | 未選方式時只有一句提示；依日期為「sorted → 2024 → 2024-06」並有「範例」；輸出位置隨輸入變為 sorted/trips；依內容列出類別名稱而沒有月份；沒有輸出位置時根為「輸出資料夾」；createJob、createPreview 都沒被呼叫 | C | #46 |

---

## 11. SRCH — v0.1 基礎搜尋（05 §1.3–§1.4；RRF 與 planner 見 09b）

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| SRCH-TOK-001 | 正規化 | `ＣＡＴ`、`Ｃａｔ`、含 U+200B | 輸出 `cat`；零寬字元移除 | U | — |
| SRCH-TOK-002 | 簡繁互通 | 查詢「猫 海边」，caption「海邊的貓」 | OpenCC s2twp 後命中 | I | — |
| SRCH-TOK-003 | 自訂詞 | label alias「柴犬」、地名「新城鄉」加入 jieba | 各自為單一 token | U | — |
| SRCH-TOK-004 | CJK bigram 保底 | 「夕陽海灘」 | 產生 `§夕陽`、`§陽海`、`§海灘`（權重 D）；詞 AND 結果 < N 時降級為 bigram AND | U/I | — |
| SRCH-TOK-005 | 英文詞幹 | 查 `cats`，caption `a cat` | 命中 | I | — |
| SRCH-TOK-006 | canonical tag key | 「貓」「cat」「ねこ」 | 都映射 `animal.cat` 並命中權重 A | U | #44 |
| SRCH-TOK-007 | tokenizer golden | `fixtures/golden/tokenize.json` 100 句 | 輸出相同；`search_profile.fts.tokenizer` 記錄版本 | C | — |
| SRCH-TOK-010 | 同義詞也找說明（回歸，驗證第 1 輪） | 搜「海邊」；說明寫「沙灘上…」、沒有標籤 | 全文以 `(海邊 | 海灘 | 沙灘 | …)` 比對，找得到；只含一個詞的同義詞才加入 | U/I | — |
| SRCH-TOK-011 | 詞彙表涵蓋家庭相簿（回歸） | 小朋友、幼童、教室、積木、大象、畫畫 | 各自對到詞彙 id；每個寫法只屬於一個 id；單字詞不加進斷詞字典（以免拆開「海邊」這類詞） | U | — |
| SRCH-TOK-012 | 斷詞版本變了就重建文字索引（回歸） | 記錄的 `search_tokenizer` 是舊版 | 啟動時把每張照片排入索引並分批處理；之後搜得到新斷法的詞；版本寫回，只做一次 | I | — |
| SRCH-TOK-013 | 程度副詞不是概念（回歸，驗證第 23 輪） | 「小孩踢球很開心」「非常漂亮的夕陽」 | 很、非常不列為概念；開心、漂亮、夕陽仍是 | U | #— |
| SRCH-TOK-014 | 活動可以隱含場景（ADR-0032 補充） | 詞彙表的 `implies` | 只能由 activity／object 指向存在的 scene，不能連鎖；衝浪 → 海、海灘；衝浪板沒有 | U | #— |
| SRCH-TOK-015 | 數量詞不是概念（回歸，驗證第 42 輪） | 「一張有很多彩色方塊的圖」「好多隻貓」 | 一張、很多、好多、圖不列為概念 | U | #— |
| SRCH-TOK-016 | 數字與量詞不是概念（回歸，驗證第 43 輪） | 「好多隻貓」「三個小朋友」「兩隻狗在草地上」 | 隻、個、三、兩不列為概念；貓、小朋友、狗、草地仍是 | U | #— |
| SRCH-TOK-017 | 方位詞不是概念（回歸，驗證第 44 輪） | 「兩隻狗在草地上」「箱子裡的貓」「桌子旁邊的小朋友」 | 上、裡、旁邊不列為概念；狗、草地、箱子、貓、桌子、小朋友仍是 | U | #— |
| SRCH-TOK-018 | 叫「日落大道」的路不是夕陽（回歸，驗證第 50 輪） | 說明「路牌指示前往好萊塢與日落大道」；「海邊的日落」 | 前者斷成「日落大道」一個詞，搜「夕陽」不會找到；後者仍有「日落」；斷詞版本 @5 觸發重建索引 | U | #— |
| SRCH-TOK-019 | 只轉換繁體不會有的字（Big5 以外） | 「两个小孩很开心」；「剪彩、洗手台、家具、設備、文件、自行車」 | 前者轉成繁體；後者不變（整段轉換會改寫 45 / 2,197 則正確的說明） | U | #— |
| SRCH-TOK-020 | 上位詞包含它的類別（ADR-0032 補充） | 「車子」「汽車」「吃飯」 | 車子→object.vehicle，形式含公車、巴士、火車、捷運、腳踏車、汽車，不含飛機；標籤含五個 id；影像只問 vehicle；汽車只有 object.car；吃飯不展開到飯；includes 不串連、同一組 | U | #— |
| SRCH-TOK-021 | 英文同義詞用概念的英文名稱問影像模型（回歸，驗證第 69～70 輪：slide 29、遊樂場 14；吃 0） | slide、eat、lunch、午餐、鞦韆、吃、爬山、彈跳床、a puppy on the seaside、red car、trampoline | playground、eating、eating、eating、playground、eating、hiking、trampoline、a dog on the beach、red car、trampoline | U | #— |
| SRCH-TOK-022 | 查詢裡詞彙表認得的詞（找不到時的建議） | 爬山、山、海邊撿貝殼、長頸鹿 | [山]、[]、第一個是 海灘、[] | U | #— |
| SRCH-TOK-023 | 吃＋食物或不認識的詞就是那樣東西（回歸，驗證第 72 輪） | 吃蛋糕、吃冰淇淋、吃香蕉、eat cake、吃飯、在公園吃東西 | 蛋糕、冰淇淋、香蕉、cake、吃飯、在公園吃東西 | U | #— |
| SRCH-TOK-024 | 動詞後面接東西時就是那樣東西（回歸，驗證第 73 輪） | 去爬山、跳彈跳床、堆沙堡、搭飛機、看海、吃蛋糕、去、跳舞、坐車、公園放風箏、做蛋糕 | 爬山、彈跳床、沙堡、飛機、海、蛋糕、去、跳舞、車、公園 風箏、蛋糕（驗證第 74 輪：坐車、放、做） | U | #— |
| SRCH-TOK-025 | 一個概念不論用哪個名字都一樣（回歸，驗證第 77 輪：沙灘 4／海邊 6；球 51／足球 120） | 沙灘、海邊、長頸鹿、球、公園 | 字對備援 OR 各個名字；球的文字形式含 足球 踢球 籃球（text_forms，不是同義詞）；公園不含遊樂場（第 78 輪撤回）；籃球場、籃球架是運動場一個詞（第 78～79 輪） | U | #— |
| SRCH-TOK-026 | 聖誕帽是帽子（回歸，驗證第 82 輪） | 聖誕帽、帽子 | 聖誕帽一個詞、object.hat；影像問 hat | U | #— |
| SRCH-TOK-027 | 活動詞建議看得到它的東西（回歸，驗證第 92 輪：生日、露營沒有建議） | 生日、露營、帳篷 | 生日 → 蛋糕；露營是 activity.camping，建議帳篷；帳篷是 object.tent | U | #— |
| SRCH-TOK-028 | 常見家庭活動詞也問影像模型（回歸，驗證第 93 輪：煙火、泡泡、烤肉只剩問 AI） | 煙火、泡泡、烤肉、野餐、沙坑、洗澡、跳繩、夜市、雪人、恐龍 | 各自的英文名 | U | #— |
| SRCH-TOK-029 | 較長查詢裡的活動也給建議（回歸，驗證第 93 輪） | 生日派對 | 含蛋糕 | U | #— |
| SRCH-TOK-030 | 吃飯建議食物（回歸，驗證第 96 輪：吃飯、午餐、eat 只剩問 AI） | 吃飯、午餐、eat | 建議含食物 | U | #— |
| SRCH-TOK-031 | 吃飯透過標籤由食物、飯看到（ADR-0048 補充 7） | 吃飯、飯、食物 | 吃飯的標籤鍵含 food.meal、food.rice；字形不含飯；影像仍問 eating；不反向；seen_by 檢查 | U | #— |
| SRCH-TOK-032 | 食物都建議「食物」；火鍋、牛排是食物（回歸，驗證第 106 輪） | 冰淇淋、拉麵、蛋糕、火鍋、牛排 | 建議含食物；火鍋、牛排是自己的食物詞（第 107 輪修訂：當作食物同義詞時謊報 16 張） | U | #— |
| SRCH-TOK-033 | 字面寫在另一個詞裡、但無關的詞不建議：「拔河」是活動，標明與「河」無關（unrelated），建議「運動會」；「荷花」仍建議「花」、「爬山」仍建議「山」（回歸，驗證第 119 輪：拔河建議河，打開河邊照片） | 拔河、拔河比賽、荷花、爬山 | 沒有「河」、有「運動會」；花；山 | U | 11#98 |
| SRCH-TOK-034 | 單字詞不因「寫在裡面」而成為建議（ADR-0051；回歸，驗證第 120 輪） | 河馬、雪糕、雪碧、海苔、海盜船、山豬、雲霄飛車、熱氣球、鐵馬、熊貓、煙花、馬路、氣球 | 不建議河／馬／雪／海／山／車子／球／氣球／貓／花 | U | 11#98 |
| SRCH-TOK-035 | 單字詞單獨成詞、作輕動詞受詞、在方位詞前時建議；明確連結照舊 | 看海、騎馬、河邊、山上、「海 夕陽」、爬山、火車、海邊撿貝殼、堆雪人、雪人、生日派對、騎腳踏車 | 海、馬、河、山、海、山、車子、海、雪、雪（第一）；生日／蛋糕／氣球；腳踏車／車子 | U | 11#98 |
| SRCH-TOK-036 | `offered_by` 的字串建議該詞但不是它的名稱；每個字串至少兩個中文字且不是任何詞的名稱 | 荷花、櫻花 | 「花」；tag_key(荷花) 為 None | U | 11#98 |
| SRCH-TOK-037 | 單字規則後補回：圖書館 → 書、河堤 → 河（offered_by）；鐵馬是腳踏車的名稱；雪花冰是食物、不斷成雪花＋冰、不建議雪或花（回歸，驗證第 121 輪） | 圖書館、河堤、鐵馬、雪花冰 | 書、河、object.bicycle、food.shaved_ice 一個詞且建議食物 | U | 11#98 |
| SRCH-TOK-038 | 常見食物建議「食物」、水果建議「水果」、溪流與河口建議「河」（offered_by）；鳳梨酥不建議水果（回歸，驗證第 122 輪） | 牛肉麵、小籠包、滷肉飯…；西瓜、草莓…；溪流、河口 | 食物；水果；河 | U | 11#98 |
| SRCH-TOK-039 | 斷詞拆開的複合詞各段標為 bound；空白、填充詞、被拿掉的輕動詞或動詞＋受詞分開的不是（ADR-0052；回歸，驗證第 122 輪） | 蘿蔔糕、花生湯、鳳梨酥、海產店、草莓園、車輪餅、雞蛋糕、海綿寶寶；海邊夕陽、小孩玩沙、弟弟踢球、戴口罩的小女孩、媽媽抱寶寶、小孩在玩水、「海綿 寶寶」 | 前 8 個全部 bound；後 7 個都不是 | U | 11#98 |
| SRCH-TOK-040 | 鞦韆、蹺蹺板是各自的詞（scene.swing／scene.seesaw），遊樂場以 includes 包含並被它們建議；溜滑梯仍是遊樂場（ADR-0053；回歸，驗證第 123 輪：五輪都回傳 14 張溜滑梯） | 鞦韆、盪鞦韆、swing、蹺蹺板、seesaw | 各自的 id；遊樂場 includes；建議遊樂場 | U | 11#98 |
| SRCH-TOK-041 | 再補 15 種食物與鳳梨、藍莓；offered_by 寫在另一個更長的 offered_by 字串裡時讓給它（鳳梨酥只建議食物）（回歸，驗證第 123 輪） | 布丁、牛奶、餅乾…；鳳梨、藍莓；鳳梨酥 | 食物；水果；鳳梨酥沒有水果 | U | 11#98 |
| SRCH-TOK-042 | 同一個詞只建議一次，不論有幾條連結指向它（回歸，驗證第 124 輪：鞦韆既建議遊樂場又被它包含，遊樂場 chip 出現兩次） | 鞦韆、蹺蹺板、swing、火車、爬山… | 無重複；鞦韆 → [遊樂場] | U | 11#98 |
| SRCH-TOK-043 | 點心與早餐也建議「食物」（回歸，驗證第 124 輪：冰棒、豆漿、麻糬、蛋塔、鬆餅、仙草仍沒有下一步） | 冰棒、豆漿、麻糬、蛋塔、鬆餅、仙草、芋圓、包子…稀飯 | 食物 | U | 11#98 |
| SRCH-TOK-044 | 地點詞不在以它命名的東西裡找到（回歸，驗證第 128 輪：海邊 因標籤「沙灘鞋」的字對 沙灘 找到運動場，十輪未變） | 標籤 沙灘鞋 的運動場、海灘照、caption「背景是公園運動場」 | 海邊 只找到海灘；公園 與 park 同一組；標籤不產生字對（斷詞 @24） | I | 11#98 |
| SRCH-TOK-045 | 英文詞的字對退路用它的中文名（回歸，驗證第 128 輪：公園 3 張、park 2 張） | park、公園 | bigram_query 相同且非空 | U | 11#98 |
| SRCH-TOK-046 | 查詢前後的標點與符號不影響結果（回歸，驗證第 129 輪：「## swing」少了遊樂場建議、可能相關 16 → 126） | ## swing、「swing」、swing!!、#swing # | 與 swing 相同的張數與建議 | I | 11#98 |
| SRCH-TOK-047 | 只有標點的查詢什麼都不找、說要輸入字詞（回歸，驗證第 130 輪：「##」「!!!」「?」出現 158～200 張可能相關） | ##、!!!、?、「」、** | total 0、沒有 possible、no_words: true；「貓」沒有 no_words | I | 11#98 |
| SRCH-TOK-048 | 沙坑與彈跳床建議「遊樂場」，「跳床」是彈跳床的名稱（回歸，驗證第 134 輪：0 張且沒有下一步） | 沙坑、sandbox、彈跳床、trampoline、跳床 | related 都是 [遊樂場]；tag_key(跳床) = object.trampoline；斷詞版本 @25 | U | #98 |
| SRCH-TOK-049 | 煮飯建議「食物」（回歸，驗證第 144 輪：0 張且沒有下一步，食物有 16 張） | 煮飯、做菜、cooking | related 包含「食物」 | U | #98 |
| SRCH-TOK-050 | 跳房子是一個詞（遊戲），建議遊樂場，不建議建築（回歸，驗證第 146 輪：切成 跳＋房子 找到 32 張建築）；斷詞版本 @26 | 跳房子、hopscotch | tag_key activity.hopscotch；詞裡沒有「房子」；related 只有 [遊樂場] | U | #98 |
| SRCH-TOK-051 | 搜尋跳房子不會找到房子的照片，並建議遊樂場 | 6 張「街上的房子」、1 張遊樂場 | 0 張；建議第一個是遊樂場 | I | #98 |
| SRCH-TOK-052 | 煮麵建議「麵」：煮是作用在受詞上的動詞（回歸，驗證第 146～147 輪：0 張且沒有下一步） | 煮麵 | related 包含「麵」 | U | #98 |
| SRCH-IDX-010 | 以檔案時間定日期的照片可依日期搜尋（回歸，驗證第 45 輪） | 沒有拍攝時間、時間軸依檔案時間放在 2026-11 | 日期條件 2026-11 找得到；斷詞版本 @4 讓既有索引重建 | I | #— |
| SRCH-TOK-008 | tsquery 注入 | 查詢含 `& \| ! ( ) : * '` 與 `\` | 一律跳脫；不產生 SQL／tsquery 語法錯誤；Hypothesis 任意字串不拋例外 | P/S | — |
| SRCH-TOK-009 | 回歸：控制字元 | 查詢含 NUL、BEL 等控制字元 | 移除控制字元後照常搜尋，不回 500（MCP-TOOL 產生輸入時發現） | I | #62 |
| SRCH-FAC-001 | 關鍵字 + tag + 日期 | 2,000 張 fixture DB；`q=海邊`、`tags_all=[scene.beach]`、`taken_at 2025` | 結果與 SQL 參考查詢相同；facet 計數正確 | I | DoD 5.4 |
| SRCH-FAC-002 | 日期來源 | 含 `date_source=mtime` 的照片 | facet 計入並可用 `date_source` 篩選 | I | #40 |
| SRCH-FAC-003 | facet 同 pre-filter | 限定某資料夾範圍 | facet 計數只含範圍內；範圍外不可推知 | I/S | — |
| SRCH-FAC-004 | 分頁游標 | 第 2 頁游標被竄改 | 400（簽章驗證失敗）；正常游標在資料新增後不重複不遺漏 | I/S | — |
| SRCH-FAC-005 | 結果集合＝全部符合（ADR-0005，回歸） | 330 張含「beach」（> 每路 200） | `total`＝SQL 參考計數 330；facet 加總＝330；翻頁無重複無遺漏；全選 selection 計數＝330，批次標籤恰好套用 330 張 | I | #64、#91 |
| SRCH-FAC-006 | 篩選用的標籤也有名稱（回歸，驗證第 81 輪：晶片寫 activity.crafts） | tags_all activity.crafts | tag_names 含「手工」 | I | #— |
| SRCH-FAC-010 | 篩選與 chip 顯示名稱（回歸，驗證第 1 輪） | 標籤 facet 含 `people.child` 與自由標籤 | 顯示「小孩」，點選後篩選仍用 key；自由標籤顯示原字；結果縮圖只對以文搜圖找到的照片標「以文搜圖」（E2E-S-002），不標「文字」「tag」 | C | #— |
| SRCH-UI-010 | 頂部搜尋框跟著畫面（回歸，驗證第 1 輪） | 在 /search?q=大象，再換到人物頁 | 搜尋頁顯示「大象」；其他頁清空 | C | #— |
| SRCH-UI-011 | 點一下結果就打開照片（回歸，驗證第 2 輪） | 搜尋結果；已在選取中 | 單擊打開 Lightbox；已在選取時單擊是加選或取消 | E | #— |
| SRCH-UI-012 | 人名成為可移除的「人物」標籤（回歸，驗證第 14 輪 P0） | 搜尋「測試A」「測試A 足球」 | 後續搜尋帶 `persons_all`；標籤「人物：測試A」可移除，移除後條件也拿掉 | C | #78 |
| SRCH-UI-013 | 拿掉人物標籤時搜尋框同步（回歸，驗證第 15 輪） | 「測試A 足球」拿掉「人物：測試A」 | 搜尋框變成「足球」，結果是全部的足球照片 | C | #78 |
| SRCH-UI-014 | 結果被截斷時說清楚（回歸，驗證第 18 輪） | `total_capped` 為 true 的 250 張 | 顯示「250 張以上 · 依相關度排序」（第 25 輪起的用語，見 SRCH-UI-016）；沒截斷照常顯示張數 | C | #— |
| SRCH-UI-015 | 「以文搜圖」只標在只靠意思找到的照片（回歸，驗證第 22 輪） | matched_by 各種組合 | 只有影像或說明向量、沒有文字或標籤命中時才標 | C | #— |
| SRCH-UI-016 | 截斷時說還有更多（回歸，驗證第 25 輪） | `total_capped` 為 true 的 233 張 | 標題「233 張以上 · 依相關度排序」；捲到最後說「只列出最相關的 233 張，其餘照片相似度較低。」 | C | #— |
| SRCH-UI-017 | 標籤的移除按鈕念名稱（回歸，驗證第 25 輪） | 「只看開心」、標籤、人物標籤 | 無障礙名稱是「移除 只看開心」等，不是 mood.smile | C | #— |
| SRCH-UI-018 | 標題張數不含收起的照片（回歸，驗證第 38 輪） | 175 張，其中 11 張收起 | 「164 張 · 另有 11 張較不相關」，與問 AI 一致 | C | #— |
| SRCH-UI-019 | 分隔線不算收起的照片（回歸，驗證第 40 輪） | 175 張、11 張開心、10 張收起 | 「以下 154 張沒看出「開心」」 | C | #— |
| SRCH-UI-020 | 搜尋中顯示狀態與佔位格（回歸，驗證第 40 輪） | 第一次回應還沒到 | 「正在搜尋…」與 12 個佔位格（aria-busy）；減少動態時不閃動 | C | #— |
| SRCH-UI-021 | 移除日期標籤時搜尋框也拿掉那個日期（回歸，驗證第 49 輪） | 「去年 海邊」移除「去年」標籤 | 搜尋框變成「海邊」並重新搜尋；與人物標籤相同 | U | #— |
| SRCH-UI-022 | 搜尋結果的照片有名稱（回歸，驗證第 49 輪） | 有／沒有說明的照片 | 「說明，日期」或「照片，日期」；日期不明時寫「未知日期」 | U | #— |
| SRCH-UI-023 | 說明結尾的句號不會變成「。，」（回歸，驗證第 50 輪） | 說明「海邊的小孩。」 | 「海邊的小孩，2024-07-01」 | U | #— |
| SRCH-UI-024 | 收起的重複照片顯示「+N」並說出另有幾張（回歸，驗證第 52 輪） | 結果附 `duplicates: 9` | 照片角落「+9」；名稱結尾「另有 9 張相同的照片」 | U | #— |
| SRCH-UI-025 | 有詞被放寬時，標題說只符合其他條件（回歸，驗證第 54 輪：「小孩在玩水」說「561 張以上」） | `relaxed: [玩水]`、561 張以上 | 「沒有完全符合的照片 · 符合其他條件的有 561 張以上」 | U | #— |
| SRCH-UI-026 | 搜尋結果在頁面任何地方按 Esc 都取消選取（回歸，驗證第 55 輪：復原後 Esc 沒反應） | 選 2 張、★、復原、點頁面空白處、Esc | 焦點回到 ★；批次列消失；對話框與選單裡的 Esc 不受影響 | E | #— |
| SRCH-UI-027 | 「複製到資料夾」說原檔不動、焦點進出（回歸，驗證第 58 輪） | 選一張、按「複製到資料夾…」、Esc | 對話框寫「原檔不動」、焦點在對話框裡；Esc 後焦點回到按鈕 | E | #— |
| SRCH-UI-028 | 放寬後也沒有照片時不說「下面是…」（回歸，驗證第 66 輪） | 放寬「玩水」、0 張；12 張 | 「沒有照片拍到「玩水」。」；有照片時照舊 | U | #— |
| SRCH-UI-029 | 「可能相關」與張數分開（使用者決定 2026-11-12） | 0 張確定、2 張可能 | 「沒有確定符合的照片」；下面收起的「可能相關 2 張（不算在張數裡）」，點開兩張；照片在一般排版裡（回歸，驗證第 68 輪：全部疊成一張） | C | #— |
| SRCH-SEM-001 | 以文搜圖 | `fb:vectors(deterministic)`：查詢向量與 `img:semantic` 中「狗 + 海灘」最近 | top-5 含全部 3 張目標；nightly 真 SigLIP2 英文查詢 `a dog on the beach` 的 recall@10 ≥ 0.8（**待 M0 確認**） | I/N | #64 |
| SRCH-SEM-002 | Worker 離線降級 | 停止 worker | 文字搜尋照常；回應 `notice=degraded_search`；UI 顯示 | I | #64 |
| SRCH-SEM-003 | 索引進度 | 30,000 張中 12,300 有向量 | UI「已可搜尋 12,300 / 30,000 張」；`SEARCH_INDEX_INCOMPLETE` warning | I/E | DoD 5.4 |
| SRCH-SEM-004 | 過濾 + HNSW | 高選擇性 filter（剩 50 張）+ 向量查詢 k=24 | 回傳 min(24, 50) 筆（`iterative_scan` 或 pre-filter 策略），不因 HNSW 過濾而少回 | I | #64 |
| SRCH-SEM-005 | 語意 + facet | 向量查詢 + 日期 facet | 結果全部符合 facet | I | DoD 5.4 |
| SRCH-SEM-006 | review 修正後重索引 | 修正 tag 後 | 1 s 內（outbox）搜尋反映新 tag | I | #56 |
| SRCH-SEM-007 | 較不相關的相似照片收在最後（回歸，驗證第 26 輪） | 只靠圖像向量找到、比最高分低 0.06 以上的照片 | 排在最後；回應 `weak`（張數）與 `weak_from`；畫面先收起，「顯示較不相關的 N 張」才顯示；靠文字或標籤找到的不算 | I/C | #— |
| SRCH-SEM-007 | 空的 `degraded` 不顯示降級提示（回歸） | API 回傳 `degraded: []` 與 `["image_vector"]` | 只有後者顯示提示 | U | #24 |
| SRCH-SEM-008 | 跨頁時才收起較不相關的照片（回歸，驗證第 27 輪） | `weak_from` 186，已載入 100 張 | 不收起，照常「載入更多」；載到 186 張時按鈕顯示並載入下一頁；超過才在 186 處收起 | C | #— |
| SRCH-SEM-009 | 按一次就顯示全部較不相關的照片（回歸，驗證第 28 輪） | 按下「顯示較不相關的 27 張」，其中 14 張在下一頁 | 自動載入剩下的頁，直到全部顯示 | C | #— |
| SRCH-SEM-010 | 先列出的照片不算較不相關（回歸，驗證第 39 輪） | 表情詞把 11 張開心的照片排在前面 | 這 11 張不收起；只有「只被圖像模型找到」的才可能較不相關 | U | #— |

---

## 12. UI、VIEW、E2E — Viewer 與使用者旅程（04 §1、§8；10 §2–§5）

> E2E 在 **web build**（Playwright，Chromium + WebKit）與 **desktop build**（同一套 spec，以 mock `backend_info()` 跑在 Chromium；桌面真殼見 DESK）兩種 build 執行（08 §10 對 09 的需求 (6)）。後端為 all-in-one + FakeBackend + 錄製 HF 伺服器；圖庫為 `img:e2e`（300 張）。

### 12.1 旅程 A：Onboarding（04 §8.2、08 §8.1）

| ID | 標題 | 步驟 | 預期 | 層 | # |
|----|------|------|------|----|---|
| E2E-A-001 | 快樂路徑 | 全新 data dir → 歡迎「開始」→ 硬體一句話結論（`hw:rtx5070ti-win11`）→ 一個推薦組合（GB 與分鐘）→「開始」→ 下載進行中同時選資料夾 → 掃描拼貼牆出現 | 沒有帳號／Org／Workspace 畫面；SigLIP2 先完成後搜尋列可用；整段（FakeBackend、錄製伺服器限速）≤ 5 分鐘 | E | #13、#8、DoD 5.2 |
| E2E-A-002 | 驅動過舊不卡住 | `hw:nvidia-drv535` | 同時出現「開啟驅動下載頁」與「先用 Vulkan 繼續」；選後者可完成一次整理 | E | #28、DoD 5.2 |
| E2E-A-003 | 無 GPU | `hw:no-gpu-linux` | 推薦「快速模式」；明示預估時間 | E | #28 |
| E2E-A-004 | 離線安裝 | 錄製伺服器關閉 | `NET_UNREACHABLE` 卡片附鏡像／代理 CTA；「依日期」仍可完成 | E | #40 |
| E2E-A-005 | 授權免勾選 | 預設組合 | 只有一行「模型授權：Apache-2.0」，無勾選框 | E | #21、DoD 5.2 |

### 12.2 旅程 B：第一次分類到資料夾（dry-run → 核准 → undo）

| ID | 標題 | 步驟 | 預期 | 層 | # |
|----|------|------|------|----|---|
| E2E-B-001 | 依日期端到端 | 選資料夾 →「依日期」→ 預設輸出 → 預覽 → 核准 → 完成 → 復原 | 計畫摘要句正確；完成後輸出資料夾結構正確、原檔不變（測試以後端 fs 快照驗證）；undo 後輸出資料夾回到執行前 | E | #40、#47、DoD 5.3 |
| E2E-B-002 | 依內容 + 只改門檻 | 「依內容」→ 10 張預覽 → 拖動門檻滑桿 | 預覽 < 200 ms 更新；後端 FakeBackend 呼叫計數不增加；顯示全庫分布與總時間 | E/F | #46、DoD 5.3 |
| E2E-B-003 | 自訂類別 | 新增類別「貓咪」+ 描述 + 拖 3 張照片到類別卡 | 顯示全庫預估命中數；預覽中該類出現 | E | #42、DoD 5.3 |
| E2E-B-004 | 待確認與逃生門 | 有 12 張待確認 → 鍵盤處理 3 張 →「略過剩下的…」 | 9 張進「其他」；可繼續到計畫 | E | #49、DoD 5.3 |
| E2E-B-005 | 移動需二次確認 | 進階開啟「移動」→ 核准 | 出現二次確認對話框；未確認無法核准；> 10,000 move 時要求輸入確認字串（後端 fixture） | E | #48、DoD 5.3 |
| E2E-B-006 | 衝突自動處理 | 輸出資料夾預先放 2 個同名不同內容、1 個同內容 | 摘要顯示「2 個重名已加後綴、1 個相同已略過」；細節樹可展開 | E | #48、DoD 5.3 |
| E2E-B-007 | 完成畫面 | 完成 | 有「在檔案總管開啟」（desktop build）與「試試搜尋」；web build 不顯示前者 | E | DoD 5.3 |
| E2E-B-008 | 套用中取消 | apply 中按取消 | 計畫 `partially_applied`；「復原」可用且完成後還原 | E | #47 |
| E2E-B-009 | 外接硬碟離線 | Job 中把 fixture root 改名 | 來源顯示「離線」、Operation 等待原因 `SOURCE_OFFLINE`（不是失敗）；改回後自動繼續 | E/X | #53、DoD 5.3 |
| E2E-B-010 | 全鍵盤完成旅程 B | 不使用滑鼠完成 E2E-B-001 | 每一步可用 Tab／Enter／方向鍵完成 | A | #90 |
| E2E-B-011 | 回歸：復原時畫面的張數跟著磁碟走 | 依日期整理 20 張後復原，每個檔案間隔 0.3 秒 | 途中至少看到 3 個 0 與 20 之間的數字，且不多於磁碟上已移除的；結束後全部還原 | E | #48 |
| E2E-B-012 | 調過的門檻用在建立的計畫（ADR-0092） | 預覽後把「自動採用」拉到 1.00，再建立計畫 | 待確認的張數不少於預覽中待確認的樣本數 | E | #46 |
| E2E-B-013 | 整理執行中暫停再繼續（ADR-0093） | 依日期整理，複製幾個檔案後按「暫停」，等一會再按「繼續」 | 暫停時檔案數不再增加、狀態是「已暫停」；繼續後全部完成，沒有重複的檔案 | E | #48 |

### 12.3 搜尋、Lightbox、選取

| ID | 標題 | 步驟 | 預期 | 層 | # |
|----|------|------|------|----|---|
| E2E-S-001 | 關鍵字 + facet | 輸入「海邊」→ 加 tag chip → 選 2025 | 結果數與 API 一致；chips 可移除 | E | DoD 5.4 |
| E2E-S-002 | 以文搜圖 | 輸入英文描述 | 結果出現 `matched_by=image_vector` 標示 | E | #64、DoD 5.4 |
| E2E-S-003 | 建索引中 | 覆蓋率 41% | 橫幅「已可搜尋 X / Y 張」 | E | DoD 5.4 |
| E2E-L-001 | Lightbox 完整 | 點網格照片 → 縮放、平移 → ←/→ → filmstrip → `I` 資訊面板 | 先低解析再換高解析；前後預載（網路面板觀察）；資訊面板含 EXIF、AI 結果、模型名稱與 cascade 層 | E | #87、#88、#89、DoD 5.4 |
| E2E-L-002 | 就地修正 | Lightbox 改類別 | toast「已記錄修正」；下一次整理計畫使用修正值 | E | #56、DoD 5.4 |
| E2E-L-003 | 在檔案總管顯示 | desktop build（mock platform） | 呼叫 `platform.revealInFileManager(alias, rel)`；web build 隱藏按鈕 | E | #92 |
| DESK-062 | 桌面版提供「在檔案總管中顯示」（回歸，驗證第 27 輪） | root alias + 相對路徑 | 只解析到 root 內存在的檔案（`..`、絕對路徑、NUL、連結逃逸都拒絕）；殼注入 `revealInFileManager`，Windows 以 explorer /select 開啟 | U | #92 |
| DESK-063 | 檔案總管會選取那張照片（回歸，驗證第 28 輪） | canonicalize 後的 `\\?\C:\…`、`\\?\UNC\…` | 交給檔案總管前改成一般路徑 `C:\…`、`\\nas\…` | U | #92 |
| E2E-SEL-001 | ⌘A 選全部結果 | 搜尋結果 3,214 張（只渲染一部分）→ ⌘A | 批次列顯示「已選 3,214 張」；送出的 selection 為 query handle 而非 ID 清單 | E | #91、DoD 5.4 |
| E2E-SEL-002 | 批次動作 → 計畫 | Shift 範圍選 37 張 → 標籤、類別、「移到資料夾」 | 前兩者寫 review；後者產生 output plan 並導到核准頁 | E | #55、DoD 5.4 |

### 12.4 VIEW：元件與效能（Vitest／Playwright）

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| VIEW-001 | justified 排版 golden | 長寬比陣列 + 容器寬 1280／375 | 列斷點與 golden 相同；每列高度在 [0.8, 1.25]×目標內 | U | #85 |
| VIEW-002 | 排版在 Web Worker | 捲動 10 萬張 | 主執行緒無 > 50 ms long task（PerformanceObserver） | F | #85 |
| VIEW-003 | 無空白格 | 快速捲動並截圖 50 幀 | 沒有任何 tile 只有背景色（ThumbHash 先行；像素統計） | V/F | #87、DoD 5.4 |
| VIEW-004 | DOM 上限 | 4K 視窗、緊密模式 | tile 元素 ≤ 400 | U | #85 |
| VIEW-005 | scrubber | 拖到 2019-03 | < 100 ms 定位；`role="slider"`、`aria-valuetext="2019 年 3 月"` | E/A | #86、DoD 5.4 |
| VIEW-006 | 時間軸鍵盤 | PgUp／PgDn／Home／End／`G` | 行為符合 10 §2.3 | E | DoD 5.4 |
| VIEW-007 | 轉場降級 | 刪除 `document.startViewTransition`（模擬 WebKitGTK） | 改用 FLIP；功能不受影響 | E | #88 |
| VIEW-008 | 漸進載入順序 | Lightbox 開啟 | 請求順序 ThumbHash → t512 → p1024 →（縮放時）原圖／串流 | E | #87 |
| VIEW-009 | 時間軸 API | 10 萬張 DB | `timeline/buckets` < 50 ms；單 bucket（≤ 5,000）< 80 ms | F | #85 |
| VIEW-010 | 記憶體預算 | 10 萬張捲動 3 分鐘 + 開 Lightbox 20 次 | 已解碼影像估算 ≤ 512 MB（CDP heap + ImageBitmap 計數） | F | #85 |
| VIEW-011 | 資訊面板資料 | 某照片有 EXIF、AI 結果 | 欄位齊全；AI 欄位附模型與 `source`；無 GPS 時不顯示地點（不編造） | U | #89 |
| VIEW-012 | 不存在的 API 路徑不會回網頁（回歸） | web build 掛在 `/`；`/api/v1/nope`、多層路徑、`/worker-api/…`、`/mcp/…`；用戶端路由含有點的資料夾 | API 路徑回 404，內容不是 index.html；`/review/v1.2/abc` 仍回 index.html（Windows 上 StaticFiles 給的是 `api\\v1\\nope`，曾對每個未知路徑回 200 與 HTML） | I | Windows |
| VIEW-020 | 資訊面板只列目前的分析（回歸，驗證第 1 輪） | 同一張有 3 筆結果（不同模型或設定） | 只顯示最新一筆的類別與信心；較早的收在預設關閉的「之前的分析（2）」 | C | #— |
| VIEW-021 | 照片中的人物 | 已分群並命名；之後忽略此人 | `/assets/{id}` 帶 `people`；面板列出名字（未命名顯示「未命名」），點了開啟該人物；人臉功能關閉或被忽略時不列 | C/I | #78 |
| VIEW-022 | 縮圖尺寸依 tile 長邊與螢幕密度（回歸，驗證第 1 輪） | 180×200@1x、480×240@1x、200×200@2x、600×300@2x | t256、t512、t512、t512（網格最大 512，守 VIEW-010 記憶體） | U | #— |
| VIEW-023 | 月內依日期分段（回歸，驗證第 1 輪） | 同月兩天：2 張與 4 張 | 每天一個標題（例「11月7日 週五」），標題緊貼該天第一列，沒有一列混兩天；高度為最後一列底部 | U | #— |
| VIEW-024 | 檔案位置不重複、單張不顯示左右鍵（回歸，驗證第 2 輪） | 同一檔案經兩個巢狀來源各一筆位置；只有一張的檢視 | 路徑只列一次；只有一張時沒有 ‹ › | C | #— |
| VIEW-025 | 照片中的人物有臉（回歸，驗證第 2 輪） | 一張照片裡有一個已分群的人 | `/assets/{id}` 帶 `people_faces`（此照片中每人的 bbox）；面板的人物 chip 顯示臉部頭像與名字 | I/C | #78 |
| VIEW-026 | 在照片上標出人臉（回歸，驗證第 3 輪） | 4:3 照片置中在 1000×500 的舞台 | 框落在照片實際繪製的範圍內（等比例置中換算）；資訊面板開著、未縮放時顯示名字或「未命名」，點了到該人物 | U | #78 |
| VIEW-027 | 資料夾沒開人臉辨識時說明（回歸，驗證第 5 輪） | 人臉功能開著但只限其他資料夾 | `/assets/{id}` 的 `faces_state` 為 folder_off（開著的為 on，全關為 off）；資訊面板說明原因並連到人臉設定 | I/C | #78 |
| VIEW-028 | 有臉但沒有人物時說明原因（回歸，驗證第 6 輪） | 團體照的臉都太小或只出現一次 | `/assets/{id}` 的 `faces_found` 為 {total, small}（不屬於任何人物的臉）；資訊面板說明找到幾張臉、幾張太小、其餘的人出現次數不夠，還沒分成人物 | I/C | #78 |
| VIEW-029 | 不屬於任何人物的臉也框出來（回歸，驗證第 7 輪） | 團體照的臉都不屬於人物 | `/assets/{id}` 的 `unknown_faces` 列出 bbox 與 small；資訊面板開著時以虛線框標出，太小的用更淡的框；全都太小時說明不提「其餘的人」 | I/C | #78 |
| VIEW-030 | AI 結果的細節收合（回歸，驗證第 7 輪：像開發者畫面） | 資訊面板 | 一眼看到分類；信心、判斷依據、模型收在「判斷細節」 | C | #— |
| VIEW-031 | 臉的說明簡短（回歸，驗證第 9 輪：一長串灰字） | 照片有不屬於人物的臉 | 一行「N 張臉還沒分成人物 · 為什麼？」，展開才看原因 | C | #78 |
| VIEW-032 | 在照片上替還沒分組的臉命名（回歸，驗證第 11 輪） | 只出現一次的臉 | 資訊面板列出能辨識的臉（太小的不列）與「這是誰？」；`POST /faces/{id}/name` 用這個名字建立或併入人物並確認這張臉 | I/C | #78 |
| VIEW-033 | 命名列好用（回歸，驗證第 12 輪：擠在一起） | 3 張臉其中 1 張太小 | 一臉一列、「這是誰？」不折行、名字欄有提示文字；說另有幾張太小；滑過一列時照片上那張臉的框亮起 | C | #78 |
| VIEW-034 | 「這是誰？」先列 4 張（回歸，驗證第 13 輪） | 7 張可命名的臉 | 先列 4 列，「再顯示 3 張」展開 | C | #78 |
| VIEW-035 | 放大時換上 2048 預覽（回歸，驗證第 38 輪） | Lightbox 放大超過 1 倍 | 第一次要求時由 Worker 產生 p2048（API 不開原檔），之後從快取提供；畫面疊在 p1024 上 | I/C | #— |
| VIEW-036 | 一張照片只有一個預覽工作；失敗記住（安全審查） | 連續要求沒有 p2048 的照片；預覽失敗 | 只建立一個 worker 工作，其他要求等同一個；失敗後不再要求 | I | #— |
| VIEW-037 | 時間軸選取的規則（驗證第 50 輪） | Ctrl 點選、Shift 點選（往前與往後）、再點一次 | 切換一張；從上一張選的到這一張；錨點不在已載入的照片時只選這一張 | U | #— |
| VIEW-038 | 時間軸多選與批次（驗證第 50 輪：時間軸無法多選） | Ctrl 點一張、Shift 點第三張、選取中點一下、Space、★、Esc | 不開啟燈箱；已選 3 → 2 → 3 張；一次加入收藏 3 張；Esc 清除，之後點一下開啟 | E | #— |
| VIEW-039 | 燈箱幻燈片（驗證第 50 輪：沒有幻燈片） | 按「幻燈片」或空白鍵；等 4 秒；到最後一張；按 ← | 每 4 秒下一張；最後一張停住；手動切換就停止 | C | #— |
| VIEW-040 | 燈箱快捷鍵清單（驗證第 50 輪：沒有「?」） | 按「?」或按鈕；在清單裡按 Esc | 列出 ← → 空白鍵 F R I + − 0 Esc；Esc 只關清單，燈箱仍開著 | C | #— |
| VIEW-041 | 取消選取後焦點回到照片（回歸，驗證第 51 輪） | 選一張後按 Esc，或按「取消選取」 | 焦點回到那張照片，方向鍵仍可移動 | E | #— |
| VIEW-042 | Ctrl+A 選取整個圖庫的規則（驗證第 52 輪） | 全選後點一張、再點一次 | 全選時取消那張、張數為全部減去取消的；再點一次選回 | U | #— |
| VIEW-043 | 時間軸 Ctrl+A 與 Shift+方向鍵（回歸，驗證第 52 輪：Ctrl+A 反白整頁文字、Shift+方向鍵不延伸） | 30 張的圖庫：Ctrl+A、點一張、Esc；Ctrl 點一張後 Shift+→ 兩次 | 已選 30 → 29 張、頁面沒有反白；已選 3 張、焦點在第三張 | E | #— |
| VIEW-044 | 照片頁任何地方 Ctrl+A 都是全選；Shift+← 縮回（回歸，驗證第 53 輪） | 焦點在側欄時按 Ctrl+A；選 3 張後 Shift+← | 已選 30 張、沒有反白；已選 2 張、焦點在第二張、第三張未選 | E | #— |
| VIEW-045 | Shift 範圍從錨點算起（驗證第 54 輪） | 開始前已選 p1；錨點 p5，到 p7、p6、p4 | {p1,p5,p6,p7}、{p1,p5,p6}、{p1,p4,p5}；錨點不變 | U | #— |
| VIEW-046 | Shift 範圍越過起點往回；燈箱裡 Ctrl+A（回歸，驗證第 54 輪：[4,5,6] 而不是 [4,5]） | 選第 4 張，Shift+→、Shift+←、Shift+←；燈箱裡按 Ctrl+A | 已選 2 張（第 3、4 張），第 5 張未選；頁面沒有反白 | E | #— |
| VIEW-047 | 燈箱的 Delete 鍵（驗證第 61 輪：沒有快捷鍵） | 燈箱裡按 Delete；按 ? | 為這張照片建立移到垃圾桶的計畫（不直接移動）；快捷鍵清單有「Delete 移到垃圾桶」 | C | #— |
| VIEW-048 | 時間軸多選列的「複製到資料夾…」（回歸，驗證第 61～63 輪：只有搜尋有） | 選一張 → 複製到資料夾… → 建立計畫 | 對話框寫原檔不動；打開計畫頁、可核准 | E | #— |
| VIEW-049 | 窄視窗時側欄是抽屜（回歸，驗證第 83 輪：420 px 側欄不收、搜尋框成空白方塊） | 按「選單」；Esc；換頁 | 開；關；關。寬度 ≤ 720 px 時側欄收起、頂列只留選單、搜尋、問 AI、活動 | C | #— |
| VIEW-050 | 抽屜與鍵盤（回歸，驗證第 84 輪：關著的連結吃掉 12 次 Tab、焦點掉到 BODY、放寬視窗版面壞掉） | 開、Esc、點目前這頁、視窗變寬 | 焦點進第一個連結；回到「選單」；關；關。關著時連結不在 Tab 順序（visibility） | C | #— |
| VIEW-051 | 開著的抽屜留住焦點（回歸，驗證第 85 輪） | 在最後一個連結按 Tab；在第一個按 Shift+Tab | 回到第一個；到最後一個 | C | #— |
| VIEW-052 | 燈箱裡看一張照片的近似重複（回歸，驗證第 87 輪） | 有 2 張近似重複的照片 | 「另有 2 張近似重複」打開那一組；「返回全部照片」回到原處，焦點在燈箱，按鍵仍有效（第 88 輪） | C | #— |
| VIEW-053 | 在近似重複裡按 Esc 回到原本那張照片的位置（回歸，驗證第 88 輪：格子跳回第一張） | 打開一組、看第 2 張、Esc | onClose 帶原本那張照片的 id | C | #— |
| VIEW-054 | 視窗標題跟著頁面；換頁後焦點到頁面標題（回歸，驗證第 89 輪） | / → /explore | 「分類 — OpenPhotoAgent」；焦點在 h1；窄視窗的抽屜開著時是 role=dialog、aria-modal | C | #— |
| VIEW-055 | 近似重複群組裡的位置寫「近似重複 第 n 張」（驗證第 89 輪） | 打開一組 | 「近似重複 第 1 張，共 3 張」 | C | #— |
| VIEW-056 | 換頁時等新頁面的標題再移焦點；視窗標題用它的文字（回歸，驗證第 90 輪：焦點到將被移除的舊標題） | /explore → /search，舊 h1 稍後才被換掉 | 焦點在新 h1；「2026 的手工 — OpenPhotoAgent」 | C | #— |
| VIEW-057 | 重新整理後第一頁的標題稍後才畫出，也記得它；標題文字之後才變好，視窗標題跟著變（回歸，驗證第 91 輪：0/33） | 先掛 hook 再畫第一頁 h1；換頁；新 h1 文字更新 | 焦點在新 h1；視窗標題用更新後的文字 | C | #— |
| VIEW-058 | 到人物以外的頁面就忘了上次看的人（回歸，驗證第 94～95 輪：從側欄進人物，焦點到上次看的卡片） | /people/p1 → /explore | 記錄被清掉；回到牆時焦點到標題 | C | #— |
| VIEW-059 | 頁面自己把焦點放進內容時不被標題搶走；只換查詢的網址也更新視窗標題（回歸，驗證第 96 輪：回人物牆焦點被標題搶走；主題頁上一頁標題沒更新） | 回到人物牆，卡片先拿焦點；/search 只換查詢 | 焦點留在卡片；視窗標題跟著 h1 | C | #— |
| VIEW-060 | 沒有標題的頁面，視窗標題是頁面名稱；照片頁有隱藏的標題（回歸，驗證第 104 輪：回到照片標題還是相簿） | /albums → /，舊 h1 移除 | 「照片 — OpenPhotoAgent」 | C | #— |

### 12.4.1 EMPTY：共用的空狀態（UX 稽核 152；Vitest）

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| EMPTY-001 | 共用的空狀態：一個 48 px 圖示、一行標題、一句說明、最多一個主要動作與一個次要連結；圖示不被朗讀 | `EmptyState`，帶 icon、title、body、action、secondary | svg 寬 48 且 aria-hidden；標題是 h2；有說明文字；恰好 2 個按鈕，各按一次各呼叫自己的處理函式一次 | C | #— |
| EMPTY-002 | 沒有說明與動作時只有圖示和標題；附帶的內容排在下面 | `EmptyState` 只給 icon、title，children 為一段文字 | 沒有按鈕；只有一個段落，且是最後一個子元素 | C | #— |
| EMPTY-003 | 沒有待確認的照片時用共用的空狀態：說明這裡會出現什麼，並可回到整理 | 待確認頁，job j1 沒有待確認項目 | h1「待確認」；空狀態標題「沒有待確認的照片」，說明含「等你確認分類」；按「回到整理」前往該工作的計畫頁 /plans/p1 | C | #— |
| EMPTY-004 | 沒有重複照片時用共用的空狀態，不列出全選與清理計畫 | 重複照片頁，沒有任何群組 | 空狀態標題「沒有找到重複照片」，說明含「幾乎相同」；沒有核取方塊與「產生清理計畫」按鈕 | C | #— |
| EMPTY-005 | 還沒有影片索引時不顯示日期與畫面篩選，除非網址已帶篩選條件 | 影片頁，索引為空：只有一個資料夾；有兩個資料夾；網址帶 from=2025-01-01 | 空狀態「準備你的第一個影片索引」（48 px 圖示）；一個資料夾時沒有日期欄、「搜尋相似畫面」與下拉選單；兩個資料夾時只有選擇要建立索引的資料夾那一個下拉選單；網址帶篩選時日期欄與「搜尋相似畫面」都顯示 | C | #— |
| EMPTY-006 | 沒有符合的影片時用共用的空狀態；有索引的影片保留全部篩選 | 影片頁，q=xyz 查無結果；之後為有結果的清單 | 空狀態標題「沒有符合的影片」，說明含「試試較短的關鍵字」，有「清除搜尋與篩選」按鈕；有影片時日期欄與 2 個下拉選單都在 | C | #— |
| EMPTY-007 | 還沒有影片索引時沒有篩選列：有多個資料夾時，在建立索引的卡片裡選「要建立索引的資料夾」；已有索引時資料夾仍是篩選條件（UX 稽核 153） | 影片頁，2 個來源、沒有索引的影片；選第二個來源；之後為已有索引的清單 | 沒有 `.film-filters`；卡片 `.film-setup` 內有看得見標籤的下拉選單，沒有「所有資料夾」選項、預設未選，未選前不估算；選擇後導向 `/videos?source=s2`，卡片寫出「42 部影片」；已有索引時沒有這個選單，篩選列有下拉選單 | C | #— |
| EMPTY-008 | 相簿頁還沒有任何收藏或相簿：共用的空狀態（圖示、標題、一句說明、一個主要動作），不是虛線框（UX 稽核 155） | 相簿清單只有 0 張的收藏；另一次有 2 張 | `albums-empty` 內是 `empty-state`：h2「還沒有收藏或相簿」、原說明文字、48 px 圖示、一個按鈕「到照片挑選」導向 `/`；清單隱藏；有照片時沒有空狀態 | C | #— |
| EMPTY-009 | 沒有任何照片帶位置時，地圖頁顯示共用的空狀態並說明照片怎麼會有位置，不是一張空的世界地圖 | `/map/points` 回 0 個點、20 張沒有位置；另一次回 1 個點 | h2「還沒有照片帶有位置」，說明提到 GPS，地圖區塊 hidden，空狀態上方不再另寫「沒有位置：20 張」（第 156-8 輪改：原為仍寫那一行，見 EMPTY-016），不提供下載街道圖；圖庫有照片（20 張都沒有位置）時是一句「這 20 張照片的檔案裡都沒有 GPS 位置…」、沒有按鈕（第 156-7 輪改：原為一個「匯入照片」按鈕，空圖庫才有，見 EMPTY-015）；有點時是地圖、載入中不閃空狀態 | C | #— |
| EMPTY-010 | 環境檢查每一項都通過時有一張「一切正常」的摘要卡並寫出通過幾項；有問題時問題排最前；沒有結果時不宣稱正常 | doctor 回 18 項 ok；回 3 項 ok、1 項 fail、1 項 warn；沒有 Worker | `doctor-all-good` 內 h2「一切正常」與「18 項檢查都通過」，逐項清單在卡片內預設展開（第 156-7 輪改：原為收合，見 DOC-027）；有問題時沒有摘要卡，順序為需處理、注意、正常；沒有結果時沒有摘要卡 | C | #— |
| SHELL-001 | 每個路由的頁面都畫在共用的頁框裡，寬度只有兩種，標題用同一個元件（UX 稽核 153：14 個路由的 h1 有 12 種左緣、3 種字級） | 讀 `router.tsx` 的所有 path，對照測試內的路由表；讀各頁元件原始碼 | router 的 path 集合等於路由表加上 `/welcome`（首次使用流程，全螢幕）；每個頁面元件的每個 `<PageShell>` 都帶表上的 `width`（格狀頁 wide、表單與閱讀頁 narrow），且有 `<PageTitle>`；router 不再替頁面包 `max-w-`／`mx-auto` | C | #— |
| SHELL-002 | 頁面不自訂標題字級，也不自訂頁寬 | 掃描 `src/features`、`src/components` 的 tsx 與所有 css | 除了 PageShell、開機失敗、找不到頁面、登入與首次使用，其他檔案沒有 `<h1>`；`<PageTitle>` 不帶 className，`<PageShell>` 不帶 `max-w-`、`mx-auto`、`p-*`；除共用規則外，沒有 CSS 規則對 h1 或 `.page-title` 設 font-size、font-weight、line-height、letter-spacing | C | #— |
| SHELL-003 | 頁框只定義一次：同一個左右留白、同一個上緣、一個 narrow 寬度、一個標題字級 | 讀 `styles.css` 與各功能的 css | `:where(.page-shell)` 的 padding 為 `var(--page-top) var(--inset) var(--inset)`；narrow 的 max-width 為 `--page-narrow` 加兩側留白（第 156-8 輪改：原為置中，現在與寬版同一個左緣，見 SHELL-021）；`.page-title` 為 clamp(22px, 2vw, 30px)／650／1.28、min-height 40px；`--page-narrow` 與 `--page-top` 各只定義一次；只有照片頁（內部自行捲動）把頁框 padding 設為 0，改由工具列用同一組變數 | C | #— |
| SHELL-004 | PageShell 保留頁面自己的元素、地標與事件；PageTitle 是可接收焦點的 h1 | 以 `as="article"`、aria-labelledby、className 繪製 narrow 頁框與帶 ref、tabIndex 的標題；再繪製預設的 wide 頁框 | 元素是 ARTICLE，`data-page="narrow"`，class 為 `page-shell org-plan`；h1 class 為 `page-title`，ref 指向它且可 focus；預設元素是 SECTION，`data-page="wide"` | C | #— |
| SHELL-005 | 標題與它下面那一句說明的距離只定義一次：PageHeader 包住 PageTitle 與 PageLede，頁面不自己排（UX 稽核 155：4～16 px 不等） | 繪製 PageHeader；掃描所有 CSS；讀 OrganizeWizard.tsx、ImportPage.tsx | header class 為 `page-header`、說明為 `p.page-lede`；`.page-header { display: grid; gap: 4px; min-width: 0; }` 只出現一次；兩個頁面都使用 PageHeader，不再有 `header.space-y-1` | C | #— |
| SHELL-006 | 設定頁在 1440×900 不再多出 11 px 的捲動：區塊間距收緊，頁框的留白不動 | SettingsPage.tsx、features/system/settings.css | 頁面匯入 settings.css；`.studio-settings.page-shell { gap: 22px; }` | C | #— |
| MOTION-001 | 能不能動只問一個地方（lib/motion）：沒有 matchMedia 或要求減少動態時不動 | jsdom 無 matchMedia；再分別模擬 reduce 與 no-preference | `allowsMotion()` 依序為 false、false、true；`reducedMotion()` 只有 reduce 時為 true；時間常數 120／200／280 | U | #— |
| MOTION-002 | 離場保留：關閉後元素留到離場結束才卸載 | `usePresence(open, 180, after)`，手持計時器，open 由 true 變 false | 同一個元素仍在、`data-exiting`；排了一個 180 ms 計時；觸發後卸載 | C | #— |
| MOTION-003 | 減少動態時關閉立刻卸載 | 模擬 reduce，open 變 false | 元素立刻不在；沒有排任何計時 | C | #— |
| MOTION-004 | 離場途中再打開：取消卸載 | open true → false → true | 元素不換、不再標記離場；先前的計時已取消 | C | #— |
| MOTION-005 | 離場用 setTimeout 結束，不等 animationend | 假計時器，open 變 false | 179 ms 仍掛載，180 ms 卸載 | C | #— |
| MOTION-006 | 滾動數字不超過兩端，結束正好是真正的數字 | `countAt(10, 250, p)`，p 由 0 到 1 以上；反向；相等 | 整數、單調、p≥1 時等於目標 | U | #— |
| MOTION-007 | useCountUp：第一次顯示真正的數字，變了才滾動，停在真正的數字 | 假計時器，12 → 240，200 ms | 起始 12；100 ms 時介於兩者之間；結束為 240 | C | #— |
| MOTION-008 | 減少動態時數字直接換成新的 | 模擬 reduce，12 → 240 | 立刻是 240 | C | #— |
| MOTION-010 | 整理看板的資料夾與完成摘要同一種分法，照計畫順序落在各自的資料夾 | 5 個動作、兩個第一層資料夾 | 卡片依張數由大到小；`steps` 為每一步的卡片；進度 0 時全空、全部在等待 | U | #— |
| MOTION-011 | 各資料夾的數字總和永遠不超過真正的進度 | 進度 0～5；超出、負數、NaN | 總和等於進度；超出範圍時夾住 | U | #— |
| MOTION-012 | 飛行中的縮圖只來自這次真正前進的那幾步 | 進度 1 → 3；3 → 3 | 兩個飛行、各自的卡片與縮圖；沒有前進就沒有飛行 | U | #— |
| MOTION-013 | 暫停、等待或失敗時數字照實、沒有東西在飛 | `held` 為 true，進度 1 → 3 | 數字為進度 3 的數字；飛行為空 | U | #— |
| MOTION-014 | 復原是倒著放：數字往下，縮圖離開資料夾 | 進度 5 → 3 | 數字減少；飛行方向 out，最後進去的最先出來 | U | #— |
| MOTION-015 | 一次前進很多步時最多 6 個在飛，平均取樣 | 10,000 個動作，進度 0 → 9000 | 6 個飛行、互不相同、散布整段；上限可調 | U | #— |
| MOTION-016 | 資料夾很多時只畫 8 張卡，其餘合成一張；不落在資料夾的動作不算進卡片 | 30 個動作 12 個資料夾；含丟垃圾桶、已知失敗與略過；沒有照片的動作 | 8 張卡加一張「其餘」；垃圾桶、失敗、略過不進任何卡；影片以無縮圖的方塊飛 | U | #— |
| MOTION-020 | 看板：每個目的資料夾一張卡，數字照進度，完成才打勾 | `RunBoard` 進度 0 → 4 | 卡片文字為「資料夾＋N 張」；完成的卡 `data-done`；卡內縮圖只有已到的；沒有第二條進度條、沒有 live region | C | #— |
| MOTION-021 | 進度前進時最多 6 張縮圖在飛，飛完移除 | 允許動態，40 個動作，進度 0 → 30，手持計時器 | 開啟時不重播；6 個 `.org-fly`，aria-hidden、在自己的卡片裡；計時觸發後移除 | C | #— |
| MOTION-022 | 暫停或等待時看板停住並寫出原因 | 允許動態，進度 1 → 3 且 held 並帶原因；之後繼續到 4 | 沒有飛行；數字為真；`data-held`；原因文字可見；繼續後再飛 | C | #— |
| MOTION-023 | 減少動態（或無法判斷）時沒有飛行，數字與打勾正確 | jsdom 無 matchMedia，進度 0 → 5 | 沒有 `.org-fly`、沒有計時；數字與 `data-done` 正確 | C | #— |
| MOTION-024 | 10,000 個檔案、30 個資料夾的看板不到 120 個元素 | 允許動態，進度 0 → 9000 | 9 張卡（第 9 張為「還有 22 個資料夾」）；飛行 ≤ 6；元素總數 < 120 | C | #— |
| MOTION-025 | 復原時卡片數字往下、縮圖往外 | 允許動態，進度 5 → 3 | 兩個飛行皆為 out；數字減少、不再打勾 | C | #— |
| MOTION-026 | 計畫頁套用中：看板的數字來自這次執行自己的進度 | `output.apply` 操作 3／5 | 看板為 2 張與 1 張；仍只有一條進度條；未標記停住 | C | #— |
| MOTION-027 | 計畫頁：執行暫停並等待時看板停住，寫出狀態與原因 | 操作 status=paused、waiting_reason=SOURCE_OFFLINE | `data-held`；文字含「已暫停、來源離線，重新接上後會自動繼續」；數字為真 | C | #— |
| MOTION-028 | 計畫頁復原中：看板從寫出的檔案往回數 | status=undoing，restored 2／5 | 看板為 2 張與 1 張 | C | #— |
| MOTION-029 | 看板的動態只在沒有要求減少動態時，只動 transform 與 opacity | 讀 organize.css | `.org-fly` 平常絕對定位、透明、不接滑鼠；keyframes 與 transition 都在 no-preference 區塊內且只含 transform／opacity | C | #— |
| MOTION-030 | 活動面板關閉：離場期間還在、inert，焦點立刻回到「活動」 | 允許動態，假計時器，open true → false | 面板仍在、`data-exiting`、inert；焦點在活動按鈕；200 ms 後卸載 | C | #— |
| MOTION-031 | 減少動態時活動面板立刻不見 | 模擬 reduce | 面板立刻卸載；焦點在活動按鈕 | C | #— |
| MOTION-032 | 問 AI 面板離場中：inert，Esc 不會再關一次 | `AskPanel closing` | `data-exiting`、inert；Esc 不呼叫 onClose；不在離場時 Esc 照常 | C | #— |
| MOTION-033 | 收起的橫幅先收合高度再卸載 | `Collapse` open true → false；再以 reduce 重做 | `data-exiting`、inert，200 ms 後卸載；reduce 時立刻卸載 | C | #— |
| MOTION-034 | 提示訊息在消失前 200 ms 開始離場，消失時間不變 | `Toast`，假計時器 | 2800 ms 時 `data-exiting`；3000 ms 呼叫 onDone 一次；reduce 時沒有離場階段 | C | #— |
| MOTION-035 | 關閉燈箱：縮圖還在畫面上時照片縮回縮圖 | 模擬 startViewTransition，縮圖在視窗內 | 舞台與縮圖先後取得同一個 view-transition-name；結束後清掉 | C | #— |
| MOTION-036 | 關閉燈箱：縮圖不在畫面上時整個淡出；減少動態或無 API 時直接關閉 | 縮圖在視窗外、沒有縮圖、reduce、沒有 startViewTransition | 不借名字仍走轉場；reduce 與無 API 時直接執行更新 | C | #— |
| MOTION-037 | 關閉燈箱不攔方向鍵 | 關閉後送出 ArrowRight | 事件沒有被 preventDefault | C | #— |
| MOTION-038 | 換頁時主要區域淡入 120 ms | `useRouteFade`，路徑不變、改變、reduce | 第一頁與同一頁不動；換頁呼叫一次 `animate`（只有 opacity、沒有 fill）；reduce 時不呼叫 | C | #— |
| MOTION-039 | 復原確認對話框淡出期間不接操作，焦點立刻回到「復原」 | 允許動態，計畫頁按「復原」再按「先不要」 | 對話框 `data-exiting`、inert 後卸載；焦點在「復原」；沒有送出復原 | C | #— |
| MOTION-040 | 查詢還沒回來時搜尋框標記忙碌；佔位格帶閱讀順序的序號 | `SearchBar` 與一個進行中的 `["search", …]` 查詢；`SearchSkeleton` | 進行中 `data-busy`，回來後與背景重抓時沒有；18 格的 `--i` 為 0～17 | C | #— |
| MOTION-041 | 換了查詢：剛才的照片在原格淡出 | `SearchSkeleton ghost`；無 ghost | 前幾格內有 aria-hidden 的舊縮圖；沒有 ghost 時沒有 img；頁面只在允許動態時傳入 | C | #— |
| MOTION-042 | 時間與緩動只定義一次，這一輪的規則都用它們 | 讀 styles.css、studio.css、organize.css | 三個時間與三條曲線各定義一次；motion pass 區塊內寫死的時間只有錯開步距與掃光週期 | C | #— |
| MOTION-043 | 這一輪的 keyframes、animation、transition 都在 no-preference 區塊內 | 讀 studio.css、organize.css，去掉 no-preference 區塊後檢查 | 九個 keyframes 名稱都不在剩下的樣式裡；`[data-exiting]`、`.collapse`、`.lb-more` 在區塊外沒有動態 | C | #— |
| MOTION-044 | 離場中的東西不擋操作 | 讀 studio.css | `[data-exiting] { pointer-events: none; }` 在區塊外；舊照片平常 `display: none`；顯影層與掃光不接滑鼠 | C | #— |
| MOTION-045 | 按鈕按下縮到 .98，零權重；面板、對話框、顯影各有節奏 | 讀 studio.css 的 motion pass 區塊 | `:where(…)` 的 press 規則；panel-out、dialog-in、tile-develop、佔位格延遲與頁面收回邊距的規則 | C | #— |
| MOTION-046 | 延後載入的頁面：程式到了就直接畫 | `lazyPage` 載入後算繪；載入失敗一次 | 第一次 commit 就有內容，不經過 Suspense fallback；程式只抓一次；失敗後下次再試，loader 不拒絕 | C | #— |
| MOTION-047 | 回歸：換到還沒載入的頁面時舊頁面留著，新頁面畫出時才淡入一次 | 真的 TanStack Router，第二頁的 loader 等程式 | 等待中舊頁面完整、沒有空白 fallback、沒有淡入；程式到後只淡入一次，那時新標題已在 | C | #— |
| MOTION-048 | 每個延後載入的路由都由 loader 等程式 | 讀 `router.routesById` | 除了首頁與搜尋頁（有自己的佔位畫面），每個路由都有 loader | C | #— |
| MOTION-049 | 閒置後才預取其他頁面的程式 | `warmWhenIdle` 與假的計時器、閒置回呼 | 4 秒內不抓；之後每次閒置抓一頁；失敗不影響下一頁 | C | #— |
| MOTION-050 | 補播的每一格（`catchUp`） | (shown, done, total, elapsed, moving) | 文字永遠是完成數；看板單調走到完成數，三步，900 ms 結束；沒落後或減少動態時直接結束；復原倒著走；數字夾在範圍內 | C | #— |
| MOTION-051 | 回歸：看板停在 0／N 時執行已完成 → 先補播再換摘要 | 計畫頁 applying（0／5）→ applied | 立刻有「整理完成」與「已完成 5／5 個檔案」，看板補到滿且有縮圖在飛，900 ms 內換成摘要；標題同一個元素 | C | #— |
| MOTION-052 | 減少動態或打開時已完成：不補播 | reduce；或直接開啟已完成的計畫 | 直接是摘要，沒有看板 | C | #— |
| MOTION-053 | 復原結束時也補播 | undoing（0／5）→ undone | 立刻寫「已復原 5／5 個檔案」，資料夾清空後才換成復原結果 | C | #— |
| MOTION-054 | 回歸：view transition 的覆蓋層不接滑鼠 | 讀 studio.css 的 motion pass 區塊 | `::view-transition` 與其 group／image-pair／old／new 都是 `pointer-events: none` | C | #— |
| MOTION-055 | 側板以 transform 滑入，頁面讓出的空間一步到位 | 讀 studio.css | `panel-in` 只動 transform 與 opacity；`.page` 的 margin-right 用 step-end，側板開著時 step-start；沒有以緩動改變寬度或邊距的規則 | C | #— |
| VIEW-109 | 回歸：焦點在資訊面板裡按 i 關面板，焦點回到燈箱 | Ctrl+I → 聚焦面板內的按鈕 → i | 面板關閉，`document.activeElement` 是燈箱；→ 換到下一張 | C | #— |
| VIEW-110 | 焦點落在 body 時燈箱仍處理按鍵 | 焦點移到 body 後按 →、Esc | 換張、關閉都有效，焦點被帶回燈箱；燈箱內的按鍵只處理一次；另一個 modal 開著時不搶 | C | #— |
| VIEW-111 | 手機上「那年今日」一行提示對齊 | 讀 photo-desk.css | compact 的標題、年份與照片 `grid-area: auto; align-self: center`，寫在單張卡片規則之後 | C | #— |
| VIEW-112 | 重複照片工具列不折成兩行 | 一組重複照片 | 工具列可換列；「全選」與「N 組」各自 `whitespace-nowrap shrink-0` | C | #— |
| VIEW-113 | 模型頁下載按鈕不超出卡片 | 讀 models.css 的 550 px 容器規則 | `.model-summary` 佔滿一列且可縮；按鈕 `max-width: 100%` | C | #— |
| VIEW-114 | 觸控時縮圖大小、「稍後」、「了解並設定」可按範圍 ≥ 44 px | 讀 photo-desk.css 的 coarse 區塊 | 三者 `position: relative`，`::after` 高 `max(100%, 44px)`；畫出的尺寸不變 | C | #— |
| ACT-UI-030 | 回歸：等你核准的計畫只列在「需要你」 | recent 含 `plan_status: "draft"` 的列 | 「最近完成」沒有它；整個抽屜只有一個可聚焦的列；只有它時沒有「最近完成」；伺服器沒給 `plan_status` 的舊列仍留在「最近完成」（ACT-026） | C | #— |
| ACT-UI-031 | 「需要你」標題與卡片的間距 | 讀 studio.css 與 class | 標題 `margin-bottom` ≥ 8 px，區塊不用 `space-y-1` | C | #— |
| SRCH-UI-082 | 回歸：找不到時「用原句找相似畫面」與其他下一步同一列 | 搜尋 0 筆、單人模式 | `empty-next` 緊接在空狀態之後，含該按鈕、問 AI 與瀏覽；置中的 flex 列，不在寬度查詢內；有結果時沒有這一列 | C | #— |
| SRCH-UI-083 | 搜尋框焦點外框跟著圓角、文字有留白 | 讀 studio.css | 輸入框平常就有 `padding-inline: 8px; border-radius: 8px`；focus 規則只畫 2 px 的 `--focus-ring`，不改圓角與留白 | C | #— |
| DOC-025 | 環境檢查一切正常時摘要卡是主角 | 7 項檢查全部 ok | 卡片緊接在標題後；寫出檢查了哪些方面、時間與計數；「重新檢查」在卡片裡且整頁只有一個，按下會重新檢查；清單預設展開（第 156-7 輪改：原為收合）。有問題時按鈕仍在標題旁 | C | #— |
| ASK-UI-074 | 問 AI 與活動用同一個關閉按鈕 | 算繪兩個側板 | 都是 `panel-close icon-button` 的 × 圖示，名稱分別是「關閉問 AI」「關閉活動」；標題都是 h2；問 AI 仍是 complementary | C | #— |
| ORG-UI-089 | 回歸：整理各步驟標題下都有同一句說明 | 第 1 步 → 選資料夾 → 依日期預覽（建立中） | 三個畫面的 `page-header` 結構相同（標題列＋說明），步驟列在其後；標題列 `min-height: 2.5rem` | C | #— |
| ORG-UI-090 | 步驟列是所選方式真正的步驟 | 還沒選、依內容、依日期、依日期建立計畫中 | 每種情況都是三步（第 156-7 輪改：原為依日期只有兩步，見 ORG-UI-095）；依日期建立計畫時第 3 步為目前步驟 | C | #— |
| MOTION-056 | 看圖模式開關時根頁面不參與 view transition | 讀 styles.css；開啟與關閉 | `:root[data-photo-flight] { view-transition-name: none; }`；轉場中根元素帶 `data-photo-flight`，結束後移除，頁面在動畫期間仍接得到點擊 | C | #— |
| MOTION-057 | 關閉路徑的選擇 | reduced、無原生支援、縮圖在不在畫面上 | `closePath` 依序回 cut／fade／shrink：減少動態或不支援時直接切換，縮圖不在畫面上只淡出 | C | #— |
| MOTION-058 | 開啟看圖時根頁面也不參與 | 開啟轉場進行中與結束後 | root 帶 `data-photo-flight`（燈箱自己淡入），轉場結束後標記移除 | C | #— |
| MOTION-059 | 回歸：「找到 N 張」第一次出現就是真正的數字 | 允許動態，搜尋回 20 張 | 第一個畫面就是 20，不從 0 往上滾；答案還在畫面上而數字改變時才滾動 | C | #— |
| MOTION-060 | 補播結束後看板與摘要交疊淡入淡出 | 執行在看板落後時完成 | 摘要出現時留一份 aria-hidden、inert 的看板影像在同一格淡出（--motion-base），摘要淡入；之後移除；只在 no-preference | C | #— |
| ASK-UI-075 | 回歸：「問這張」輸入框只有一圈焦點框 | 讀 styles.css | input 自己不畫 outline，外框以 `:has(input:focus-visible)` 畫一圈 | C | #— |
| ASK-UI-076 | 計數下方的張數不自相矛盾 | 共 36 張，清單 33 張 | 「下面是 33 張，另外 3 張和它們幾乎一樣，收在一起」 | C | #64 |
| SRCH-UI-084 | 搜尋網址參數的驗證 | `searchParams` 收到各種值 | year 只接受四位數；tag 與 tags 只接受合法的 key，去重，最多 12 個；其餘丟棄 | C | #— |
| SRCH-UI-085 | 加上與拿掉 facet 的網址 | `withFacet`／`withoutFacet` | 第一個 tag 進 `tag`，其餘進 `tags`（逗號）；年份進 `year`；拿掉後不留空參數 | C | #— |
| SRCH-UI-086 | 點 facet 會改網址 | 搜尋結果點一個 tag | 導向 `/search` 並帶上該 facet，重新整理或分享後篩選還在 | C | #— |
| SRCH-UI-087 | 帶著篩選的網址重新載入 | 以 `?q=&tag=&tags=&year=` 開啟，planner 回覆後 | 網址的年份與標籤仍是 chip 與搜尋條件，不被規劃結果蓋掉 | C | #— |
| SRCH-UI-088 | 上一頁／下一頁改了網址的篩選 | 網址的 facet 改變 | chip 與搜尋條件跟著網址；按 chip 的 × 導向不含該 facet 的網址 | C | #— |
| SRCH-UI-089 | 移除 chip 的 × 有固定大小 | 讀 class 與 studio.css | × 用 `chip-remove`（24 px 圓），觸控時命中區 44 px | C | #— |
| SRCH-UI-090 | 回歸：以文搜圖無法使用時不提供參考照片 | planner 降級 | `isDegraded` 時不畫「用原句找相似畫面」 | C | #— |
| EMPTY-011 | 圖庫是空的時搜尋頁的空狀態 | 索引 total 0 | 顯示「還沒有照片」與匯入的動作，不顯示「試試其他說法」 | C | #— |
| EMPTY-012 | 沒有條件時的無結果文案 | 無 chip、0 筆 | 用 `search.noneBodyPlain`，不叫使用者「拿掉篩選」 | C | #— |
| EMPTY-013 | 圖庫是空的時整理頁的空狀態 | 沒有來源 | EmptyState 導向 `/import`，不是只有一個標題 | C | #— |
| ORG-UI-091 | 「圖庫以外的資料夾」不重複標題 | 展開 details | FolderPicker 以 `labelledBy` 指向 summary，沒有第二個「或選其他資料夾」 | C | #— |
| ORG-UI-092 | 回歸：等待的那一疊空了不畫「0」 | 看板 at 等於總數 | pile 帶 `data-empty`、沒有數字，`visibility:hidden` 保留位置 | C | #— |
| ORG-UI-093 | 回歸：補播時標題區不跳動 | 執行在看板落後時完成 | 「套用中」與「整理完成」都在 `org-run-head`（同高）、區塊間距相同；狀態列的位置以 aria-hidden 的一行保留，內容是「已完成」（第 156-8 輪改：原為空行，見 ORG-UI-096），補播結束後也留著（第 156-7 輪改：原為補播結束即移除，見 ORG-UI-094） | C | #— |
| EXPLORE-012 | 分類頁說「N 張照片」 | 已載入部分結果 | 文案為 `explore.shown`／`explore.selectShown`，不出現「已載入」 | C | #— |
| DOC-026 | 通過的檢查是兩欄的名稱與結果 | 全部通過 | `ul.doctor-passed` 兩欄，每列有名稱與「正常」；檢查時間不換行 | C | #— |
| SHELL-007 | 可展開的列同一個樣子 | 讀 studio.css | `summary` 不畫瀏覽器的三角形，前面是會轉的箭頭；轉動只在 no-preference | C | #— |
| SHELL-008 | 核取方塊全站一個樣子 | 讀 studio.css 與各頁 | 18 px、強調色、看得到的焦點外框；沒有頁面另外給 16 px | C | #— |
| SHELL-009 | fieldset 的標題不騎在邊框上 | 讀 studio.css | legend 是框內第一行（整列寬、下方留白），框線與內距一致 | C | #— |
| SHELL-010 | 頁首說明一律是 PageLede | 掃描各頁原始碼 | 沒有頁面在 `</PageTitle>` 後直接接 `<p>` 當說明 | C | #— |
| SHELL-011 | 區塊標題只有一個尺寸 | 讀 studio.css 與各頁 | `section-heading` 17 px；沒有 class 的 h2 也是它；各功能的 CSS 不再自訂 h2 字級 | C | #— |
| SHELL-012 | 按鈕只有三種高度 | 讀所有樣式表 | `--control-sm/md/lg` 為 32／36／44 px，定義一次；樣式表不再寫其他按鈕高度（第 156-7 輪：模型頁 40 px 的兩個例外移除） | C | #— |
| SHELL-013 | Button 的三種大小 | `size` sm／md／lg | class 為 `btn btn-<size>`，沒寫就是 md | C | #— |
| SHELL-014 | 圓角只用 token | 讀所有樣式表 | `border-radius` 只用 `--radius-photo/sm/md/lg`（4、6、10、16 px）或整圓 | C | #— |
| VIEW-115 | 觸控時的命中區 ≥ 44 px | 讀 studio.css 的 coarse 區塊 | 「今天先不看」、chip 的 ×、`touch-link` 等命中區至少 44 px，畫出來的大小不變；facet chip 本身 44 px 高（第 156-8 輪改：原為疊上去的命中區加上列的上下留白，被橫向捲動的列裁掉，見 SHELL-019） | C | #— |
| VIEW-116 | 數字與單位、時間不在中間斷行 | 模型頁 VRAM／RAM、活動的時間 | 各自包在 `whitespace-nowrap` 內（活動的時間由 `formatDate(…, "time")` 寫出，第 156-7 輪改） | C | #— |
| VIEW-117 | 圖庫與搜尋結果的縮圖同一個圓角 | 讀 studio.css 與 photo-desk.css | `--tile-radius` 定義一次（手機上改為 `--radius-photo`），兩邊都用它 | C | #— |
| IMP-042 | 回歸：日期範圍只在破折號換行 | 資料夾預覽，兩個不同日期 | 每個日期各自 `whitespace-nowrap`；`dd.folder-range` 14 px／500 | C | #— |
| ACT-UI-032 | 問 AI 與活動的標題列一致 | 兩個面板與 studio.css | 標題都是 `section-heading`；× 距上、右 18 px；標題下同一條分隔線；「活動」標題下 12 px | C | #— |
| VIEW-118 | 回歸：放大後的拖曳不靠舞台自己收到事件 | 放大後在舞台範圍內按下，事件落在 `<html>`、對話框或舞台；另按在工具列與舞台範圍外 | 前三者照片跟著移動（`translate(40px, 20px) scale(1.5)`）；按在控制項或範圍外不拖曳。開啟轉場中舞台不被 hit-test 時仍可拖曳 | C | #— |
| MCP-UI-007 | 回歸：連接頁清單的直接子元素都是 listitem | 載入中與載入後 | 「載入中」是 `li` 裡的 `role=status`，`ul` 沒有非 listitem 的直接子元素（axe list） | C | #— |
| MCP-UI-008 | 申請卡片與核准頁說清楚誰在請求、請求什麼 | 授權名稱與自稱名稱不同／相同；附註「已由使用者核准」；檔名含看不見的字元；復原的申請 | 標題列是授權名稱與編號；自稱的名稱另列並註明未經確認；附註在檔案清單之後，標明是 AI 助手寫的；檔名不含看不見的字元；復原的卡片、摘要與按鈕都說復原 | C | #— |
| VIEW-119 | 放大後拖曳不被瀏覽器的圖片拖曳搶走 | 燈箱放大到 1.5×，在舞台上按下、移動 200 px、放開；讀 styles.css | 舞台內每張 `img` 為 `draggable="false"`，`dragstart` 被擋下；按下時舞台 `setPointerCapture`、放開時釋放；照片移動整整 200 px；`.stage[data-zoomed]` 為 `touch-action: none`、`cursor: grab`，拖曳中 `grabbing`，未放大時不設游標 | C | #— |
| VIEW-120 | 拖曳有邊界 | 800×600 的舞台，1.5× 與 2.25×，拖 ±5000／9000 px；再縮回 1.5× | 位移停在 ±(舞台寬高 ×(倍率−1)÷2)：1.5× 為 ±200／±150，2.25× 為 ±500／±375；縮小後位移收回新的邊界內 | C | #— |
| VIEW-121 | 滾輪從燈箱出現那一刻就能縮放，以游標為中心 | 圖片尚未載入時在 `<html>` 上送出 wheel（游標在舞台中心右方 200 px）；再於舞台、舞台範圍外與按鈕上送出 | 第一個事件就放大到 1.15× 並被 `preventDefault`（非 passive 的 document 監聽）；游標下的點不動（位移 x −30）；舞台上只算一次；範圍外或控制項上不縮放也不攔截 | C | #— |
| VIEW-122 | 縮回 1× 時照片回到正中央 | 放大並拖離中心後，分別以雙擊、「縮小」按鈕、`-`、`0`、滾輪、雙指捏合縮回 | 每一種都是 `translate(0px, 0px) scale(1)`；捏合時倍率跟著兩指距離 | C | #— |
| SHELL-015 | 觸控時頁框裡每個控制項的可按範圍 ≥ 44 px | 讀 studio.css 的 `/* every control */` 區塊 | 在 `@layer base`：`.shell` 內的 button、summary、a、核取方塊與 radio 的 label 以 `::after` 取得 ≥ 44 px 高的可按範圍；只有圖示的按鈕寬也 ≥ 44 px；`p`／`dd`／`figcaption`／`.page-lede` 內的文字連結與 `a.text-link` 除外；資料夾列與 select 本身 44 px 高；規則只有一組 | C | #— |
| ACT-UI-033 | 活動列的「狀態 · 時間」不斷行 | 讀 ActivityCenter.tsx | 右側那一段的 span 帶 `whitespace-nowrap` | C | #— |
| ACT-UI-034 | 回歸：複製影片時進度卡說的是影片 | 影片複製；影片複製與掃描同時進行 | 「正在複製影片」；有其他工作時為一般標題 | C | #— |
| ACT-UI-035 | 等你核准的計畫寫出還有幾張待確認 | 還有 15 張 | 「需要你」那一列有「還有 15 張待確認」 | C | #99 |
| IMP-043 | 圖庫沒有資料夾時不顯示空的「已在圖庫的資料夾」 | `sources` 回空陣列；回一個資料夾 | 空的時候頁面只有 h1 與選資料夾的區塊，區塊名稱是「加入資料夾」（第 156-8 輪改：原為「或加入新的資料夾」，見 IMP-044）；有資料夾時標題照舊；答案回來前不先拿掉 | C | #— |
| EXPLORE-013 | 還沒有分析結果時是共用的空狀態 | 分類的 facets 為空 | h1 仍是「分類」；`EmptyState`（圖示、h2「還沒有分析結果」、一句說明）與一個畫成共用按鈕的「匯入照片」連結 | C | #— |
| EMPTY-014 | 圖庫是空的時候搜尋不說「以文搜圖暫時無法使用」 | 索引 total 0 且回應 degraded；另一次 total 20 | 空圖庫只有「圖庫裡還沒有照片」與匯入；有照片時照舊顯示降級說明 | C | #— |
| EMPTY-015 | 圖庫沒有任何照片時地圖才帶到匯入 | `/map/points` 回 0 個點、0 張沒有位置 | 空狀態有一個「匯入照片」按鈕導向 `/import` | C | #— |
| DOC-027 | 通過的檢查清單在一切正常時預設展開 | 4 項全 ok；2 項 ok 加 1 項 warn | 全部通過時 `details` 為 open 且列出 4 項；有問題時預設收合 | C | #— |
| SHELL-016 | 共用 Button 有沒有邊框都同高；功能頁不自己湊按鈕高度 | 讀 studio.css 與各頁原始碼 | `.btn { box-sizing: border-box; padding-block: 4px; }`、`a.btn` 為 inline-flex；features、components 與 router 裡畫成按鈕的 `button`／`a`／`Link`／`select` 沒有 `py-*` 或 `h-*`／`min-h-*`，除非帶 `btn` | C | #— |
| SHELL-017 | 下拉選單、文字欄位與按鈕同一組高度；radio 與核取方塊一致 | 讀所有樣式表 | select 與文字 input 的 `min-height` 為 `--control-md`（工具列與 `.control-sm` 為 `--control-sm`）；select 的邊框、圓角、底色、焦點外框只定義一次；功能頁的樣式表不再給欄位 26～48 px 的高度，也不給 select 上下留白；radio 18 px、強調色、焦點外框，沒有頁面另給 16 px | C | #— |
| ORG-UI-094 | 看板換成摘要時「整理完成」的標題不動 | 在計畫頁看著執行完成、補播結束；另直接打開已完成的計畫 | 補播結束後 `plan-status-hold` 仍在標題上方、標題仍是 `org-run-head`、標題所在區塊在頁面中的位置不變；直接打開時沒有那一列 | C | #— |
| MOTION-061 | 補播時卡片的張數從第一格就是最後的數字 | 看板停在 0／5 時執行完成；復原亦同 | 出現「整理完成」的同一格，卡片已寫「3 張」「2 張」，縮圖還沒到齊；復原補播的第一格即為「0 張」 | C | #— |
| MOTION-062 | 換查詢時留下的影片滑到新位置，新的依序出現 | 兩次結果有相同的影片；結果相同；視窗改寬；減少動態 | 相同的影片由原位置移動 ≤ 280 ms，不透明且在上層；新影片每張晚 24 ms；其餘三種都不移動 | C | #— |
| MOTION-063 | 同上，在真的瀏覽器 | 1 部 → 3 部；減少動態 | 原有的滑動、新的延遲 0 與 24 ms，沒有橫向捲動；減少動態時沒有滑動 | E | #— |
| MOTION-064 | 回歸：快速連打時不會整格空白 | 讀 videos.css | 新卡片由不透明度 ≥ 0.3 開始；標題不畫外框 | C | #— |
| MOTION-065 | 回歸：影片卡片不斜著穿過別的卡片 | 換查詢後，卡片換到同一列的別格、或換到另一列的別欄 | 前者照樣滑動；後者在新位置淡入（起始不透明度 ≥ 0.3），不移動 | C | #— |
| MOTION-066 | 搜尋結果上方的列數改變時，照片滑到新位置 | 佔位格與結果的高度差 60 px；先回答、篩選還沒上頁；之後又多一列；高度相同；減少動態；剛進頁的第一次結果 | 篩選到齊後由佔位格的位置移動一次，≤ 280 ms；之後的變動、高度相同、減少動態、第一次結果都不移動 | C | #— |
| MOTION-067 | 同上，在真的瀏覽器 | 這次的結果比上次多一列「試試」；減少動態 | 照片由佔位格的高度（誤差 ≤ 2 px）滑到新位置，只滑一次；減少動態時沒有滑動 | E | #— |
| MOTION-068 | 回歸：換查詢時，兩次都有的照片不重新進場 | 兩次結果大多相同；24 張全新；換列又換欄；減少動態 | 從原處滑到新位置或變亮；只有新的進場，延遲總和不超過 150 ms | C | #62 |
| MOTION-069 | 回歸：選取列不推動照片 | 選 1 張、2 張、Esc，在真的瀏覽器逐幀量 | 第一張照片的位置變動不超過 2 px | E | #62 |
| MOTION-070 | 同 068，在真的瀏覽器 | photo → art | 進場的照片不超過 2 張 | E | #62 |
| MOTION-071 | 進度條在兩次回報之間平滑前進 | 下載、整理等工作的進度條 | 以縮放過渡 280 ms，不重排版面；減少動態時沒有 | U | #62 |
| MOTION-072 | 複製對話框有退場 | 按 Esc | 淡出期間不能操作，之後移除 | C | #3 |
| MOTION-073 | 回歸：第一次打開照片不停住 | 游標移到照片上 | 點下去之前就開始載入看圖器 | E | #62 |
| MOTION-074 | 回歸：一載入就點第一張照片，頁面也不停住 | 載入後立刻按下，游標沒有先到照片上（觸控） | 最長影格 < 290 ms，看圖器打開 | E | #62 |
| MOTION-075 | 照片從真正的亮度開始移動 | 答案很快、已在快取、或等了很久 | 沒變暗過的不先壓暗；變暗到一半的從一半開始 | C | #62 |
| MOTION-076 | 同一個工作的進度條同一種動法 | 左下角卡片、計畫頁、活動面板 | 都用 transform 過渡，不改寬度 | C | #25 |
| SRCH-UI-091 | 年份在網址裡是 `year=2024` | `stringifySearch`／`parseSearch`（lib/searchUrl）與 `searchParams` | 四位數字的年份不加 JSON 引號；讀回仍是字串並通過驗證；舊的 `%222024%22` 照樣能讀；不是年份的值照路由器原本的寫法並被驗證丟掉；其他參數不變；router 使用這兩個函式 | U | #— |
| ORG-UI-095 | 步驟列在每個畫面、每種方式都是同樣三步 | 第一個畫面、選資料夾後、依日期／依內容來回切換、依日期按「預覽」 | 一直是「1 選照片、2 整理方式、3 輸出與預覽」；選方式時第 2 步為目前步驟；依日期建立計畫時第 3 步為目前步驟 | C | #— |
| I18N-012 | 日期只有幾種具名的寫法 | `formatDate`／`formatMonth`／`isoDay`（lib/dates），zh-TW 與 en，UTC | month「2024 年 12 月」、day「2024年12月19日」、weekday「12月19日週四」、dateTime 為 day 加 time（到分鐘）、time「上午04:30」；不是日期回空字串；`isoDay` 回 `2024-12-19` | U | #— |
| I18N-013 | 功能頁不再自己格式化日期 | 掃描 features、components、router 的原始碼 | 沒有 `toLocaleDateString`、`toLocaleTimeString`、`Intl.DateTimeFormat`，也沒有 `new Date(…).toLocaleString` | C | #— |
| VIEW-123 | 三個照片格線同一個間距與圓角 | 讀 studio.css、classification.css；`single`／`fitRow`／`justify` | `--tile-gap` 定義一次且等於 `TILE_GAP`（4 px）；搜尋與分類的格線用它，不再寫數字；分類的縮圖用 `--tile-radius`；圖庫排版的預設間距同為 `TILE_GAP` | C | #— |
| VIEW-124 | 縮圖大小的設定是全站的 | `TILE_TARGETS`、`timelineSize`、studio.css、`storedTileSize`／`applyTileSize` | 目標高度 240／180／120；`--tile-h` 隨 `:root[data-tile-size]` 改變；搜尋的欄寬為 `--tile-h`、分類為 `--tile-h × 4/3`；設定存在 `opa.photoDensity`、不合法的值視為標準；啟動時與圖庫的切換鈕都經過 `applyTileSize` | C | #— |
| VIEW-125 | 窄螢幕上稀疏月份的一列只寫一個月份範圍 | 390 px 寬、六個各 1 張的月份 | 每列兩個月；每列第一個月份畫出範圍（「2024 年 11–12 月」，aria-hidden），其餘不畫；每個月份仍有自己的 h2（sr-only，在 columnheader 內）與 `aria-label` | C | #— |
| VIEW-126 | 哪些列合併月份標題 | `mergedMonths(places, buckets, inner)` | 寬度 < 540 px、同列至少兩個月、每月 ≤ 2 張時合併；較寬、有月份超過 2 張、獨佔一列、沒有日期的照片都不合併 | U | #— |
| VIEW-127 | 月份範圍的寫法 | `formatMonthRange`，zh-TW 與 en | 同年「2024 年 10–12 月」／「October – December 2024」；跨年寫出兩端；順序不拘；同一個月只寫該月；格式不對回 null | U | #— |
| VIEW-128 | 舞台的 touch-action 一律 none，雙指從 1× 捏合 | 1× 時兩指 200 → 400 px，中點在中心右方 200 px | styles.css 的 `.lightbox .stage` 有 `touch-action: none`；縮放為 2×、位移 −200（中點下的內容不動）；沒有 `data-ease`、沒有換張 | C | #— |
| VIEW-129 | 1× 時單指左右滑動換張 | 觸控單指滑 −60、−40、+70、第一張再 +90；滑鼠拖曳；放大後單指 | 照片跟著手指（只有水平）；≥ 48 px 放開換到下一張／上一張，不到或沒有那一張就回到原位並帶 `data-ease`；滑鼠與放大時不換張 | C | #— |
| VIEW-130 | 1× 時單指下滑關閉 | 下滑 120 px、上滑 200 px、下滑 160 px（舞台高 600） | 照片跟著手指並縮小（最多 −30%）；不到 25% 回彈、不關閉；上滑不動；超過 25% 放開呼叫 onClose 一次 | C | #— |
| VIEW-131 | 平移的邊界是照片本身；完整照片載入後不畫佔位圖 | 3:4 直幅在 800×600 舞台放大 2×、再縮到 1.33×；t512 與 p1024 依序載入 | 邊界 ±50、±300；比舞台窄時水平維持置中；p1024 載入前舞台有模糊佔位圖，載入後 `background-image` 為空 | C | #— |
| VIEW-132 | 橫幅照片的平移邊界 | 2:1 照片放大 2× | 邊界 ±400、±100 | C | #— |
| VIEW-133 | 放大時方向鍵平移，PageDown／PageUp 換張 | 2× 時按 →、↓、Shift+←、Shift+↑、↑ 九次；PageDown、1× 的 →、PageUp | 一步是舞台的 10%（Shift 40%），不超出照片邊界，不換張；PageDown／PageUp 在任何倍率換張；1× 時方向鍵仍換張 | C | #— |
| VIEW-134 | 縮放比例讀得到；兩端的縮放按鈕說明原因 | 1×、按「放大」到 150% 與 800%、按 0 | `lightbox-zoom` 為 aria-live polite、等寬數字，1× 時是空的；「縮小」在 1×、「放大」在 800% 為 `aria-disabled`（不是 `disabled`）並以 `aria-describedby` 與 title 說明；淡出只在不減少動態時 | C | #— |
| VIEW-135 | 按鈕、鍵盤、雙擊的縮放有過渡，滾輪、捏合、拖曳沒有 | 依序按「放大」、滾輪、`+`、拖曳、雙擊 | 舞台的 `data-ease` 依序為有、無、有、無、有；`transition: transform 140ms` 只寫在 `prefers-reduced-motion: no-preference` 的區塊 | C | #— |
| VIEW-136 | 分類頁的縮圖用共用圓角 | 讀 classification.css | `.classify-photo`、`.explore-tile` 與其中的 img 都是 `--tile-radius`，不再有 `--radius-photo` | C | #— |
| IMP-044 | 空圖庫時選資料夾的區塊叫「加入資料夾」 | `sources` 回空陣列；回一個資料夾 | 空的時候標題是「加入資料夾」；已有資料夾時是「或加入新的資料夾」 | C | #— |
| EMPTY-016 | 空狀態出現時不另寫「沒有位置：N 張」 | `/map/points` 回 0 個點、0 張；回 1 個點、0 張沒有位置 | 兩種情況都沒有 `map-no-location`；只有地圖顯示且有照片沒位置時才寫 | C | #— |
| ORG-UI-096 | 整理完成後狀態那一列寫「已完成」 | 看板中執行完成；復原中完成 | `plan-status-hold` 的文字為「已完成」／「已復原」，樣式與原本的狀態列相同，aria-hidden（標題已說過） | C | #— |
| ORG-UI-097 | 回歸：重播已完成的執行時，來源那一疊不寫還剩幾張 | 看板以 `truth` 重播（at=2、truth=5） | `.org-run-pile` 仍有縮圖，文字為空；「已完成 N／N」旁不會出現較小的數字 | C | #— |
| ORG-UI-098 | 全部失敗的計畫也說明結果（回歸） | 計畫狀態 `failed`，2 項失敗 | 顯示失敗張數，沒有「復原」按鈕（沒有寫入任何檔案） | C | #— |
| ORG-UI-099 | 回歸：預覽與待確認頁說同一個類別 | 拿不準的樣本，建議寵物 64% | 「建議：寵物 64%」，不寫「其他 64%」 | C | #— |
| ORG-UI-100 | 回歸：建立計畫中寫得出進度（不變量 9） | 掃描剛開始、已讀 4,200 個檔案但沒有總數、分析 30／120 張 | 有經過時間；沒有總數時是移動的進度條，不寫 0%；「已讀取 4,200 個檔案」；「30／120 張」、25% 與剩餘時間 | C | #99、#28 |
| ORG-UI-101 | 回歸：建立計畫時不顯示原始代碼，也沒有空白的時間 | 分析 20／20 張、ETA 狀態 `unknown`、剛開始 0 秒 | 沒有「unknown」，沒有後面空白的「已經過」；寫「正在建立計畫…」而不是「分析中…」 | C | #99、#28 |
| ORG-UI-102 | 門檻滑桿用在這次的計畫（ADR-0092） | 圖庫門檻 0.92；沒有動過、動過、互相越過、改成依日期 | 滑桿從 0.92 開始；沒有動過或依日期時不送門檻；兩個門檻不會交叉，最低 0.55 | C | #46 |
| ORG-UI-103 | 計畫頁寫出用了哪些門檻 | 這次調整的、圖庫設定的、預設的 | 前兩者寫出兩個值與來源；預設的不寫 | C | #46 |
| ORG-UI-104 | 核准前說清楚沒回答的照片會去哪裡 | 草稿還有 1,200 張待確認 | 寫出張數與「其他」，並有「開始確認」的連結 | C | #44 |
| ORG-UI-105 | 整理執行中的暫停與繼續 | 執行中、已暫停、還沒有人接手 | 有「暫停」或「繼續」並說明與取消的差別；已暫停時寫出做到哪裡；沒有人接手或影片複製時沒有暫停 | C | #48 |
| ORG-UI-106 | 門檻讓樣本不問就進「其他」時直接說 | 調整後 1 張樣本從待確認變成「其他」 | 滑桿下方寫出張數 | C | #46 |
| ORG-UI-107 | 回歸：做到一半的計畫找得回來 | 還有 15 張沒回答；全部答完等核准；沒有計畫 | 整理頁與待確認頁列出計畫、張數與連結；沒有就不出現 | C | #44 |
| ORG-UI-108 | 回歸：暫停後沒有未填值的字串 | 自己按的暫停 | 沒有「{who}」，看板不再重複說已暫停 | C | #48 |
| ORG-UI-109 | 回歸：缺看圖模型時說得清楚並能下載 | 依內容、模型未下載；下載被拒 | 說出模型名稱與大小，有「下載（大小）」，「可用」旁寫「尚未下載」；被拒時說沒有開始並帶到模型頁；不出現 classify 或 {size} | C | #27、#48 |
| ORG-UI-110 | 回歸：同一資料夾還有一份整理 | 409 `JOB_CONFLICT_RUNNING` | 不露出工作代號，只有「打開那一份」，會到那份計畫 | C | #27 |
| ORG-UI-111 | 同 109，在真的瀏覽器 | 沒有模型 → 依內容 → 下載 | 下載完成後自己解鎖「預覽」 | E | #27 |
| ORG-UI-112 | 回歸：暫停中的整理列在整理頁 | 一份暫停、一份執行中 | 列出暫停的那份與做到哪裡，連到計畫；執行中的不列 | C | #48 |
| ORG-UI-113 | 自己停下的整理說出原因 | 磁碟滿了；磁碟沒接上 | 說出原因與「按繼續會接著做」，不說成自己按的暫停 | C | #48 |
| ORG-058 | 沒有整理成功的檔案可以重試 | 4 個檔案有 1 個被同名檔案擋住；排除後重試；再按一次；從外部呼叫 | 建立一份待核准的新計畫，只含失敗的；核准前不寫入；同一份草稿不重複建立；沒有 UI 標頭回 403 | I | #3 |
| ORG-UI-114 | 回歸：失敗與略過列出檔案、原因與處理方式 | 兩種原因加一個未知代碼；內容相同而略過 | 依原因分組，不露出代碼；相同的不列 | C | #3 |
| ORG-UI-115 | 重試帶到新的計畫 | 按「重試這 2 個檔案」 | 前往新計畫，不核准任何東西 | C | #3 |
| ORG-UI-116 | 回歸：另一個分頁決定後，計畫頁會跟上 | 已核准後按「捨棄計畫」 | 重新讀取並顯示結果，不露出 `{status}` | C | #3 |
| ORG-UI-117 | 同 ORG-058、ORG-UI-114、115，在真的瀏覽器 | `sorted` 下有名為 2023 的檔案 → 核准 → 移開 → 重試 → 核准 | 列出原因；重試前不寫入；第二份計畫完成 | E | #3 |
| ORG-UI-118 | 回歸：已重試的計畫帶到那一份 | 重試計畫已完成 | 有連結，沒有「重試」 | C | #3 |
| ORG-UI-119 | 沒有拍攝日期的照片在核准前說明 | 3 張中 2 張依檔案時間 | 「2 張沒有拍攝日期」 | C | #3 |
| ORG-UI-120 | 依內容分的計畫說明未確定分類的張數 | 1 張未確定 | 核准前寫出張數與去處 | C | #3 |
| ORG-UI-121 | 回歸：執行中略過的檔案不算進資料夾 | 處理 4 個，其中 2 個沒寫入；另一例多到沒有列名 | 文字說出沒寫入幾個；資料夾張數正確；不知道是哪幾個時不畫資料夾 | C | #3 |
| ORG-UI-122 | 回歸：整理頁的「略過，全部放到其他」先問 | 7 張待確認 | 先說會影響幾張；取消不送出；確認後才執行 | C | #44 |
| ORG-UI-123 | 回歸：移動原檔時頁首不說「原來的檔案不會動」 | 勾選移動；可寫入與唯讀來源 | 可寫入：說會移走；唯讀：只會複製，照舊 | C | #44 |
| SHELL-018 | 最後幾個不在高度級距上的控制項 | 讀 styles.css、organize.css | `.library-folder-action` 為 `--control-md`、上下留白 4 px，整理頁不再加上下留白；`.folder-row` 與 `.facet-chip` 為 `--control-sm` | C | #— |
| SHELL-019 | 觸控時篩選晶片與頂端搜尋框本身 44 px | 讀 studio.css 的 coarse 區塊 | `.facet-chip { min-height: var(--control-lg) }`；`.search-field input` 高度為 `--control-lg` | C | #— |
| SHELL-020 | 核取方塊、radio、下拉選單自己畫 | 讀 studio.css | `appearance: none`；勾、圓點、箭頭的顏色都來自 token；有停用的樣子；`forced-colors: active` 時回到 `appearance: auto` | C | #— |
| SHELL-021 | 窄版頁面與寬版頁面同一個左緣 | 讀所有樣式表 | narrow 的規則只有 max-width，沒有 margin；沒有任何規則把 `.page-shell` 置中 | C | #— |
| SRCH-UI-092 | 選了的篩選只出現一次，且不多一列 | 網址帶 `year=2024&tag=beach`，facets 含這兩個值 | 「篩選條件」清單是 `.facet-row` 的第一個子元素；2024 與 beach 不再出現在選項裡，其餘選項仍在；清單為空時 `display: none`；晶片與選項同高 | C | #— |
| VIEW-137 | 滑動中不另外畫模糊佔位圖 | 有 thumbhash 的照片；載入前與載入後各單指左滑 40 px、下滑 120 px 再放開 | 載入前舞台的佔位圖仍在；載入後滑動中 `backgroundImage` 為空，放開後恢復；靜止在 1× 時仍在（VIEW-008） | C | #— |
| VIEW-138 | 左右滑動時旁邊那一張跟著滑進來 | 3 張，開在第 2 張；左滑 60 px、右滑 40 px、放開；下滑 | `lightbox-neighbour` 的 `data-side` 為 next／prev、`--lb-shift` 為手指位移、縮圖是鄰張的 t512、`aria-hidden`、沒有 `data-variant`；放開、下滑與靜止時沒有；樣式為一個舞台寬再隔 16 px | C | #— |
| VIEW-139 | 下滑時背景跟著變淡 | 舞台高 600；下滑 75、150、400 px，回到 100 px 後放開；左滑 | `--lb-backdrop` 為 0.7、0.4、0.4，放開後移除且未關閉；左右滑動不設；回復的過渡只在不減少動態的區塊 | C | #— |
| VIEW-140 | 第一張與最後一張滑過頭有阻力 | 第 1 張右滑 90 px；最後一張左滑 120 px；放開 | 照片位移為 30 與 −40 px（三分之一），沒有鄰張；放開後回到 0 並帶 `data-ease`，不換張 | C | #— |
| VIEW-141 | 平移的餘裕只在照片比舞台小的那一軸 | 800×600 舞台；14:15 與 3:4 的照片放大到 1.5× 後拖到底 | 14:15（840 px 寬）為 ±20、±150，沒有多的 48 px；3:4（675 px 寬）為 ±48、±150 | C | #— |
| SRCH-UI-093 | 篩選晶片的名稱與張數分得開 | `Facet` 給 2024：10、2023：1234 | 按鈕的名稱為「2024，10 張」「2023，1,234 張」；張數在 `.chip-count.tnum`；`.facet-chip` 有 6 px 的 gap | C | #— |
| SRCH-UI-094 | 回歸：手機上的搜尋框夠寬 | 390 px 開啟搜尋結果；點搜尋框；按清除；Shift+Tab | 平時 ≥ 90 px；聚焦時 ≥ 240 px，按清除時不縮回；其他按鈕仍可用鍵盤到達，之後版面回復 | E | #— |
| SRCH-UI-095 | 回歸：手機上送出搜尋後收起鍵盤 | 觸控裝置輸入後送出 | 輸入框失去焦點，工具列回復 | E | #— |
| SRCH-UI-096 | 回歸：換一個查詢時格線不跳（原本桌機 44 px、手機 32 px） | 有結果後再搜尋另一個詞，回應延遲 400 ms；1280 與 390 px | 每一格畫面中，佔位格與結果的上緣相差 ≤ 2 px；佔位格從上一次結果的高度開始 | E | #— |
| SRCH-UI-098 | 地點標籤與說明（ADR-0095） | 「台南的貓」；同名的中山區 | 「地點：台南 ×」；說出依位置、依文字各幾張與沒有位置資訊的張數，0 的不提；移除時地名離開搜尋框 | C | #62 |
| SRCH-UI-099 | 改用文字搜尋 | 按下「改用文字「台南」搜尋」；重新整理 | 寫進網址，之後都以文字搜尋 | C | #62 |
| SRCH-UI-100 | 改了別的標籤，地點仍在條件裡 | 加上一個標籤 | 送出的條件含 `place` | C | #62 |
| SRCH-UI-101 | 不確定是不是地點 | 「淡水夕陽」 | 「只看在淡水拍的」；按下才套用 | C | #62 |
| SRCH-UI-102 | 沒有在那裡拍的照片 | 「京都的照片」有、沒有文字符合 | 說沒有位置在那裡的照片；有結果時說明是依文字找的 | C | #62 |
| SRCH-UI-103 | 用地點找照片的完整流程 | 東京、台北、巴黎、紐約各 5 張與 2 張沒有位置的照片；「台灣的照片」「韓國的照片」 | 找到 5 張；改用文字、重新整理、上一頁、移除標籤都一致；韓國說沒有照片而不是列出全部 | E | #62 |
| SRCH-UI-104 | 回歸：不丟掉條件，也不列出整個圖庫（審查） | 網址有年份與標籤時移除地點、改用文字；只有地點時移除；日期加地點 0 張 | 其他條件還在；回到照片頁；沒有「清除篩選條件」，說沒有符合其他條件的照片 | C | #62 |
| SRCH-UI-105 | 說明與選項的文字（審查） | 有別的字時；兩個地點 | 說沒有位置資訊的照片沒有列入；兩個按鈕，按下只留那一個 | C | #62 |
| SRCH-UI-106 | 狀態說明不含按鈕，焦點不掉（審查） | 按「改用文字」 | 按鈕在 `role=status` 之外、觸控時 44 px；焦點到標題 | C | #62 |
| SRCH-UI-107 | 選項按鈕與否定的說明（第二輪審查） | 網址帶年份；「台北和東京的貓」選台北；「不是在台北拍的」 | 按鈕還在、年份保留；「貓」還在；說還不能排除地點 | C | #62 |
| SRCH-UI-108 | 回歸：移除最後的日期條件 | 查詢只有「去年」 | 回到照片頁，不是空白查詢的整個圖庫 | C | #62 |
| SRCH-UI-109 | 手機上選取搜尋結果 | 按「選取照片」、點兩張、按「完成選取」、再點一張 | 選了 2 張；結束後點照片會打開 | E | #62 |
| SHELL-022 | 下拉選單的箭頭不被頁面樣式蓋掉 | 讀所有樣式表 | 選擇器指到 select 的規則都不用 `background`／`padding` 簡寫；`:dir(rtl)` 時箭頭在左邊 | C | #— |
| SHELL-023 | 觸控時五個控制項本身 44 px | 讀 studio.css 的 real sizes 區塊、FaceOptInCard、SettingsPage | 選單按鈕、清除搜尋、篩選條件的晶片與 ×、`.touch-row`（「了解並設定」「管理資料夾」）都以 `--control-lg` 為實際大小；區塊不在 layer 裡 | C | #— |
| SHELL-024 | 歡迎頁的按鈕在同一組高度上 | 讀 first-look.css | 主要動作與範例搜尋列 `--control-lg`、切換範例 `--control-md`、分類 `--control-sm`；沒有 px 的 min-height | C | #— |
| VIEW-142 | 滑動時旁邊那一張填滿舞台 | 3 張（第 3 張轉 90°），開在第 2 張；右滑 60 px，再左滑 60 px | 鄰張的 `<img>` 是 t512（不另外請求）；直立時沒有 transform，轉 90° 時為 `translate(-50%, -50%) rotate(90deg)` 且寬高對調；樣式 `.lightbox .stage .lb-neighbour img` 寬高 100%，沿用舞台的 `object-fit: contain` | C | #— |
| VIEW-143 | 放開後滑動帶到底才換張 | 可回報動態偏好的瀏覽器；800 px 寬的舞台，開在第 2 張；左滑 60 px 放開、右滑 70 px 放開、左滑 40 px 放開；另以減少動態重做 | 放開當下仍是原來那張，舞台帶 `data-settle`，照片位移 ∓816 px、鄰張 `--lb-shift` 同值；約 180 ms 後換張，鄰張消失、沒有 `data-dir`；不到門檻時兩張一起回去，鄰張留到結束；過渡 180 ms `--ease-out` 只在不減少動態的區塊；減少動態時放開就換、沒有 `data-settle` | C | #— |
| VIEW-144 | 滑動途中再滑一次不被吃掉 | 3 張，開在第 1 張；左滑 60 px 放開後立刻再按下、左滑 60 px 放開 | 第二次按下時前一次立即完成（第 2 張，沒有 `data-settle`）；之後到第 3 張，250 ms 後仍是第 3 張 | C | #— |
| VIEW-145 | 觸控螢幕不畫照片兩側的 ‹ › | 開啟燈箱；讀 styles.css | 「上一張」「下一張」帶 `lb-step`，按下仍換張；`@media (pointer: coarse)` 內 `.lightbox .stage > .lb-step { display: none; }`，別處不隱藏 | C | #— |
| VIEW-146 | 下滑時燈箱的工具列跟著淡出 | 舞台高 600；下滑 75、400 px，回到 100 px 後放開；左滑 | `--lb-pull` 為 0.5、1，放開後移除；左右滑動不設；`.lb-bar`、`.filmstrip`、`.lb-step`、`.lb-zoom-level` 的不透明度為 `1 − --lb-pull`；回復的過渡只在不減少動態的區塊 | C | #— |
| VIEW-147 | 下滑的甩動也關閉（10 §3.1 第 5 點的速度條件） | 舞台高 600；以事件的 timeStamp 模擬：400 ms 拖 100 px、40 ms 甩 40 px、下拉 140 px 後快速往回、甩 100 px 後停 340 ms 才放、70 ms 甩 100 px | 前四種不關閉；最後一種關閉（放開前 80 ms 的向下速度 > 0.5 px/ms 且位移 ≥ 60 px）；速度只讀事件的 timeStamp | C | #— |
| VIEW-148 | 左右滑動的門檻與甩動一致 | 25 ms 甩 40 px；45 ms 甩 60 px | 40 px 不換張；60 px 換到第 2 張，不關閉 | C | #— |
| VIEW-149 | 橫放的手機不畫縮圖列 | 讀 styles.css | `@media (max-height: 479px)` 內 `.lightbox` 的列為 `48px 1fr`、`.filmstrip` 為 `display: none`、提示訊息 `bottom: 16px`；不動 `.lb-bar`；位置在原本的規則之後 | C | #— |
| VIEW-150 | 回歸：燈箱關在同月份還沒畫出來的照片上 | 400 張的月份；開第 1 張，以 `focusAsset` 回到第 301 張 | 時間軸捲到那一列（scrollTop > 1000），那張的格子出現並取得焦點、`tabIndex` 為 0；之後不再要求影格 | C | #— |
| VIEW-151 | 那張照片在還沒掛上的月份 | 兩個月份，只掛第一個；`gridApi.at(405)` 讀過第二個月份後以 `focusAsset` 回到 b5 | 先 `scrollToIndex(1, { align: "start" })`，此時沒有格子；月份掛上後格子取得焦點 | C | #— |
| VIEW-152 | 格子一直沒出現時有上限 | 同上，但月份始終不掛上；再給一張不在時間軸裡的照片 | 59 個影格內焦點不變，約 60 個影格後焦點落在時間軸本身，不再要求影格；不認得的照片不捲動 | C | #— |
| VIEW-153 | 回歸：同一張照片上關第二次也會返回 | PhotosPage（PhotoGrid 與 Lightbox 為替身）：開啟、關在 p19、再開啟、再關在 p19 | 開啟時 `focusAsset` 清空，每次關閉都重新給 p19 | C | #— |
| VIEW-154 | 回歸：甩動速度看最後一次移動之前的 100 ms | Lightbox：130 px／80 ms 後停 50 ms 才放開；140 px／185 ms 越來越慢；只有兩個取樣 | 三者都關閉（門檻 0.4 px/ms，最後一次移動到放開不超過 60 ms） | C | #— |
| VIEW-155 | 甩動要大致垂直，慢拖與停住不算 | Lightbox：下 105 px 同時橫 80 px 的快滑；900 ms 拖 100 px；快滑後停 100 ms | 都不關閉，照片回到原位（|dy| > 1.5×|dx| 才算甩動） | C | #— |
| VIEW-156 | 拖曳中瀏覽器不自己捲動或甩動 | Lightbox：document 的 touchmove 監聽；手指按下、移動、放開前後各送一個 touchmove | 以 `passive: false` 註冊；拖曳中 `preventDefault`，之前與之後不攔；舞台 `touch-action: none` | C | #— |
| VIEW-157 | 橫放手機的燈箱工具列 | 樣式表與 `matchMedia`（`max-height: 479px` 成立） | 用窄版工具列；按鈕不換行；「資訊」只畫圖示、名稱仍在；觸控時 44 px | C | #— |
| VIEW-158 | 回到已畫出的照片時置中 | PhotoGrid：`focusAsset` 是已掛上的格子 | `focus({ preventScroll: true })` 後 `scrollIntoView({ block: "center" })` | C | #— |
| VIEW-159 | 回歸：人臉提示決定前時間軸不露出 | PhotosPage：人臉設定尚未回來，之後回來（未啟用、未略過） | 之前 `.desk-scroll` 有 `data-held`、沒有提示；之後提示出現且 `data-held` 移除 | C | #— |
| VIEW-160 | 人臉設定太慢時不等 | PhotosPage：人臉設定超過 300 ms 才回來 | 約 300 ms 後時間軸露出；之後到的提示這次不插入 | C | #— |
| VIEW-161 | 回歸：那年今日晚到時不推動照片 | PhotosPage：時間軸露出後那年今日才回來；另一次是快取裡已有資料 | 晚到：只有浮動按鈕「那年今日」（`aria-expanded=false`），按下才展開；已有資料：直接顯示 | C | #— |
| VIEW-162 | 橫幅與等待狀態的樣式 | `photo-desk.css` | `.desk-scroll[data-held]` 不可見但佔位；浮動按鈕 `position: absolute`，動態只在 no-preference；高度不到 480 px 時兩個橫幅與按鈕都不顯示 | C | #— |
| VIEW-163 | 回歸：橫放的手機上單張或精簡樣式的回憶也不顯示 | `photo-desk.css` 的 `max-height: 479px` 區塊 | `.on-this-day[data-single]`、`[data-compact]`、`[data-years]` 都是 `display: none` | C | #— |
| VIEW-164 | 回歸：收尾很慢的甩動也關閉 | 140 px、205 ms、最後 100 ms 為 0.28 px/ms；另一次 900 ms 拖 140 px | 前者關閉（整個手勢不超過 300 ms 時也看平均速度）；後者不關 | C | #— |
| VIEW-165 | 回歸：開啟照片的收尾只碰它開始時的頁面（CI 全過卻有一個未捕捉的錯誤） | 開啟後頁面拆掉，再過 700 ms | 不丟錯；記號與按鍵監聽都已移除 | C | #— |
| VIEW-170 | 回歸：同 165，頁面物件還在但方法已被拿掉（#24 合併後 `main` 的 CI） | 開啟後 `removeEventListener` 不存在，再過 700 ms | 不丟錯；之後的方向鍵不再被攔下 | C | #— |
| VIEW-171 | 回歸：晚到的「那年這個月」不蓋住月份標題 | 幾個月份共用一列（每月 1 張）；1280、1024、390 px；另一次是英文、有「找一個人」、1024 px | 按鈕底下沒有任何文字，也不和標題列的按鈕重疊；出現時照片的位置不變 | E | #90 |
| VIEW-166 | 跳到還沒載入的月份，載入後仍停在那個月（回歸，VIEW-006 在 CI 上偶發失敗的根因） | 按 G 跳到 2023 年 3 月，月份在跳轉之後才載入，高度與估計不同；之後使用者自己捲動 | 載入後時間軸仍是 2023 年 3 月，該月在畫面內；捲動後不再拉回 | E | DoD 5.4 |
| VIEW-167 | 回歸：在搜尋結果頁接著打下一個詞，焦點留在搜尋框（手機鍵盤原本會收起） | 按清除；送出後繼續打字；送出後不再打字；各等 1.5 秒 | 前兩種焦點仍在搜尋框；最後一種到結果的標題 | C | #— |
| VIEW-168 | 回歸：晚到的「那年今日」按鈕不蓋住月份的張數 | 照片先出現，回憶後到；1280 與 390 px | 按鈕底下沒有文字 | E | #— |
| VIEW-169 | 回歸：觸控裝置看得到「從相簿移除」 | 讀 styles.css | 不需滑鼠移上去；可按範圍 44 px | C | #— |
| SHELL-025 | 「試試搜尋」與「復原」同高 | 讀 organize.css | `.org-primary-link, .org-quiet-link` 為 `box-sizing: border-box`、`min-height: var(--control-md)`、上下留白 4 px，不再是 .5rem | C | #— |
| SHELL-026 | 觸控時另外五種控制項本身 44 px | 讀 studio.css 與 photo-desk.css 的 real sizes 區塊 | `.shell select`、`.sidenav a`、「今天先不看」的 min-height 與照片／影片切換的 min-width、縮圖大小按鈕的寬都是 `--control-lg`；精簡的那年今日列最高 48 px | C | #— |

### 12.5 PERF、A11Y、VIS、I18N

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| PERF-001 | 10 萬張 60 fps | 合成圖庫 100,000 張（09 §3.6），Chromium，參考規格 runner | 捲動 30 s：p95 frame ≤ 16.7 ms、掉幀 < 1%；nightly 回歸 > 10% 失敗 | F | #85、DoD 5.4 |
| PERF-002 | 首屏 | 熱快取 | < 1 s 首屏（DoD）；可互動 < 300 ms（10 §5.1 目標，記錄） | F | DoD 5.4 |
| PERF-003 | bundle 大小 | `size-limit`；production web build，每個路由以全新 context 首次載入 | 照片路由首次 **JS** ≤ 180 KB gzip；**每路由**首次 JS ≤ 250 KB gzip；CSS（含字型 `@font-face`）只記錄（ADR-0006） | F | — |
| PERF-004 | 掃描吞吐基準 | 10,000 張 SSD | 記錄 files/s；回歸 > 15% 失敗（nightly） | F | — |
| PERF-005 | 推論吞吐基準 | 三台參考機、測試圖庫子集 1,000 張 | 記錄張/秒、VRAM、載入時間；回歸 > 10% 警示、> 20% 失敗；寫入 release notes | N | DoD 5.5 |
| PERF-006 | 搜尋延遲 | 10 萬張，文字 + facet | p95 < 300 ms | F | DoD 5.4 |
| PERF-007 | 暖啟動 | 桌面（Win／Linux tauri-driver） | < 5 s 可操作 | D/F | #3、DoD 5.1 |
| PERF-008 | 釋放後的 app 不會留在記憶體（回歸） | 建立數個 `create_app`、放掉參考、`gc.collect()` | 不留下任何 FastAPI app 或 engine（端點不得是捕捉 app 的 closure，FastAPI 會把端點 callable 放在模組層級的快取裡）；這個洩漏曾讓長時間的測試行程 GC 變慢（洩漏已修正；VIEW-009 剩下的不穩定來自與整合測試共用行程，見 PERF-009） | I | DoD 5.4 |
| PERF-009 | Python 效能測試不與整合測試共用行程（回歸） | `just test-int` 與 ci.yml 整合 job 的 `-m` 選擇式；`just perf-api` 與 CI 效能步驟 | 整合選擇式收集不到任何 `perf` 測試；獨立的效能呼叫一定會收集到 VIEW-009 與 PF-075（ADR-0018） | C | DoD 5.4 |
| PERF-010 | 大量選取套用類別與標籤（回歸：3,214 張要 17～30 s，E2E-SEL-001 在 CI 超時） | 5,000 張，套用類別、再加標籤 | 各 < 5 s（參考機約 1.5 s；時間與張數成正比） | F | DoD 5.4 |
| PERF-011 | 啟動後的伺服器不會停下來掃描啟動時載入的東西（回歸） | 以真實的啟動與關閉（lifespan）執行 API | GC 追蹤的物件少於啟動前的 1/5，GC 仍啟用；關閉後還原。原本每幾十個請求停 45 ms，CI 上使 VIEW-009 偶發超過 80 ms | I | DoD 5.4 |
| A11Y-001 | axe 全路由 | onboarding、照片、Lightbox、整理精靈、計畫核准、待確認、模型、環境醫生、Activity Center、設定 × light/dark × zh-TW/en | axe 0 serious／critical | A | #11、DoD 5.4 |
| A11Y-002 | 網格語意 | 照片網格 | `role=grid/row/gridcell`；roving tabindex；`aria-rowcount`／`aria-rowindex` | A | #90 |
| A11Y-003 | Lightbox | 開啟／切換 | `role=dialog aria-modal`；切換時 `aria-live` 播報「第 12 張，共 312 張」 | A | #90 |
| A11Y-004 | reduced motion | `prefers-reduced-motion: reduce` | 轉場改 100 ms 淡入；脈動改透明度 | A | — |
| A11Y-005 | forced colors | `forced-colors: active` | 選取框使用 `Highlight` | A | — |
| A11Y-006 | 色彩不是唯一資訊 | CompatBadge、狀態色 | 一律有圖示 + 文字（DOM 斷言） | A | #14 |
| VIS-001 | 元件視覺回歸 | Storybook：OperationProgress、ReadinessChecklist、CompatBadge、GatedButton、ProblemCard | light/dark 快照，差異 > 0.1% 失敗（只在 Linux Chromium、字型釘選） | V | — |
| VIS-002 | 頁面視覺回歸 | 10 個主要路由 × light/dark × zh-TW/en | Playwright `toHaveScreenshot`；動態區域（時間、ETA）遮罩 | V | #11 |
| VIS-003 | 每個錯誤碼一個 story | 自動產生 | story 數 = 錯誤碼目錄數；每個都有快照 | V/C | #27 |
| VIS-004 | 視覺基準只在釘選的 Playwright 映像算繪 | 所有 workflow | 跑 `visual` project 的 job 一律在 `mcr.microsoft.com/playwright:v<@playwright/test 版本>-noble`；nightly 與 `visual-baselines.yml` 都有；PR 的 `e2e-smoke` 只跑 `chromium` project（ADR-0019） | C | #85 |
| VIS-005 | E2E 畫面不受執行機器影響（回歸） | 以不同的主機剩餘磁碟空間（0.5 GB、5 GB、2000 GB）產生 E2E stack 的 doctor 報告 | 三份報告除了時間欄位外完全相同，`disk.models` 為正常（曾因開發容器剩不到 20 GB，讓 VIS-002 的 doctor 快照多出警告） | U | #85 |
| VIS-006 | 還在忙的 Worker 不會寫進下一個情境（回歸，E2E-S-002／003 的根因） | 重設時 Worker 還在一批中間 | 之後的寫入全部失敗 | U | #85 |
| VIS-007 | 測試用的假伺服器不為離開的用戶端印出錯誤（回歸，Windows CI 全過卻以 1 結束的根因） | 用戶端在請求送到一半時重設連線；另一例是假伺服器自己出錯 | 前者 stderr 沒有 traceback；後者照常印出 | U | #85 |
| VIS-008 | E2E 在復原進行中清點檔案不會失敗（回歸，E2E-B-011 在 CI 上偶發 ENOENT 的根因） | 列出上層資料夾後，其中一個月份資料夾被移除；另一例是根目錄不存在 | 前者只算還在的檔案；後者與 `snapshot` 仍然報錯 | U | #85 |
| VIS-009 | E2E 重設時檔案還開著就等一下（回歸，Windows 上連續 5 條「找一個人」在重設時失敗的根因） | 刪除資料夾前 3 次遇到「檔案使用中」；另一例是一直被占用 | 前者等到能刪為止；後者約 10 秒後仍然是錯誤 | U | #85 |
| VIS-010 | 測試用的模型伺服器限制的是總速度（回歸，nightly DL-019 失敗的根因） | 4 條連線同時各讀 1 MB，限速 4 MB/s | 合計至少 0.9 秒（原本每條連線各有 4 MB/s，0.26 秒就讀完） | U | #85 |
| I18N-001 | 無缺漏 key | 比對 zh-TW 與 en key 集合 | 完全相同；無空字串 | C | #11、DoD 5.4 |
| I18N-002 | 無硬編碼字串 | ESLint `i18next/no-literal-string`（JSX 文字） | 0 違規（allowlist 除外） | C | #11 |
| I18N-003 | 數字與複數 | 1 photo／2 photos；「1,284 張」 | ICU MessageFormat 正確；`tnum` | U | #11 |
| I18N-004 | 偽語系 | pseudo-locale 字串加長 40% | 主要路由無文字截斷溢出（截圖 + DOM overflow 檢查） | V | #11 |
| I18N-005 | 單人模式術語 | 單人模式全路由文字掃描 | 不出現「Worker」「Pipeline」「dry-run」「Workspace」「cascade」「fingerprint」（08 §8.3） | E | #8 |
| I18N-006 | `Intl.DurationFormat` 缺席 | 刪除該 API（模擬 WebKitGTK） | 自製格式化器輸出與 golden 相同 | U | #31 |
| I18N-007 | 修復按鈕都有文案（回歸） | 錯誤碼目錄中每個錯誤碼的每個 fix，zh-TW 與 en | 按鈕文字是翻譯後的文案，不是 `fix.*` 原始 key；未有專用 key 時取 06 §4.7「修復」欄（`errors.<code>.cta` 依 ` · ` 切分的第 i 段） | C | #11、DoD 5.4 |

---

## 13. DESK、PG、PACK、UPD、DOCK — 桌面殼、嵌入式資料庫、Runtime pack、更新、Docker（08）

### 13.1 DESK：殼、監管、本機安全

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| DESK-001 | 啟動畫面 | 冷啟動 | < 300 ms 出現啟動畫面（殼記錄時間戳；Win／Linux 自動化，macOS 手動清單） | D/M | DoD 5.1 |
| DESK-002 | kill -9 postgres | 執行 Job 中 | 殼 5 s 內偵測並重啟；UI「重新連線中」橫幅、畫面狀態不清空；Job 從 lease 續跑；30 s 內恢復 | D/X | #3、DoD 5.1 |
| DESK-003 | kill -9 api | 同上 | 退避 1→2→4 s 重啟；5 分鐘內第 6 次失敗顯示錯誤頁（附 log 與複製診斷） | D/X | #3 |
| DESK-004 | kill -9 worker | 同上 | 重啟；lease 回收續跑；UI「本機引擎重新啟動中」 | D/X | #3、DoD 5.1 |
| DESK-005 | kill -9 llama-server | 同上 | 推論層重啟並減半並行；Job 繼續 | D/X | #3、DoD 5.1 |
| DESK-006 | 殼崩潰不留孤兒 | `kill -9` 殼（Windows 工作管理員結束） | 5 s 內 postgres、api、worker、llama-server 全部結束（Job Object／PDEATHSIG／stdin EOF）；無 GPU 佔用 | D/X | #3 |
| DESK-007 | 單一實例 | 第二次啟動（含 deep link 參數） | 只把既有視窗帶到前景並轉交參數 | D | #7、DoD 5.1 |
| DESK-008 | 資料目錄鎖 | AppImage 與 deb 兩個安裝同時開啟同一 data dir | 第二個顯示「已有實例使用此資料」並結束 | D | #7 |
| DESK-009 | 殘留 postmaster.pid | pid 檔指向不存在的 PID；另一案例指向存活的非 PG 程序 | 前者清除後啟動；後者也清除（PID 不是 postgres）；PID 是存活 postgres 時不清除並提示 | U/I | #4 |
| DESK-010 | port 衝突 | 47800 被 (a) 其他程式 (b) 另一個 OPA 佔用 | (a) 改用隨機 port，`run/api.json`（0600）更新；(b) 聚焦該實例 | I | #8 |
| DESK-011 | launch token | 無 token、錯誤 token、正確 token 呼叫 `/api/v1/assets` | 401、401、200 | I/S | #8、DoD 5.1 |
| DESK-012 | token 不外洩 | 檢查 api 子程序的環境變數與命令列（`/proc/<pid>/environ`、`cmdline`；Windows WMI） | 都不含 token（只經 stdin 傳遞）；log 不含 token | S | #8 |
| DESK-013 | Host／Origin | `Host: evil.example`、`Origin: http://evil.example`；DNS rebinding 模擬（Host=攻擊者網域解析到 127.0.0.1） | 403 | S | #8、DoD 5.1 |
| DESK-014 | 只綁 loopback | 列出 listening sockets | 只有 `127.0.0.1`（PG 在 mac/linux 只有 unix socket） | S | #8、DoD 5.1 |
| DESK-015 | 區網存取強制登入 | 開啟「允許區網存取」 | 綁 `0.0.0.0` 並要求帳號登入；未登入請求 401 | I/S | #8 |
| DESK-016 | handoff code | 系統匣「在瀏覽器開啟」 | 一次性、30 s；重用或過期 → 401；成功設 HttpOnly cookie | I/S | #8 |
| DESK-017 | REST 無法新增 root | `POST /sources` 帶任意絕對路徑；嘗試所有 REST 方法 | 404／403；只有殼 IPC `add_root`（需使用者手勢）可新增 | S | #37、DoD 5.3 |
| DESK-018 | 拖放加入來源 | 拖資料夾入視窗 | 「新增為來源？」→ 確認後 root 註冊；拖入 root 外的單張照片 → 提示先加入來源 | D | #37、DoD 5.3 |
| DESK-019 | asset protocol scope | 從 WebView 讀取 `asset://` 快取縮圖、已註冊 root 下照片、`/etc/passwd`、`C:\Windows\win.ini`、另一個未註冊資料夾 | 前兩者成功；其餘失敗 | D/S | #93、DoD 5.4 |
| DESK-020 | 系統匣控制 | 系統匣「暫停全部／繼續全部」 | 所有重型 Operation 暫停（`PAUSED_BY_USER`）與恢復 | D | DoD 5.1 |
| DESK-021 | 關窗行為 | 任務執行中關窗 | 首次詢問「縮到系統匣／結束」並記住 | D | — |
| DESK-022 | OS 通知與 deep link | Job 完成 | 發 OS 通知；點擊經 `openphotoagent://` 開到結果頁 | D/M | #7、DoD 5.1 |
| DESK-023 | 電池 | FakePower IPC：拔電源／接回 | 10 s 內暫停顯示 `PAUSED_ON_BATTERY`；接回自動繼續 | D | #9、DoD 5.2 |
| DESK-024 | 防止睡眠 | 接電源且有任務 | 取得 OS 防睡眠 assertion；任務結束或用電池時釋放 | D | — |
| DESK-025 | 各 OS 路徑 | 三平台 | data／config／models／packs／cache／logs／backups 位置符合 08 §1.5；`OPAGENT_HOME` 可攜模式覆寫全部 | D | — |
| DESK-026 | log 格式 | 各程序 | JSON lines；10 MB × 5 輪替；不含絕對路徑與 token | I/S | #34 |
| DESK-027 | Python 隔離 | 設使用者 `PYTHONPATH`、`PYTHONHOME`、site-packages 放惡意 `json.py` | `python -I` 不載入；app 正常 | S | — |
| DESK-028 | 版本一致 | 手動替換 worker 版本 | 啟動時偵測不一致並提示 | U | — |
| DESK-029 | 解除安裝保留資料 | NSIS 解除安裝（預設選項）；macOS 拖垃圾桶；deb remove | 照片、輸出資料夾、data dir 皆保留；有 `.opagent-trash/` 檔案時先提示（`GET /trash/summary`） | M/D | #10 |
| DESK-030 | 安裝包大小 | CI 產物：每個平台產出的每一種安裝包（Windows NSIS、macOS dmg、Linux AppImage 與 .deb） | 壓縮後各 ≤ 200 MB（硬上限）；超過則 build 失敗（ADR-0022） | C | #1、DoD 5.1 |
| DESK-031 | 一般使用者安裝 | 乾淨 VM：Win 11（標準帳號）、macOS 14、Ubuntu 22.04 | 安裝並啟動成功，不需 UAC／sudo | M/D | #1、DoD 5.1 |
| DESK-032 | capabilities 驅動 UI | `GET /capabilities` 回 `single_user=true` | UI 無 Org／Workspace 選單、無 Workers 頁 | E | #8、DoD 5.1 |
| DESK-033 | Photos Library 選擇提示 | macOS 選 `Photos Library.photoslibrary` | 顯示封裝格式說明 | D/M | #54 |
| DESK-034 | 桌面煙霧總表 | Win、Linux：tauri-driver + WebdriverIO；macOS：手動清單 | 啟動 → onboarding（FakeBackend 模式）→ 依日期整理 → undo → 搜尋 → 結束，全程無錯誤 | D/M | DoD 5.5 |
| DESK-035 | `run/api.json` 出現時 port 已在 listen（回歸） | 啟動 api，偵測到 `run/api.json` 後立即連線，重複 5 次 | 每次都連得上；port 由同一個已 bind 的 socket 提供（沒有「檢查空閒 → 稍後 bind」的競態） | I | #8 |
| DESK-036 | 桌面傳輸與媒體解析（10 §5.4） | 殼注入 `__OPA_PLATFORM__`（backend `{baseUrl, token}`、`thumbsDir`、`assetUrl`） | REST 改打 `baseUrl` 並帶 `Bearer`；事件流以 fetch 讀 SSE 並帶 token；縮圖 URL＝`assetUrl(<thumbsDir>/<ch[:2]>/<ch>.<variant>.webp)`；影像 payload（時間軸、搜尋、待確認、預覽）都帶 `ch`；Web build 行為不變 | U/I | #8、#93 |
| DESK-037 | AppImage 不含 WebKitGTK（08 §4.1，ADR-0022） | 精簡後的 AppDir；desktop-build 對實際產物重新解開後檢查 | 不含系統 `libwebkit2gtk-4.1` 的函式庫閉包、GTK hook 與模組；app 自己的資源樹（pg pack、Python）與系統匣函式庫保留 | U/C | #1、DoD 5.1 |
| DESK-038 | AppRun preflight：缺少 WebKitGTK | AppRun hook，函式庫搜尋路徑中沒有／有 `libwebkit2gtk-4.1.so.0` | 沒有：停止啟動，以 `DESK_WEBVIEW_MISSING` 顯示雙語原因與修復（文字取自 packages/i18n）以及 apt／dnf／pacman 安裝指令；有：不輸出任何東西並繼續啟動 | U | #1、#8 |
| DESK-039 | 隨附的 Python runtime 自給自足（回歸，ADR-0022） | 建置 runtime，複製到另一個路徑，以空環境 `-I` 執行 | 樹中沒有指向外部的 symlink、內含標準函式庫、`pyvenv.cfg` 不指向建置機；`encodings`、`ssl`、`sqlite3`、`opagent_cli`、`opagent_api` 都能 import；desktop-build 對實際產物再跑一次 | I/C | #1、DoD 5.1 |
| DESK-040 | app 資料隨 runtime 安裝（回歸，ADR-0022） | 在搬移後的 runtime 中，以 app 自己的載入函式讀取模型 registry、內建整理方式、zh-TW 標籤、標籤詞彙與搜尋詞彙，並稽核每一次開檔 | 每一項都非空；所有開啟的檔案都在 runtime 內（不得讀取建置機的 repo） | I/C | #1、DoD 5.1 |
| DESK-041 | 程式碼不以原始碼樹的相對路徑找資料（ADR-0023） | 掃描 `apps/*/src`、`packages/*/src` | 沒有 `Path(__file__).parents[N]`；例外只有 opagent_testing 與三個只供測試使用的 fixture 定位（各附理由） | C | #1 |
| DESK-042 | runtime 來源一定是 uv 管理的直譯器（回歸，ADR-0023） | 在以系統 Python 建立、已啟用的 venv 中解析 runtime 來源 | 回傳的 prefix 位於 `uv python dir` 之下（CI 曾把 venv 背後的 `/usr` 當成來源而整個複製） | I | #1 |
| DESK-043 | 殼與 CLI 的資料目錄一致（回歸） | 三個 OS 的環境變數組合、`OPAGENT_HOME`、空值 | 與 08 §1.5 及 `paths.py` 相同（Linux 為小寫） | U | #8 |
| DESK-044 | 新增來源的別名規則（回歸） | 含空白、數字開頭、非 ASCII、超長資料夾名；同一資料夾兩次；名為 sorted | 別名符合 `[a-z][a-z0-9_-]{0,31}`；同資料夾只一個 root，rw 只升不降；輸出別名保留 | U | 不變量 2 |
| DESK-045 | 首次啟動建立輸出資料夾（回歸） | 全新 data dir；使用者之後刪除該 root | 建立 `Pictures/OpenPhotoAgent` 並登記為 `sorted`（rw）；之後不再自動加回；Windows 路徑與逗號不會破壞清單 | U | DoD 5.3 |
| DESK-046 | sidecar 輸出落地到 log（回歸） | 超過大小上限後重啟 | 啟動時輪替、保留 5 份；`shell.log` 為 JSON lines | U | 08 §1.5 |
| DESK-047 | 啟動畫面與啟動失敗頁（回歸） | 後端未就緒；`shell_status` 回報 fatal；就緒後 reconnecting | 顯示啟動中而非空白；失敗時顯示代碼、細節、log 位置與複製診斷；重新連線時保留畫面 | U | #8、DESK-001 |
| DESK-048 | 桌面版用系統對話框新增來源（回歸） | 桌面點「加入資料夾」；取消；Web build | root 出現後可選；取消無變化；Web build 沒有此按鈕 | U | 不變量 2 |
| DESK-049 | 隨附路徑不帶 `\\?\` 前綴（回歸） | Tauri 回傳 verbatim 的 resource 路徑 | 傳給子進程的是一般路徑（initdb 才找得到 postgres） | U | DESK-034 |
| DESK-050 | 桌面視窗可以呼叫 API（回歸） | 來源 `http://tauri.localhost` 的 preflight、帶 token 與不帶 token 的請求；其他來源 | preflight 204 不需 token；回應帶 `Access-Control-Allow-Origin`，不帶 credentials；其他來源一律沒有 CORS 標頭 | I | #8 |
| DESK-051 | 安裝包內含 llama-server（回歸） | `tools/build_desktop_llama.py` 的檔案篩選、釘選雜湊、tauri 資源 | 只留 server 與其函式庫；三平台都有 sha256；資源已列入 | U | #15、08 §4.1 |
| DESK-052 | spawn 的子進程不重跑 CLI（回歸） | 以 `__mp_main__` 匯入 `opagent_cli.__main__` | 不呼叫 `main()`；以 `__main__` 執行時才呼叫 | U | DL-*、#15 |
| DESK-053 | 監看父進程時仍能產生子進程（回歸） | 監看 stdin 的 sidecar 以 spawn 開子進程，再關閉 stdin | 子進程正常回應；sidecar 在 stdin 關閉後結束 | I | DL-*、DESK-006 |
| DESK-054 | CI 真的安裝並啟動安裝版（回歸） | `desktop-build.yml`：NSIS 靜默安裝後跑 `tools/desktop_smoke.py` | API 健康、worker 註冊、log 沒有 Traceback／ImportError；提早結束視為失敗 | U＋CI | DoD 5.1 |
| DESK-055 | worker 比頁面晚註冊（回歸） | 全新安裝，頁面先開、worker 之後才註冊 | 推薦仍會載入，不卡在「正在檢查你的電腦」 | U | #15 |
| DESK-056 | 內建 Administrator 帳號的 ACL 回讀（回歸） | DACL 以 `LA` 別名列出 RID 500 帳號 | 視為本人；其他 SID 不算 | U | Windows |
| DESK-060 | 秘密檔案從第一個 byte 起就是 owner-only（回歸，ADR-0024） | 上層資料夾權限寬鬆（Windows：Authenticated Users 可修改）；寫入、取代舊檔、寫入失敗；以 `icacls /save` 與 `whoami` 獨立檢查 | POSIX 為 0600；Windows 為受保護的 DACL，只有目前使用者與 SYSTEM；寫入第一個 byte 前就成立；失敗時舊檔不變、不留暫存檔 | U | #8 |
| DESK-061 | 既有檔案與資料夾收緊為 owner-only（回歸，ADR-0024） | 寬鬆的既有檔案與資料夾；新檔放進私有資料夾；不支援 ACL 的磁碟區；ACL 沒有生效 | POSIX 為 0600／0700；Windows 同 DESK-060，資料夾的項目可繼承；不支援 ACL 時照寫並記錄 `SECRET_UNPROTECTED_VOLUME`；支援 ACL 卻沒生效時拒絕（不留下秘密或暫存檔） | U | #8 |
| DESK-064 | 沒有 launch token 的模式也檢查 Host 與 Origin（ADR-0082） | `create_app(allowed_hosts=())`、`opagent api` 不帶 `--token-stdin`；Host 為 `evil.example`（DNS rebinding）、Origin 為其他網站；Host 為 loopback 的任意 port；未指定 `allowed_hosts` 的內嵌 app | 非 loopback 的 Host 與不允許的 Origin 回 403 `HOST_NOT_ALLOWED`（所有路徑，含 `/healthz`、`/mcp`）；`127.0.0.1`／`localhost`／`[::1]` 任意 port 照常；內嵌 app（測試用）不檢查 | I | 08 §1.3、05 §3.6 |
| DESK-065 | `OPAGENT_ALLOWED_HOSTS` 加入反向代理的主機名稱 | 環境變數 `photos.example.org, nas.local`；含 port、scheme、大小寫、`*` | 列出的名稱（任意 port）與其 Origin 可用，其他仍 403；只留主機名稱，`*` 忽略 | U/I | 08 §1.3 |
| DESK-066 | 只限 UI 的決定拒絕跨站的瀏覽器請求 | 帶 `X-OPA-UI`，另帶 Origin 為其他網站或 `null`、`Sec-Fetch-Site: cross-site`／`same-site`；同源、`none`、Vite 代理；桌面視窗帶 launch token；系統匣開的瀏覽器 session | 跨站一律 403 `CSRF_CHECK_FAILED`（核准與建立權杖都是）；同源照常；帶 launch token 的桌面視窗不受限；cookie session 受限 | I/S | 05 §3.6 |
| DESK-067 | 有區網密碼就強制登入，不論有沒有 launch token（回歸） | `create_app(lan_password_hash=…)`，沒有 launch token | 未登入 401；登入後 `/api/v1` 可用；`/worker-api` 永遠 401；其他來源 403 | I/S | 08 §1.3 |
| DESK-068 | `opagent api` 不經殼啟動：`--lan` 拒絕啟動，並說明誰能核准（回歸） | 已設定區網密碼，`opagent api --lan` 不帶 `--token-stdin`；`opagent api` 不帶任何旗標 | `--lan`：exit 2、`LAN_NEEDS_LAUNCH_TOKEN` 與做法，沒有監聽、沒有 `run/api.json`；一般啟動：印出一行 `approval_trust=local-processes` 警告 | I/S | 08 §1.3、ADR-0082 |
| DESK-069 | 回歸：`opagent dev` 要的 port 綁不到時，Worker 與 API 用同一個 port | `_dev_socket` 對可綁的 port 與被別的程式佔用的 port | 可綁時回傳原本的；被佔用時回傳另一個可綁的 port，Worker 啟動前就決定 | I/S | 08 §1.3、ADR-0082 |
| DESK-070 | 回歸：佔用 port 的陌生程式回應 /healthz 時，Worker 不會被交給它 | `_dev_socket`；佔用者回應別的 app、或同 app 但不同資料夾、或同 app 同資料夾 | 前兩者改用別的 port；同 app 同資料夾則說明已在執行並以 3 結束，不啟動 Worker | I/S | 08 §1.3、ADR-0082 |
| DESK-071 | 回歸：`opagent dev` 選好的 port 一直握著，API 直接用同一個 socket | `_dev_socket` 回傳的 socket；`_listening` 收到 `sock` 與沒收到 | 握著時別的 socket 綁不上同一個 port；`_listening` 回傳同一個物件，不重新綁定；沒有交付時照舊自己綁 | I/S | 08 §1.3、ADR-0082 |
| DESK-072 | 回歸：升級或備份圖庫資料時，外殼會等並說明 | 真實圖庫更新後第一次啟動要 90 秒；安靜 60 秒；做到一半程式結束；備份失敗 | API 在 `run/starting.json` 寫正在做什麼，外殼等到完成（單一步驟上限 1 小時），畫面說正在升級、請不要關閉；安靜 60 秒仍回報啟動失敗；結束或失敗後不留標記 | U/I/C | — |
| MCP-TOOL-042 | `get_capabilities` 說明核准靠什麼把關 | 沒有 launch token 的 app；桌面模式；多人與區網模式（單元） | `approval_trust` 分別為 `local-processes`、`launch-token`、`login`；`local-processes` 時訊息明說這台電腦的其他程式也送得出核准請求；符合 outputSchema | U/I | 05 §3.3.6、ADR-0082 |

### 13.2 PG：嵌入式 PostgreSQL 17 + pgvector（08 §2.3）

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| PG-001 | initdb | 全新 data dir | `-E UTF8 --locale-provider=builtin --builtin-locale=C.UTF-8 --locale=C`（PG 17）：`pg_database` 的 `datlocprovider = 'b'`、`datlocale = 'C.UTF-8'`、`datcollate = datctype = 'C'`；`server_encoding = UTF8`；`upper('é') = 'É'`（C.UTF-8 的 Unicode ctype，不是 ASCII-only 的 C）；排序為 code point（`'B' < 'a' < 'é'`）；第二次啟動不重跑 initdb（ADR-0020） | I | #4 |
| PG-002 | pgvector 煙霧 | 三平台 | `CREATE EXTENSION vector`、建 HNSW、kNN 查詢結果正確 | I | #4 |
| PG-003 | desktop profile | RAM 8 GB 與 32 GB 的 FakeRAM | `shared_buffers` 128MB／256MB；`fsync=on`、`synchronous_commit=on` | U/I | #4 |
| PG-004 | migration 前備份 | 有待執行 migration | 先產生 `pg_dump -Fc` 備份再 `alembic upgrade` | I | #4、DoD 5.1 |
| PG-005 | 每日備份保留 | `clk` 前進 10 天 | 保留 7 份每日 + 每次 migration 前一份 | I | #4、DoD 5.1 |
| PG-006 | 還原 | 備份 → 新增資料 → 還原 | 資產數與結果數和備份時一致 | I | #4、DoD 5.1 |
| PG-007 | 從上一版升級 | `fixtures/db/v0.0.x.dump`（每次發版後新增一份） | migrate 成功；關鍵查詢結果與預期相同 | I | VERSIONING §4 |
| PG-008 | 拒絕降級 | DB revision 新於 app | 拒絕啟動 api，提示「用備份還原」 | I | #5 |
| PG-009 | 磁碟滿 | PG data 所在 FS 滿 | 錯誤碼與修復提示；**不刪 data dir** | X | #4 |
| PG-010 | 連續啟動穩定性 | Windows（Defender 開啟）連續 50 次啟動／關閉；macOS、Linux 各 50 次 | 0 失敗（M0 S1、V-1） | I/N | #4 |
| PG-011 | Windows 管理員帳號 | 以管理員執行 app | PG 能啟動（restricted token）或殼提示 | M/I | #4 |
| PG-012 | socket 與權限 | mac／linux | `listen_addresses=''`；socket 目錄 0700；Windows 為隨機 port + SCRAM 隨機密碼檔 0600 | S | #8 |
| PG-013 | 測試 fixture 速度 | `embedded_pg` session 級 initdb + 每測試 template clone | clone < 200 ms；三平台 CI 可用（macOS runner 無 Docker） | I | DoD 5.5 |
| PG-014 | Docker parity | Linux：testcontainers `pgvector/pgvector:pg17` | 同一組 migration 與 Q-* 整合測試全過 | I | #2 |
| PG-015 | 用到真 PostgreSQL 的測試一律是 integration（回歸） | 只標 `security`／`property`、或沒有標記，但使用 `embedded_pg` 的測試 | 快速選擇式（`just test`、CI unit-py）收集不到；`-m integration` 收集得到（CI unit-py 沒有 PostgreSQL，曾有 63 個這類測試在那裡出錯） | C | #2 |
| PG-016 | 桌面 initdb 只用每個 OS 都有的 locale（回歸） | PG 17、`desktop=True`；`tools/build_desktop_pg.sh` 的 smoke | `--locale-provider=builtin --builtin-locale=C.UTF-8 --locale=C`；不得有 `--locale=C.UTF-8`（只有 Linux 有，macOS 與 Windows 的 initdb 會拒絕） | U | #4 |
| PG-017 | Windows 桌面 PG 走 127.0.0.1＋SCRAM（回歸） | `desktop=True`、`transport=tcp` | 只聽 127.0.0.1；錯誤密碼被拒；密碼只在 passfile，不在 DSN／argv；`.pw-initdb` 不殘留 | I | #8 |
| PG-018 | 桌面 port 跨 postmaster 重啟不變（回歸） | 連續兩次 `prepare()`；存下的 port 被別的程式佔用 | 相同 port（api 的 DSN 仍有效）；被佔用時換新 port | U | DESK-002 |
| PG-019 | 存活檢查不對進程送訊號（回歸） | Windows：`os.kill` 被禁止；活著的非 postgres 進程與已結束的 pid | 都回 False，進程不受影響 | I | Windows |
| PG-020 | 等 postmaster 啟動完成（回歸） | 建庫時 postmaster 1 秒後才起來 | 重試到連上，不崩潰 | I | DESK-034 |
| PG-021 | 桌面 profile 讀到真實 RAM（回歸） | Windows：與 `Win32_ComputerSystem.TotalPhysicalMemory` 比對 | 誤差 ≤ 1%（`os.sysconf` 在 Windows 不存在，曾一律回傳 8.0 GB，每台 Windows 都拿到小筆電的 `shared_buffers`） | U | #4 |
| PG-022 | SCRAM 密碼檔是 owner-only（回歸，ADR-0024） | 資料夾權限寬鬆；`.pw-initdb` 與 `pgpass` | 兩者都符合 DESK-060 的 owner-only（Windows 上 `os.open(..., 0o600)` 沒有作用，其他本機使用者曾可讀取 TCP 資料庫的密碼） | I | #8 |
| PG-023 | 開發 profile 在每個 OS 都能啟動（回歸） | 非桌面的 `EmbeddedPg`；路徑含空白 | 可連線（`pg_ctl -o` 由 shell 解析，POSIX 引號在 cmd.exe 會留在字串裡，`opagent dev` 與 e2e stack 曾無法啟動） | I | #4 |

### 13.3 PACK：Runtime pack 驗證（08 §4.3）

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| PACK-001 | 正常安裝 | 合法 index（minisig）+ 檔案 sha + manifest | 下載到 `packs/.staging/` → 驗證 → 原子 rename 到 `packs/<id>/<ver>/` → `active.json` 更新 | I | #22 |
| PACK-002 | 壞 index 簽章 | 竄改 index 一個 byte | `PACK_SIGNATURE_INVALID`；不下載任何 pack 檔 | S | #22 |
| PACK-003 | 壞 sha | 檔案與 index sha 不符 | 拒絕、staging 清除 | S | #22 |
| PACK-004 | tar 路徑穿越 | entry 含 `../evil`、`/abs`、symlink 指向外部、hardlink 指向外部、裝置檔 | 全部拒絕；staging 外沒有任何新檔（掃描 tmp 根） | S | #22 |
| PACK-005 | 大小與 manifest 不符 | 解壓後檔案多出、或總大小 > index 宣告 × 1.1（zip bomb） | 拒絕 | S | #22 |
| PACK-006 | pack_api 不相容 | `pack_api=2`，lock 只允許 1 | `PACK_INCOMPATIBLE` | U | #22 |
| PACK-007 | self-test 失敗 | 安裝後 smoke test 失敗 | `RUNTIME_PACK_BROKEN`；前一版仍為 active | I | #22 |
| PACK-008 | 隨 app 更新 | `packs.lock` 改變 | 背景下載新 pack，閒置時切換；舊版保留一版 | I | #22 |
| PACK-009 | 離線匯入 | 「匯入 pack 檔」選 `.tar.zst` + `.minisig` | 驗證同 001–005 | I | #22 |
| PACK-010 | 小版更新不讓快取失效 | 新 pack 版本、`numerics_epoch` 不變 | 既有 result 仍命中（接 CORE-HASH-009） | I | #51 |
| PACK-011 | smoke test 失敗自動退回 | onboarding：CUDA pack smoke test 失敗 | 自動改試 Vulkan → CPU，並顯示原因 | I/E | #28 |

### 13.4 UPD、DOCK：更新與 Docker

| ID | 標題 | 前置／輸入 | 預期 | 層 | # |
|----|------|-----------|------|----|---|
| UPD-001 | 更新保留資料 | VM：安裝 `v0.1.0-rc.N` → 建立資料 → 更新到 rc.N+1 | 資產、結果、設定、模型、pack 都保留；migration 前有備份 | D/M | #5、DoD 5.1 |
| UPD-002 | 竄改的更新包 | updater endpoint 回竄改過的 `.nsis.zip`／`.app.tar.gz`／AppImage | 拒絕安裝並顯示原因 | S/D | #5、DoD 5.1 |
| UPD-003 | 任務執行中不自動更新 | 有 running Job | 只提示，不重啟 | D | #5 |
| UPD-004 | 通道切換降級保護 | beta（DB 較新）切回 stable | 拒絕降級，提供「用備份還原」 | I | #5 |
| UPD-005 | 關閉更新 | `OPAGENT_DISABLE_UPDATER=1` | 不發出任何更新請求 | U | #5 |
| UPD-006 | manifest 產生 | release workflow 產生 `latest.json`／`beta.json` | 通過 Tauri updater schema；簽章欄位存在 | C | #5 |
| DOCK-001 | Docker all-in-one | `docker compose -f deploy/compose/allinone.yml up` | 健康檢查通過；Playwright 完成 onboarding 與一次「依日期」整理 | E | #2、DoD 5.1 |
| DOCK-002 | 同一份 web build | 比對 Docker 映像內與桌面 bundle 內的 web 資產 hash | 相同（`vite build --mode` 僅影響 runtime 設定檔） | C | #2 |
| DOCK-003 | 來源唯讀掛載 | compose 以 `:ro` 掛來源 | 嘗試寫入失敗於 OS 層（雙重保護） | I/S | — |
| DOCK-004 | 映像內含執行時讀取的資料（回歸） | 依 Dockerfile app stage 的 COPY 重建 `/app` | 只靠這個目錄樹就能載入 registry（含 SigLIP2）、內建 presets、hw profiles、FakeBackend 向量；第一次 docker.yml 因缺 `registry/` 而 job.start 回 500 | C | #2 |
| TCS-001 | coverage-status 一致性檢查（回歸） | 提交的檔案含 nightly／visual 證據，CI 只有 PR 層結果 | `tc_status.py --verify` 通過（舊的逐位元比對永遠不會通過，ADR-0021） | C | — |
| TCS-002 | CI 為紅或部分時不得隱藏 | CI 紅／部分，檔案寫綠／部分／未開始 | 失敗並指出該 ID | C | — |
| TCS-003 | 綠必須有對應的測試 | 檔案寫綠，但 inventory 沒有測試，或只有 CI 沒回報的 PR 層測試 | 失敗 | C | — |
| TCS-004 | 明細與摘要必須由規格產生 | 改動標題、版本、ID 集合或摘要數字 | 失敗 | C | — |
| TCS-005 | 比 CI 保守只警告；nightly 證據在 strict 模式才失敗 | CI 綠但檔案未開始；nightly 紅但檔案綠 | 警告；`--strict-nightly` 時失敗 | C | — |
| TCS-006 | 未登記的 ID 會失敗 | CI 結果或 inventory 出現 09a／09b 沒有的 ID | 失敗 | C | — |
| MUT-001 | 隔離突變測試的套件與結果 | 以 Windows 路徑指向巢狀模組，另設同名原始套件，並指定既有 TC 結果與清冊 | 基線與突變都只從各自的暫存副本載入，子程序亦同。不得改寫原始碼、原有快取或其他測試結果 | C | 09 §5.6 |
| MUT-002 | 可信基線與失敗分類 | 失敗的基線、缺少測試、收集失敗、突變後測試失敗或仍通過 | 完整基線須通過才能計分。只將實際測試偵測到的差異計作擊殺，不把環境或程序錯誤計成成功 | C | 09 §5.6 |
| MUT-003 | 清理獨立的測試程序樹 | 測試逾時或正常退出並遺留自己的子程序，另有獨立的測試程序 | 只停止本次建立的程序樹並釋放暫存檔。其他工作階段不受影響，逾時明確失敗 | C | 09 §5.6 |
| MUT-004 | 匯入失敗的獨立證據 | 模組初始化被突變破壞，另有測試檔自身錯誤 | 單獨驗證原模組可匯入、突變副本無法匯入且命中該行時獨立列為 import-killed。環境、相依套件或測試收集異常不能計分 | C | 09 §5.6 |
| MUT-005 | 每次試驗獨立留存證據 | 同一套件有成功擊殺、逾時及存活突變 | 明列各組和總分，逾時計入分母、不計擊殺。每 10 筆輸出已完成數；不改寫其他次紀錄 | C | 09 §5.6 |
| MUT-006 | 等價清單不隨行號漂移套用 | 同檔的兩個相同型別運算因改版移動，清單分別記載過期和有效的原始行 | 只排除行號、運算子和原始內容均與審查一致的候選。過期或缺少依據的候選重新計分並留下紀錄 | C | 09 §5.6 |

