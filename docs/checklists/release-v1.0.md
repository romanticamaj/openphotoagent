# v1.0.0 發版檢查清單

> 對應 08 §9.2 的 v1.0 列、09 §5、09b §9 與 VERSIONING §4。
>
> 驗證地點：
> - **雲端**：PR CI 與雲端 session 已經是綠的。
> - **CI**：需要 workflow 第一次執行。
> - **實機**：參考機或 VM。
> - **使用者**：帳號、憑證、外部審查或發版。
>
> 測試狀態以 `docs/generated/coverage-status.md` 為準。v0.1～v0.5 各自的清單（`release-v0.1.md` 與各 PR）仍然適用。

## 1. 自動化項目（雲端已綠，CI 會再跑一次）

| 條目 | 測試 ID | 驗證 |
|---|---|---|
| REST `/api/v1` 介面凍結 | FRZ-001 | 雲端：`just contracts`（在 lint 中） |
| Worker 協定（`"MAJOR.MINOR"`，服務 N 與 N-1，ADR-0017） | FRZ-002 | 雲端 |
| MCP tool manifest 1.0.0 | FRZ-003 | 雲端 |
| `pack_api` 與 packs.lock | FRZ-004 | 雲端 |
| registry `schema_version`：v0.1 的檔案可讀 | FRZ-005 | 雲端 |
| preset：v0.1 與 v0.3 匯出的檔案可匯入 | FRZ-006 | 雲端 |
| 相容性比對器 | FRZ-007 | 雲端（property test） |
| 路徑沙箱 fuzz 1,000,000 例、0 逃逸 | SEC-FUZZ-001 | 雲端（PR 跑 10k，本機實跑 1M）＋ CI nightly |
| MCP 紅隊 110 條 | SEC-REDTEAM-001 | 雲端 |
| 人臉刪除可驗證 | SEC-FACE-001 | 雲端 |
| SBOM 與漏洞掃描 | SEC-SBOM-001 | 雲端（本機實跑 0 個阻擋項）＋ CI `release-gate`／`supply-chain` |
| 兩種語言完整、錯誤碼與修復按鈕雙語 | I18N-010、I18N-011 | 雲端 |
| 每個路由都通過 axe、只用鍵盤走完主要流程 | A11Y-010、A11Y-011 | 雲端（e2e） |
| 從 v0.1～v0.5 各版升級資料庫 | MIG-001 | 雲端（以各里程碑真實的 schema） |
| 桌面資料夾 `layout_version` | MIG-002 | 雲端＋實機（Windows、macOS 的權限行為） |
| 破壞性變更都有 `Migration:` 說明 | MIG-003 | 雲端（lint）＋ CI（PR commit 範圍） |
| stable 與 beta 更新通道 | UPD-010 | 雲端（cargo test、manifest 產生器） |
| control plane 的 compose 雙機 E2E | MU-DEPLOY-001 | CI nightly（本環境沒有 Docker daemon，見 B-19） |

### 1.1 介面凍結後新增的自動化測試

09b §9 在 v1.0 凍結之後陸續補上的測試，一樣由 PR CI 執行（`just test`、`just test-int`、`just e2e-pr`）；列在這裡是為了讓 REL-010 能逐條對照。

| 09b §9 的小節 | 測試 | 在哪裡驗證 |
|---|---|---|
| 9.3 i18n 與 a11y | A11Y-012、A11Y-013、STUDIO-001、STUDIO-002、STUDIO-003、STUDIO-004、STUDIO-005、STUDIO-006、STUDIO-007、STUDIO-008、STUDIO-009、STUDIO-010、STUDIO-SETUP-001、STUDIO-SETUP-002、STUDIO-SETUP-003、STUDIO-SETUP-004、STUDIO-SETUP-005、STUDIO-SETUP-006、STUDIO-SETUP-007、STUDIO-SETUP-008、STUDIO-SETUP-009、STUDIO-SETUP-010、STUDIO-SETUP-011、STUDIO-LOAD-003、STUDIO-VIS-001、STUDIO-VIS-002、STUDIO-VIS-003、STUDIO-GRID-001、STUDIO-GRID-002、STUDIO-GRID-003、STUDIO-GRID-004、STUDIO-GRID-005、STUDIO-GRID-006、STUDIO-GRID-007、STUDIO-GRID-008、STUDIO-GRID-009、STUDIO-LOAD-001、STUDIO-LOAD-002、STUDIO-QUERY-001、STUDIO-QUERY-002、STUDIO-QUERY-003、STUDIO-DEMO-001、STUDIO-DEMO-002、STUDIO-DEMO-003、STUDIO-DEMO-004、STUDIO-DEMO-005、STUDIO-DEMO-006、STUDIO-DEMO-007、STUDIO-DEMO-008、QUICK-001、QUICK-002、QUICK-003、QUICK-004、QUICK-005、QUICK-006、QUICK-007、QUICK-008 | PR CI |
| 整理工作區與待確認（ADR-0061） | ORG-025、ORG-026、ORG-027、ORG-028、ORG-029、ORG-030、ORG-031、ORG-032、ORG-033、ORG-034、ORG-035、REV-012、REV-013 | PR CI |
| 分類與選取的複製草稿（ADR-0061、ADR-0063） | ORG-036、ORG-037、REV-014、REV-015、REV-016、REV-017、REV-018、REV-019、ORG-038、EXPLORE-001、EXPLORE-002、EXPLORE-003、EXPLORE-004、EXPLORE-005、ORG-050、ORG-051、ORG-053、ORG-054、ORG-055、ORG-056、ORG-057、OUT-OWNER-001、OUT-OWNER-002、OUT-OWNER-003、OUT-OWNER-004、OUT-OWNER-005、OUT-OWNER-006、OUT-OWNER-007、OUT-OWNER-008、OUT-OWNER-009、OUT-OWNER-010、OUT-SOURCE-001、OUT-SOURCE-002、ORG-052、ORG-SPACE-001、ORG-SPACE-002、ORG-SPACE-003、ORG-SPACE-004、ORG-SPACE-005、ORG-SPACE-006、ORG-SPACE-007、ORG-SPACE-008、LABEL-001、LABEL-002、LABEL-003、LABEL-004、LABEL-005、LABEL-006、LABEL-007、LABEL-008、LABEL-009、LABEL-010、LABEL-011、LABEL-020、LABEL-021、LABEL-022、EXPLORE-006、EXPLORE-007、EXPLORE-008、EXPLORE-010、EXPLORE-011、EXPLORE-009、REV-091、REV-092、REV-093、REV-094、REV-095、REV-096、REV-097、REV-098、REV-099、REV-100、REV-101、REV-102、REV-103、REV-104、REV-105、REV-106、REV-107、REV-108、REV-109、REV-110、REV-111、REV-112、REV-113、REV-114、REV-115、REV-116、REV-117、REV-118、REV-119、REV-120、ORG-039、ORG-040、ORG-041、ORG-042、ORG-043、ORG-044、ORG-045、ORG-046、ORG-047、ORG-048、ORG-049 | PR CI |

## 2. 手動項目

| 條目 | 測試 ID／BLOCKERS | 驗證 |
|---|---|---|
| 外部安全審查（材料見 `docs/security/review-v1.0.md`） | SEC-AUDIT-001、B-20 | 使用者 |
| 真模型、真硬體：M0 實驗、校準、吞吐量、ETA 涵蓋率 | B-1、B-7、B-11、B-13 | 實機 |
| 人臉測試影像授權、真人臉模型 | B-2 | 使用者 |
| Windows 程式碼簽章、SignPath | B-3、B-4 | 使用者 |
| 簽章金鑰（updater、runtime pack） | B-5、B-17 | 使用者 |
| 法規意見（人臉、隱私） | B-6 | 使用者 |
| 帳號：Hugging Face 鏡像、模型釘選、套件管理器上架 | B-8、B-10、B-18 | 使用者 |
| workflow 第一次執行（desktop-build、release-gate、packs、nightly-gpu） | B-12、B-17 | CI |
| 真 AI client 走 MCP stdio 與 OAuth、agent 迴圈紅隊 | B-15、B-16、B-19 | 實機 |
| control plane 實機部署（NAS、反向代理、真 IdP、桌面當 client） | B-19、MU-DEPLOY-002 | 實機 |
| 舊版桌面實際升級到 v1.0（Windows、macOS、Linux 各一台，含 v0.x 資料夾） | MIG-001、MIG-002、UPD-010 | 實機 VM |
| 參考 runner 上的效能門檻（PERF-001 等） | B-13 | 實機 |
| 視覺基準改在釘選的 Playwright 映像產生、人工審閱後提交，再確認 nightly 的 visual 為綠（ADR-0019） | B-21、VIS-001～004、ACT-006 | CI＋使用者 |
| 環境清理（只限雲端 session） | B-14 | — |

## 3. 發版

| 條目 | BLOCKERS | 驗證 |
|---|---|---|
| CHANGELOG：release-please 由 commit 產生；有破壞性變更就要附 `Migration:`（MIG-003），升級說明見 `docs/upgrading-to-1.0.md` | B-9 | 使用者審閱 Release PR |
| 合併 release-please 的 Release PR → 打 tag `v1.0.0` → release-on-tag 與 desktop-build 上傳安裝包和 `latest.json` | B-9、B-20 | 使用者 |
| 發版後：stable 通道收到 1.0.0；beta 使用者不會被降級 | UPD-010 | 實機 |
| 這份清單本身涵蓋所有開放中的 BLOCKERS 與 v1.0 測試 | REL-010 | 雲端（`tools/test_release_checklist.py`） |
