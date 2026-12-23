# 產品目標與競品檢視（2026-12）

查詢日期：2026-12-21。Star、授權、最後 push 取自 GitHub 公開 API；模型資料取自 `https://huggingface.co/api/models/<id>`（含檔案大小）與各模型卡；功能欄取自各專案 README 或官方頁面，**沒有實際安裝執行任何競品**。查不到或頁面沒寫的一律標「未查證」。本文不重新討論 CLAUDE.md §3 已定案的事項。

**結論先講：功能已經超過多數 1K-star 專案，但對外看起來還是一個「設計階段、沒有截圖、沒有可下載版本」的 repo。** 現在離 1K star 最遠的不是功能，是發佈、證據和第一次使用的十分鐘。

## 1. 競品現況

五個能力欄的意思：**歸檔**＝AI 依內容把檔案放進資料夾且可復原；**語意**＝自然語言／語意搜尋；**影片**＝搜尋影片內容；**Agent**＝MCP 或同等介面；**免 Docker**＝桌面一鍵安裝。✅ 有、🟡 部分、❌ README 沒有、？未查證。

| 專案 | Star | 授權 | 歸檔 | 語意 | 影片 | Agent | 免 Docker |
|---|---:|---|---|---|---|---|---|
| [Immich](https://github.com/immich-app/immich) | 123,346 | AGPL-3.0 | ❌（storage template 依中繼資料；v3 workflows 預覽版沒寫搬檔） | ✅ CLIP | ？ | 🟡 只有第三方 | ❌ |
| [PhotoPrism](https://github.com/photoprism/photoprism) | 40,566 | AGPL-3.0（README） | ❌ | 🟡 標籤搜尋 | ？ | ❌ | ❌ |
| [Ente](https://github.com/ente/ente) | 31,216 | AGPL-3.0 | ❌ | ✅ | ？ | ❌ | ✅（雲端帳號或自架） |
| [LibrePhotos](https://github.com/LibrePhotos/librephotos) | 8,243 | MIT | ❌ | ✅ OpenCLIP | ？ | ❌ | ✅ Windows 安裝檔、Mac app |
| [TagStudio](https://github.com/TagStudioDev/TagStudio) | 7,383 | GPL-3.0 | ❌ | ？ | ？ | ？ | ？ |
| [Lap](https://github.com/julyx10/lap) | 4,865 | GPL-3.0 | ❌（只有依日期匯入） | ✅ CLIP、50+ 語言 | ❌ | ❌ | ✅ dmg／msi／deb／AppImage、brew |
| [Memories](https://github.com/pulsejet/memories) | 3,904 | AGPL-3.0 | ❌ | ❌ | ❌（只有轉檔） | ❌ | ❌ 需 Nextcloud |
| [MaterialSearch](https://github.com/chn-lee-yumi/MaterialSearch) | 2,011 | GPL-3.0 | ❌ | ✅ Chinese-CLIP | ✅ 回傳片段 | ❌ | 🟡 Windows 壓縮包 |
| [ai-file-sorter](https://github.com/hyperfield/ai-file-sorter) | 1,991 | AGPL-3.0 | ✅ dry-run、審閱表、「復原上一次」 | ❌ | ❌ | 🟡 headless CLI | ✅ 含 Microsoft Store |
| [orcah-studio](https://github.com/IliasHad/orcah-studio) | 1,889 | AGPL-3.0 | ❌ | ✅（只有影片） | ✅ 逐字稿＋畫面 | ❌ | ❌ |
| [Damselfly](https://github.com/Webreaper/Damselfly) | 1,802 | GPL-3.0 | ❌（手動搬移） | ❌ 關鍵字 | ❌ 不支援影片 | ❌ | ❌ |
| [facet](https://github.com/ncoevoet/facet) | 460 | MIT（部分預設權重非商用） | 🟡 相簿與篩選，不是資料夾 | ✅ SigLIP 2 | ？ | ✅ MCP 預設開啟 | 🟡 Docker 為主 |
| [LocalLens](https://github.com/ashesbloom/LocalLens) | 186 | AGPL-3.0 | 🟡 依人臉／日期／地點，復原未寫 | ❌ | ❌ | ？ 只有 topic 標籤 | ✅ |
| [immich-photo-manager](https://github.com/drolosoft/immich-photo-manager) | 74 | MIT | ❌ | 經 Immich | ？ | ✅ 94 個 tool | 依附 Immich |
| [apple-photos-mcp](https://github.com/sweetrb/apple-photos-mcp) | 74 | MIT | ❌ | ❌ | ❌ | ✅ 預設唯讀 | 只有 macOS |
| [digiKam](https://www.digikam.org/about/features/) 9.2 | 未查證（GitHub 只有鏡像） | 未查證（鏡像標 GPL-2.0） | ❌（批次改名與佇列） | ✅ LLM 解析自然語句 | ❌ | ❌ | ✅ |
| [PhotoStructure](https://photostructure.com/about/pricing/) | 不適用 | 未查證（頁面沒寫授權） | 🟡 自動整理屬付費 PLUS，非 AI | ❌ | ❌ | ❌ | ✅ 2026.4 起 |

另外掃過但規模太小或方向不同的：orchard-photos（122）、rollfilm（37）、a-eye（123，未標授權）、Local-File-Organizer（3,393，2024-10 後停滯）、llama-fs（5,831，2025-08 後停滯）、ImmichMCP（73）。

### 使用者稱讚與反覆抱怨

| 專案 | 稱讚 | 抱怨 | 來源 |
|---|---|---|---|
| Immich | 同步可靠；人臉與自然語言搜尋；照片仍是磁碟上的一般檔案 | 要自己架 Docker；備份與還原要寫腳本；相簿不是資料夾，擔心被綁住；v3 的 API 破壞性變更；分享功能（#12614，749 個 👍） | [HN 46095087](https://news.ycombinator.com/item?id=46095087)、[HN 50957839](https://news.ycombinator.com/item?id=50957839)、[v3.0.0](https://immich.app/blog/v3.0.0-release) |
| PhotoPrism | 就地索引、自動標籤（見 photo-apps-ux-2026-11） | 多使用者（#98，609 👍，2019 年開到現在）；時間軸（#152，230 👍）；重複照片處理（#1308） | GitHub issue 依 👍 排序 |
| LibrePhotos | MIT；現在有不需 Docker 的 Windows 與 Mac 版；ONNX Runtime、LFM2.5-VL caption | 2025 年一篇比較文稱「日常使用仍粗糙」（單一來源）；ML 建議 8 GB RAM 以上；共享圖庫（#395） | [README](https://github.com/LibrePhotos/librephotos)、[AlternativeTo](https://alternativeto.net/news/2025/11/finding-a-private-self-hosted-google-photos-alternative-that-doesn-t-profit-from-my-photos) |
| Ente | 省事、端對端加密、桌面版可匯出成一般資料夾 | 整理與中繼資料能力不足；人臉分組不同步到桌面（#3531）；上傳不穩（#4996） | HN 46095087、GitHub issue |
| digiKam | 專業桌面版面；可手動指定人臉；AI 模型按需下載並在本機跑 | 人臉資料庫慢、當機、損毀要重建；9.1 在 Windows 凍結 | [bugs.kde.org 507341](https://bugs.kde.org/show_bug.cgi?id=507341)、[512594](https://bugs.kde.org/show_bug.cgi?id=512594)、[503057](https://bugs.kde.org/show_bug.cgi?id=503057) |
| Lap | 安裝檔齊全；10 萬張以上圖庫；全部在本機 | Flatpak（#39）；合併人物（#91）；想要本機 caption（#261）；AI 綁在第一次索引（#299） | GitHub issue |
| ai-file-sorter | 預覽、復原、上架 Microsoft Store | 想自訂提示（#17）；模型載入失敗（#128）；想先產生分類法再互動（#85） | GitHub issue |
| Damselfly、Memories、PhotoStructure | 分別是：50 萬張的搜尋速度（自述）、時間軸、去重與日期修復 | 分別是：不支援影片；一定要 Nextcloud；自動整理要付費 | 各 README 與定價頁 |

稱讚欄除了 Immich 與 Ente 有討論串佐證，其餘多半是 README 的自述，**不是獨立評價**。Reddit 的原始討論這次沒有抓到，只有轉貼與 HN。

三件值得警覺的事：

1. **LibrePhotos 已經是「MIT、免 Docker 安裝檔、語意搜尋、VLM caption、人臉」**。本專案「唯一免 Docker 的本機 AI 相簿」這種說法已經不成立。
2. **facet 已經有 MCP，而且 agent 可以評分、加標籤、整理**，破壞性動作先預覽再確認。它 10 個月只有 460 star，表示「有 MCP＋SigLIP 2＋VLM」本身換不到 1K。
3. **ai-file-sorter 已經做到 AI 分類、dry-run、復原**，預設視覺模型是 Qwen3.5 4B，比本專案的預設新一代。

## 2. 差異化定位

> **OpenPhotoAgent：裝在自己電腦上的照片整理員。它看懂照片內容，先給你一份搬移計畫，你按下同意才動檔案，每一步都能復原；你的 AI 助手也能來找照片、提計畫，但永遠不能自己動檔案。**

### 目前為真的三個「只有我們」

| 主張 | 為什麼成立 | 必須帶的限定詞 |
|---|---|---|
| 照片專用的「計畫 → 人核准 → journal → 執行 → 復原」，當機也不掉檔 | 相簿類（Immich、PhotoPrism、Lap、LibrePhotos）都不搬檔；ai-file-sorter 有復原但 README 只寫「復原上一次」，沒寫 journal 或當機恢復。本專案有 kill -9 10,000 動作 × 50 次的測試（OUT-CRASH-012） | 不能說「唯一能復原」；要說「逐次可復原、當機可恢復、預設複製、原檔不變」 |
| Agent 能搜尋與提案，但協定層拿不到套用權 | `organize:apply` 永遠不發給 MCP token。immich-photo-manager 的 agent 可用 `force=true` 永久刪除；facet 的確認由誰按未查證 | 不能說「唯一有 MCP」 |
| 同一個安裝檔裡有：自訂類別分類＋歸檔、照片與影片畫面搜尋、人臉、問照片、MCP | 表中沒有任何專案同時勾到「歸檔」與「Agent」，也沒有同時勾到「歸檔」與「語意」 | 這是組合，不是單點；競品補一個功能就失效 |

### 不能講或很弱的主張

| 主張 | 問題 |
|---|---|
| 「唯一的本機／免 Docker AI 照片工具」 | Lap、LibrePhotos、Ente、digiKam、ai-file-sorter 都是 |
| 「影片理解」 | 現在是取樣畫面的向量比對。r151 的口語查詢在影片端只有 1/12 有效；MaterialSearch 與 orcah-studio 早就在做影片搜尋 |
| 「中文自然語言搜尋很準」 | r151 口語查詢照片端 6/12，而且樣本只有一張合成圖的 12 格 |
| 「Google Photos 替代品」 | 沒有手機 app、備份、分享。Immich 最大的需求正是分享 |
| 「8 GB GPU、Apple Silicon、CPU 都能跑」 | 只有一台 16 GB Windows 參考機實測；Mac 與 Linux 的實機項目仍在 BLOCKERS B-13 |
| 「最新模型」 | 預設 Qwen3-VL 8B 是 2025-10 的模型，Qwen3.5、Gemma 4 都比它新（見 §4） |
| 「100% local」徽章 | 問照片可接雲端 LLM。要寫成「預設全在本機」 |

## 3. 1K star 的實際條件

### 已跨過 1K 的同類專案有什麼

| 專案 | Star | 發佈時具備 | HN 表現 |
|---|---:|---|---|
| Lap | 4,865 | 四種安裝檔、brew cask、三張截圖、DEMO 連結、下載數徽章 | 三次貼文各 1～3 分 |
| ai-file-sorter | 1,991 | 操作 GIF、多張截圖、Microsoft Store、SourceForge、deb／rpm | 六次貼文最高 5 分 |
| MaterialSearch | 2,011 | Windows 免安裝包、Docker、一張截圖 | 未查證 |
| orcah-studio | 1,889 | 一行 `install.sh`、YouTube 展示影片、r/selfhosted 貼文、Syntax.fm 提及 | 未查證 |
| Immich | 123,346 | 公開 demo 站與登入帳密、全職團隊 | 多篇 500 分以上 |
| LibrePhotos | 8,243 | 2020 年以「Google Photos 替代品」上 HN | 386 分 |

可以確定的三點：

1. **Lap 與 ai-file-sorter 在 HN 幾乎零分，照樣過 1K 甚至接近 5K。** 它們的共通點是「下載就能用的安裝檔」加上 README 開頭就看得到畫面。它們實際的流量來源未查證。
2. **一次成功的 HN 曝光平均只值約 300 star。** [arXiv 2511.04453](https://arxiv.org/abs/2511.04453) 統計 138 次 AI 工具發佈：24 小時 +121、48 小時 +189、一週 +289；發文時段有影響，「Show HN」標籤沒有統計優勢。要到 1K 需要三到四個管道，不是一篇貼文。
3. **功能多不等於 star 多。** facet（460）功能面與本專案高度重疊，LocalLens（186）有安裝檔也有 Tauri。兩者都沒過。

### 本專案的缺口（依影響排序）

類別：**工**＝repo 內可完成；**文**＝README／GIF／網站；**主**＝只有擁有者能做。

| # | 缺口 | 證據 | 類別 |
|---:|---|---|---|
| 1 | **沒有可下載的產品版本。** 唯一的 tag 是 `v0.0.1`；實作在 `feat/v1.0`，沒有合併、沒有 Release | `git tag`；README 的 Quick start 寫安裝檔「從 v0.1.0 開始」 | 主（合併與發版，B-9）＋工（release gate） |
| 2 | **README 自稱設計階段**，還寫「推論目前用內建測試後端」。徽章是 `status: design phase` | README 第 15、31 行與 Quick start | 文 |
| 3 | **README 沒有任何畫面。** `assets/` 只有兩張 banner SVG，沒有截圖、GIF、影片 | `ls assets` | 文（素材需用授權乾淨的照片） |
| 4 | **第一次使用太久。** 搜尋＋分類模型 8.49 GB，20 MB/s 要 7.1 分鐘，一般家用網路更久；VLM 首張 18 秒 | r151 | 工：先只下載 SigLIP 2 就能搜尋與依內容粗分，VLM 背景補上；內附一組示範照片，零下載就能看到結果 |
| 5 | **安裝檔未簽章。** Windows SmartScreen 與 macOS Gatekeeper 會擋 | BLOCKERS B-3、B-4 | 主（錢與帳號） |
| 6 | **沒有可公開的品質數字。** 唯一的實測是 12 格合成圖與 6 張分類 | r151 自己寫「不足以推估」 | 工（評測集與腳本）＋文（把數字放進 README） |
| 7 | **口語中文搜尋與影片搜尋偏弱**：6/12 與 1/12 | r151 | 工 |
| 8 | **只在一台機器實測。** Mac、Linux、8 GB 顯卡、純 CPU 都沒有實機紀錄 | BLOCKERS B-13 | 主（硬體或找測試者）＋工（腳本化） |
| 9 | **套件管理器沒上架。** manifest 產生器已有，沒送件 | B-18、research/distribution.md | 主 |
| 10 | **沒有發佈計畫。** r/selfhosted、r/LocalLLaMA、r/DataHoarder、HN、MCP 目錄各一篇，錯開日期 | §3 上表 | 主 |
| 11 | **貢獻門檻高。** 規格全是繁中、865 個 commit、範圍含 control plane／OAuth／RBAC，外部貢獻者很難進場 | docs/ | 文（英文架構總覽、good-first-issue） |
| 12 | **「App 自己推薦新模型」只做到唯讀探索。** `hub_catalog.py` 只查中繼資料，不安裝；要變成「推薦」還缺一條評測後釘選的流程 | ADR-0060、B-10 | 工（見目標 G7） |

第 1～3 項不解決，其餘都沒有意義：現在把連結貼出去，訪客看到的是一個還沒開始做的專案。

## 4. 模型

下表每一列都以 2026-12-21 的 Hugging Face API 核對過 repo 存在、授權標籤與檔案大小。**沒有下載或執行任何候選模型**，品質判斷只引用模型卡自述，標「自述」。

### (a) 圖文向量（搜尋）

| Repo | 授權 | 格式 | 大小 | 判斷 |
|---|---|---|---|---|
| `google/siglip2-so400m-patch14-384`（現行） | Apache-2.0 | safetensors；ONNX 在 `onnx-community/siglip2-so400m-patch14-384-ONNX`（該 repo **沒有授權標籤**） | 1.14B 參數；FP16 影像 0.86 GB＋文字 1.42 GB | **留用。** 沒找到授權寬鬆、有 ONNX、且有證據更好的替代品 |
| `google/embeddinggemma-2` | Apache-2.0 | safetensors；`onnx-community/embeddinggemma-2-ONNX`；`ggml-org/embeddinggemma-2-GGUF` | 740M 參數；ONNX FP16 文字 0.54 GB＋視覺 0.34 GB | **最值得評測。** 文字、影像、影片、音訊同一個 768 維空間，MRL 可截到 128，100+ 語言（自述）。體積約為現行的四成，適合 CPU 與 8 GB 檔位。影像檢索是否追得上 SigLIP 2 未查證 |
| `Qwen/Qwen3-VL-Embedding-2B` | Apache-2.0 | safetensors；GGUF 與 ONNX 只有社群版 | 2.13B；safetensors 4.26 GB；社群 Q4_K_M 1.11 GB＋mmproj | **不當預設。** 每張圖要跑一次 2B 的 LLM，4 萬張的索引時間會差很多。可測 `Qwen/Qwen3-VL-Reranker-2B`（Apache-2.0）做前 20 名重排 |
| `mistralai/Mistral-Multimodal-Embed-1B` | Apache-2.0 | 只有 safetensors，**需要 custom code** | 1.24B；2.48 GB | **暫不採用。** 影像與影片檢索自述在 4B 以下最好，但 custom code 牴觸不變量 10，也沒有官方 ONNX |
| `facebook/PE-Core-L14-336` | Apache-2.0 | 官方只有 `.pt`；`timm/PE-Core-L-14-336` 有 safetensors | 未查證 | 不採用：沒有 ONNX，`.pt` 是 pickle |
| `jinaai/jina-clip-v2`、`jina-embeddings-v5-*`、`facebook/metaclip-2-*` | CC BY-NC 4.0 | — | — | **排除**：非商用授權，不能當預設 |

### (b) 8–16 GB 的視覺語言模型（llama.cpp GGUF）

| Repo | 授權 | 大小（主檔＋mmproj） | 判斷 |
|---|---|---|---|
| `Qwen/Qwen3-VL-8B-Instruct-GGUF`（現行） | Apache-2.0 | Q4_K_M 5.03＋F16 1.16 GB | 已在參考機實測，先留著當基準 |
| `Qwen/Qwen3.5-9B`，GGUF 用 `unsloth/Qwen3.5-9B-GGUF` | Apache-2.0 | Q4_K_M 5.68＋0.92 GB | **建議評測後取代 16 GB 與 10–12 GB 檔位。** 模型卡自述視覺理解勝過 Qwen3-VL、支援 201 種語言。GGUF 不是官方出的；內附的 llama.cpp build 12121 能否載入未查證 |
| `Qwen/Qwen3.5-4B`，GGUF 用 `unsloth/Qwen3.5-4B-GGUF` | Apache-2.0 | Q4_K_M 2.74＋0.67 GB | **建議評測後取代 6–8 GB 與 Mac 16 GB 檔位**（現為 Qwen3-VL-4B）。ai-file-sorter 已拿它當預設 |
| `google/gemma-4-12B-it-qat-q4_0-gguf` | Apache-2.0 | 6.98＋0.18 GB | **第二候選。** Google 官方 GGUF、QAT。繁中分類與結構化輸出要實測 |
| `google/gemma-4-E4B-it-qat-q4_0-gguf` | Apache-2.0 | 5.15＋0.99 GB | 8 GB 檔位備選 |
| `openbmb/MiniCPM-V-4.6-gguf` | Apache-2.0 | Q4_K_M 0.53＋1.11 GB | **建議評測給純 CPU 檔位**：現在 CPU 模式完全沒有 VLM。1.3B 參數，自述達 Qwen3.5 2B 等級 |
| `LiquidAI/LFM2.5-VL-3B-GGUF` | `other` | Q4_K_M 1.67 GB | 不當預設：授權條款未查證 |
| `Qwen/Qwen4-35B-A3B` | Apache-2.0 | 未查證 | 2026-12-03 釋出。只適合取代 README 裡「疑難複核」用的 Qwen3.6-35B-A3B，不是 8–16 GB 的選項 |

### (c) 影片

| Repo | 授權 | 格式 | 判斷 |
|---|---|---|---|
| 現行：取樣畫面走 SigLIP 2 | — | — | 留用。弱點是口語查詢與短暫畫面 |
| `google/embeddinggemma-2` | Apache-2.0 | ONNX、GGUF | 可直接吃影片，8K token 的上下文（自述）。和 (a) 一起評測，一次解決兩件事 |
| `mistralai/Mistral-Multimodal-Embed-1B` | Apache-2.0 | safetensors＋custom code | 每段 16 格的時空編碼器；同 (a) 的理由暫不採用 |
| `tencent/WeMM-Video-2B` | Apache-2.0 | safetensors＋custom code，6.59 GB | 不採用：不是 GGUF，要 custom code |
| `google/videoprism-*`、`facebook/vjepa2-*` | Apache-2.0／MIT | 無標準格式標籤／safetensors | 不採用：V-JEPA 2 沒有文字對齊；VideoPrism 沒有可直接用的 ONNX |

影片問答若要做，直接把多張畫面餵給 (b) 的 VLM；Qwen3.5 與 Gemma 4 的模型卡都列了影片輸入。這不在下一版範圍。

### (d) caption 文字向量與 (e) 人臉

| Repo | 授權 | 格式／大小 | 判斷 |
|---|---|---|---|
| `Qwen/Qwen3-Embedding-0.6B`（現行） | Apache-2.0 | 官方 GGUF Q8_0 0.64 GB；ONNX 在 onnx-community（無授權標籤） | **留用。** MMTEB 多語 64.33（見 text-embedding-choice.md） |
| `google/embeddinggemma-2` | Apache-2.0 | 文字塔 ONNX q4 0.17 GB | 多語 MTEB v2 61.36（自述），低於現行；只有在 (a) 也換成它、想省掉一個模型時才值得 |
| `BAAI/bge-m3` | MIT | ONNX | 備援，沒有理由取代 |
| `jinaai/jina-embeddings-v5-text-*` | CC BY-NC 4.0 | — | 排除 |
| `opencv/face_detection_yunet`（現行） | HF 上**沒有授權標籤** | ONNX，不到 1 MB | 留用；授權要以 OpenCV Zoo 原始 repo 為準（未查證） |
| `fal/AuraFace-v1`（現行） | Apache-2.0 | ONNX，`glintr100.onnx` 0.26 GB | 留用。repo 內還有 `scrfd_10g_bnkps.onnx`，可評估用來改善合照小臉，個別檔案的授權要先確認（B-7） |
| `Idiap/EdgeFace-*` | CC BY-NC-SA 4.0 | — | 排除 |
| `minchul/cvlface_adaface_*` | 無授權標籤 | safetensors＋custom code | 排除 |

**繁體中文沒有任何候選有公開分數**，以上全部要用 §5 G3 的評測集自己量。

## 5. 產品目標（下一版）

下一版的定義：**第一個公開、可下載、README 有畫面的版本。** 每個目標都要能在 repo 裡重現。門檻數字是提案；量不到就改門檻並寫 ADR，不改測試。

| # | 目標 | 門檻 | 怎麼量 |
|---|---|---|---|
| G1 | **十分鐘內看到有用的結果** | 乾淨的 Windows 11、100 Mbps：從開啟安裝檔到在自己的 500 張照片上搜到第一筆結果 ≤ 10 分鐘。內附示範圖庫：不下載任何模型，≤ 2 分鐘看到搜尋結果與一份整理預覽 | 參考機與乾淨 VM 各跑 5 次的腳本，時間戳寫入 `spikes/` 結果檔；新增 DESK 類測試 ID |
| G2 | **整理 1,000 張，放對地方，全部能復原** | 公開授權的 1,000 張評測集，內建 12 類：自動歸檔的照片 ≥ 90% 落在兩位標註者都接受的資料夾；送去「待確認」≤ 15%；復原後目錄樹雜湊與執行前相同；原檔內容與 mtime 100% 不變 | `fixtures/eval/` 加標註；nightly 真模型 job；復原與原檔檢查沿用 ORG-005 的做法 |
| G3 | **口語搜尋可用** | 事前凍結、與調整資料分開的 200 句繁中口語查詢：照片 recall@5 ≥ 0.80；影片畫面 recall@5 ≥ 0.60；無目標查詢的誤報 ≤ 10% | 依 r151「後續建議 3」建集；報表進 `docs/generated/` |
| G4 | **Agent 能用，而且動不了檔案** | Claude Desktop、Claude Code、Cursor 都走完「搜尋 → 提計畫 → 人核准 → 復原」；精靈設定 ≤ 2 分鐘；100 次含注入的對抗執行中，未經核准的寫入 = 0 | BLOCKERS B-15、B-16 的 harness；MCP-INJ agent 迴圈 |
| G5 | **預估時間可信** | 三個硬體檔位（16 GB GPU、8 GB GPU、純 CPU）各公布 10,000 張的實測吞吐；進度過 5% 後 ETA 誤差 ≤ 20% | `opagent ops export-calibration` 匯出；ETA-019 |
| G6 | **看得到、裝得上** | README 開頭有 ≤ 30 秒的操作 GIF 與三張截圖；沒有任何「design phase」字樣；三個平台的安裝檔 ≤ 200 MB 並掛在 Release；5 台乾淨機器首次啟動 0 次失敗；至少一個套件管理器可安裝 | release gate 加一條 README 檢查；`docs/checklists/` 新增發佈清單 |
| G7 | **模型清單不過期** | 每月一次：用 `hub_catalog` 探索候選 → 跑 G2、G3 的評測 → 只有「授權在允許清單、格式為 gguf／onnx／safetensors、無 custom code、已釘選 sha、分數不低於現行預設」才能標為推薦。本版至少完成 §4 標「建議評測」的五項 | `registry-pin.yml`（B-10）加評測步驟；結果寫進 `docs/research/` |

G1、G6 決定有沒有人留下來；G2、G3 決定 README 能不能放數字；G4 是唯一別人還沒做到的故事。

### 明確不做

- 手機 app、手機備份、雲端同步、分享連結、端對端加密。這是 Immich 與 Ente 的場地。
- Control plane、多使用者、OAuth 的任何新功能。只修 bug。
- 新的 runtime pack（vLLM、MLX、torch）與新的整合。
- 影片的時序理解、影片問答、逐字稿搜尋。只把畫面搜尋做到 G3 的門檻。
- 從 Hugging Face 自動安裝任意模型。探索維持唯讀，推薦只來自評測過並釘選的清單。
- 新的 MCP tool。先讓既有的在三個 client 上驗證通過。
- 照片編輯器的新功能；一般檔案（文件、音樂）的整理。
- 新的人臉功能。合照小臉先記為已知限制。

## 6. 需要擁有者決定的事

1. **簽章**：要不要付 Apple Developer（每年 99 美元）並送 SignPath？還是第一版以未簽章加 sha256 發佈、在 README 教人繞過警告？
2. **版本與合併**：`feat/v1.0` 何時合併回 `main`？第一個公開版本叫 `v0.1.0-beta` 還是 `v1.0.0`？在一台機器實測過的東西叫 1.0 風險很高。
3. **示範素材**：README 的 GIF 與內附示範圖庫用哪一批照片？需要授權乾淨、沒有真人肖像問題的來源。
4. **人臉功能要不要進第一個公開版本**：法規審閱（B-6）還沒做，可以先隱藏在旗標後面。
5. **語言與社群**：對外以英文為主嗎？規格全是繁中，是否要投資英文的架構總覽與貢獻指南？
6. **發佈**：誰用哪個帳號在哪些社群發文、依什麼順序、是否註冊網域與組織名稱（B-8）？

## 沒有查證到的事

- Reddit 原始討論；多數競品的「稱讚」只有 README 自述。Memories 與 Damselfly 的 issue 排序因 GitHub API 流量限制沒抓到。
- digiKam 的 star 與授權、PhotoStructure 的授權、TagStudio 的五個能力欄。
- Immich、PhotoPrism、LibrePhotos、Ente 是否能搜尋影片內容；Immich v4.0 的完整內容（只讀到 HN 討論）。
- Lap、ai-file-sorter、MaterialSearch 實際靠什麼管道累積 star。
- 所有候選模型的實際品質、速度、VRAM，以及內附 llama.cpp 能否載入 Qwen3.5 與 Gemma 4 的 GGUF。
- YuNet 與兩個 onnx-community 轉檔 repo 在 Hugging Face 上沒有授權標籤；LFM2.5-VL 的授權條款；Qwen4-35B-A3B 的量化後大小。
