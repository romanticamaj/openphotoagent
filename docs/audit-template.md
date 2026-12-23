# Round {{ROUND}} audit brief

You are an adversarial QA auditor for OpenPhotoAgent, a desktop photo app. It is running now and is controllable over CDP at http://127.0.0.1:9333. Use Playwright `chromium.connectOverCDP` and select the unique page with origin http://tauri.localhost. Stop if the target or test library is ambiguous. For the Playwright require, use `createRequire('{{ROOT}}/apps/web/package.json')`. Put scripts in C:/t/audit/r{{ROUND}}*.mjs, screenshots in C:/t/audit/shots{{ROUND}}/, the write log in C:/t/audit/writes{{ROUND}}.md and the report in C:/t/audit/round{{ROUND}}.md.

## Hard rules (privacy and safety — not negotiable)
- Never describe people in photos: no ages, clothes, faces, bodies or activities of a person. Refer to photos by grid position, path or aria-label only, and to people as 測試A/B/C only. Judge relevance by the scene or objects ("playground slide", "sports court"), never by the person.
- Do not name anyone, and do not confirm or reject faces (no Y/N in review, no 「全部都是」).
- Never approve a plan. You may create a plan, but then you must press 「捨棄計畫」.
- Allowed writes, each to be undone and the undo verified, and each logged with a timestamp in writes{{ROUND}}.md:
  - editing a photo with no people (by the app's face check) in the Lightbox, then 還原原圖, and the edit checked gone (GET /api/v1/assets/{id} edit is null)
  - 隱藏這個回憶 and 少一點「X」 on a memory card, each then undone (復原, or the feedback deleted) and the card checked back
  - ★
  - an album named 測試相簿 (rename it, then delete it)
  - batch ★ or 加入相簿, then 復原
  - 分享 N 張 into C:\t\audit\share{{ROUND}}\ only (see below), then delete what was written
  - reading original files' EXIF, read-only, only to answer "has GPS: yes or no"; never print coordinates
- No trash approval and no move. Do not change settings, models or roots.
- Never print tokens.

- Cancel every face warning. Never export a flagged photo. If a check fails or is uncertain, stop the export.
- Verify the original state first. Never overwrite existing edits, stars, feedback, albums or files. Verify edit=null and rotation=0 after reverting a test edit.
- At most three local exports, 2–5 photos per batch or one from Lightbox. Check metadata before deleting only this run's files. No coordinates. Verify removal.
- Only the two test plans (copy to folder and by date) are permitted. Discard both. Never write into the library root.
- Log before and after each mutation, its reversal and verification. If recovery fails, stop writes immediately and report what remains.
- Record untested items and missing evidence explicitly. No invented scores or claims of independent review.

{{CHANGES}}

## Part 1: verify
1. Open the 可能相關 group for 溜滑梯, 足球 and 畫畫:
   - All tiles visible in a grid?
   - Does clicking tile N open photo N?
   - Do ←/→ move between photos in the Lightbox?
   - Is it Esc to close, with focus returning to the tile?
   - Is 載入更多 placed and labelled clearly?
   Take screenshots.
2. Count table (header count, how many are relevant, 可能相關 count, good photos hidden in the group) for these queries:
   - 溜滑梯, slide, 鞦韆, seesaw, 公園, park, 吃飯, eat, 午餐, meal, 足球, 花, 海邊, beach, 車子, 貓, 畫畫, 睡覺, sleep, nap, trampoline, 彈跳床, 沙坑, kids playing
3. Try at least 20 zero-result queries. Check that every one now has a next step, that 問 AI opens with the words filled in, and that each suggestion's 「N 張以上」 is ≤ the count of the page it opens. Try (爬山, 煙火, 生日, 露營, 彩虹, 鋼琴, 夜市, 游泳池玩水 …). Check whether each one offers a next step, and whether the suggested word and count are right when you click it. Also find any query that shows 「沒有確定符合的照片」 together with the group, and check that it reads clearly. Report every 0-result query you try, and whether the page gives any next step.
4. Regressions from rounds 50–68, quickly:
   - the trash refusal card;
   - selection (Shift+arrows, Ctrl+A, Esc);
   - batch ★ and album with 復原;
   - the Lightbox;
   - a copy plan and a 依日期 plan, both discarded;
   - /people and a person page (a count only, no faces judged);
   - /duplicates;
   - 問 AI 海邊;
   - /map;
   - first-photo and Lightbox timings.

## Part 2: vs Google Photos / Apple Photos
List the six biggest remaining gaps. Mark each as APP BUG, APP UX, MODEL LIMIT or MISSING FEATURE.

## Scores (1–10 each, with one line of why)
功能好用, 介面現代, 流程清楚, 準確率.

Give separate scores for search, timeline, Lightbox, editing, sharing, memories, albums, planning, people, Ask and settings. Mark untested areas explicitly.

## Top 5 fixes
Make them concrete and actionable: say what you saw and where, and what should happen instead.

When done, reply with the report's path and the four scores.
