import { renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { pageTitleKey, usePageArrival } from "./pageTitle";

describe("each page says where you are (audit round 89)", () => {
  it("[VID-UI-017] keeps focus inside video filters on query changes, and in the search field, but still announces navigation", async () => {
    vi.useFakeTimers();
    const main = document.createElement("main");
    main.id = "main";
    main.innerHTML = '<h1>影片</h1><div class="film-filters"><input type="date"><input type="checkbox"></div><form role="search"><input type="search"></form>';
    document.body.append(main);
    const [date, visual, search] = main.querySelectorAll("input");
    const heading = main.querySelector("h1")!;
    const t = (key: string) => key === "nav.videos" ? "影片" : "搜尋";
    const h = renderHook(({ path }) => usePageArrival(path, t), { initialProps: { path: "/videos" } });
    try {
      date.focus();
      h.rerender({ path: "/videos?to=2026-12-01" });
      expect(document.activeElement).toBe(date);
      visual.focus();
      heading.textContent = "影片搜尋";
      h.rerender({ path: "/videos?visual=false" });
      await vi.advanceTimersByTimeAsync(1200);
      expect(document.activeElement).toBe(visual);
      expect(document.title).toBe("影片搜尋 — OpenPhotoAgent");
      search.focus();
      heading.textContent = "影片";
      h.rerender({ path: "/videos?q=sea" });
      expect(document.activeElement).toBe(search); // the next search is typed right away; the count is announced (ADR-0089)
      date.focus();
      heading.textContent = "搜尋";
      h.rerender({ path: "/search?q=sea" });
      expect(document.activeElement).toBe(heading);
      date.focus();
      heading.textContent = "影片";
      h.rerender({ path: "/videos" });
      expect(document.activeElement).toBe(heading);
    } finally {
      h.unmount();
      main.remove();
      vi.useRealTimers();
    }
  });
  it("[VIEW-054] 回歸：視窗標題跟著頁面；換頁後焦點到頁面標題（驗證第 89 輪：標題從不變、焦點在 BODY）", () => {
    expect(pageTitleKey("/")).toBe("nav.photos");
    expect(pageTitleKey("/explore")).toBe("nav.explore");
    expect(pageTitleKey("/people/abc")).toBe("nav.people");
    expect(pageTitleKey("/search")).toBe("nav.search");
    expect(pageTitleKey("/nowhere")).toBeNull();
    const main = document.createElement("main");
    main.id = "main";
    const h1 = document.createElement("h1");
    h1.textContent = "分類";
    main.appendChild(h1);
    document.body.appendChild(main);
    const h = renderHook(({ path }) => usePageArrival(path, (k) => ({ "nav.explore": "分類", "nav.photos": "照片" })[k] ?? k), { initialProps: { path: "/" } });
    expect(document.title).toBe("照片 — OpenPhotoAgent");
    h.rerender({ path: "/explore" });
    expect(document.title).toBe("分類 — OpenPhotoAgent");
    expect(document.activeElement).toBe(h1);
    main.remove();
  });
});

describe("the new page's heading, not the old one (audit round 90)", () => {
  it("[VIEW-056] 回歸：換頁時等新頁面的標題出現再移焦點，視窗標題用它的文字（驗證第 90 輪：焦點到將被移除的舊標題，掉到 BODY）", async () => {
    vi.useFakeTimers();
    const main = document.createElement("main");
    main.id = "main";
    const old = document.createElement("h1");
    old.textContent = "分類";
    main.appendChild(old);
    document.body.appendChild(main);
    const t = (k: string) => ({ "nav.explore": "分類", "nav.search": "搜尋" })[k] ?? k;
    const h = renderHook(({ path }) => usePageArrival(path, t), { initialProps: { path: "/explore" } });
    h.rerender({ path: "/search" });
    expect(document.activeElement).not.toBe(old); // the old page's heading is on its way out
    const fresh = document.createElement("h1");
    fresh.textContent = "2026 的手工";
    old.replaceWith(fresh);
    await vi.advanceTimersByTimeAsync(200);
    expect(document.activeElement).toBe(fresh);
    expect(document.title).toBe("2026 的手工 — OpenPhotoAgent");
    main.remove();
    vi.useRealTimers();
  });
});

describe("arriving after a reload (audit round 91)", () => {
  it("[VIEW-057] 回歸：第一頁的標題稍後才畫出時也記得它；標題文字之後才變好，視窗標題跟著變（驗證第 91 輪：重新整理後 0/33）", async () => {
    vi.useFakeTimers();
    const main = document.createElement("main");
    main.id = "main";
    document.body.appendChild(main);
    const t = (k: string) => ({ "nav.explore": "分類", "nav.search": "搜尋" })[k] ?? k;
    const h = renderHook(({ path }) => usePageArrival(path, t), { initialProps: { path: "/explore" } });
    const first = document.createElement("h1"); // the first page draws its heading after the hook ran
    first.textContent = "分類";
    main.appendChild(first);
    await vi.advanceTimersByTimeAsync(200);
    h.rerender({ path: "/search" });
    await vi.advanceTimersByTimeAsync(60);
    expect(document.activeElement).not.toBe(first);
    const next = document.createElement("h1");
    next.textContent = "2026 的activity.crafts";
    first.replaceWith(next);
    await vi.advanceTimersByTimeAsync(100);
    expect(document.activeElement).toBe(next);
    next.textContent = "2026 的手工"; // the names arrive a moment later
    await vi.advanceTimersByTimeAsync(100);
    expect(document.title).toBe("2026 的手工 — OpenPhotoAgent");
    main.remove();
    vi.useRealTimers();
  });
});

describe("people remember the person you came from, only from them (audit rounds 94-95)", () => {
  it("[VIEW-058] 回歸：到人物以外的頁面就忘了上次看的人，從側欄進人物時焦點到標題（驗證第 94～95 輪：焦點到上次看的人物卡）", () => {
    window.sessionStorage.setItem("opa.people.last", "p1");
    const t = (k: string) => k;
    const h = renderHook(({ path }) => usePageArrival(path, t), { initialProps: { path: "/people/p1" } });
    expect(window.sessionStorage.getItem("opa.people.last")).toBe("p1"); // back to the wall finds it
    h.rerender({ path: "/explore" });
    expect(window.sessionStorage.getItem("opa.people.last")).toBeNull();
  });
});

describe("a page that places focus itself keeps it (audit round 96)", () => {
  it("[VIEW-059] 回歸：頁面自己把焦點放在主內容裡（回到人物牆時的那張卡），不再被標題搶走；只換查詢的網址也更新視窗標題（驗證第 96 輪）", async () => {
    vi.useFakeTimers();
    const main = document.createElement("main");
    main.id = "main";
    const h1 = document.createElement("h1");
    h1.textContent = "人物";
    const card = document.createElement("button");
    main.append(h1, card);
    document.body.appendChild(main);
    const t = (k: string) => ({ "nav.people": "人物", "nav.search": "搜尋" })[k] ?? k;
    const h = renderHook(({ path }) => usePageArrival(path, t), { initialProps: { path: "/people/p1" } });
    h1.remove(); // the wall is being drawn
    h.rerender({ path: "/people" });
    card.focus(); // the wall focuses the person you came from, ~10 ms
    await vi.advanceTimersByTimeAsync(50);
    main.prepend(h1); // its heading, ~55 ms
    await vi.advanceTimersByTimeAsync(200);
    expect(document.activeElement).toBe(card);
    h1.textContent = "2026 的手工";
    h.rerender({ path: "/search?tag=activity.crafts&year=2026" });
    await vi.advanceTimersByTimeAsync(200);
    expect(document.title).toBe("2026 的手工 — OpenPhotoAgent");
    main.remove();
    vi.useRealTimers();
  });
});

describe("a page with no heading (audit round 104)", () => {
  it("[VIEW-060] 回歸：新頁面沒有標題時，視窗標題是頁面名稱，不留上一頁的（驗證第 104 輪：回到照片，標題還是相簿）", async () => {
    vi.useFakeTimers();
    const main = document.createElement("main");
    main.id = "main";
    const old = document.createElement("h1");
    old.textContent = "相簿";
    main.appendChild(old);
    document.body.appendChild(main);
    const t = (k: string) => ({ "nav.albums": "相簿", "nav.photos": "照片" })[k] ?? k;
    const h = renderHook(({ path }) => usePageArrival(path, t), { initialProps: { path: "/albums" } });
    h.rerender({ path: "/" });
    await vi.advanceTimersByTimeAsync(20);
    old.remove(); // the timeline draws no heading of its own
    await vi.advanceTimersByTimeAsync(200);
    expect(document.title).toBe("照片 — OpenPhotoAgent");
    main.remove();
    vi.useRealTimers();
  });
});

describe("the next search is typed right after the last (phone, 2026-12-25)", () => {
  it("[VIEW-167] 回歸：在搜尋結果頁按清除、或接著打下一個詞，焦點留在搜尋框，不會過一秒被標題搶走；送出後仍到標題", async () => {
    vi.useFakeTimers();
    const main = document.createElement("main");
    main.id = "main";
    main.innerHTML = "<h1>「海邊」的搜尋結果</h1>";
    const form = document.createElement("form");
    form.setAttribute("role", "search");
    form.innerHTML = '<input type="search" value="海邊">';
    document.body.append(form, main);
    const box = form.querySelector("input")!;
    const h1 = main.querySelector("h1")!;
    const h = renderHook(({ path }) => usePageArrival(path, () => "搜尋"), { initialProps: { path: "/search?q=海邊" } });
    try {
      await vi.advanceTimersByTimeAsync(2100);
      box.focus();
      box.value = ""; // 「清除搜尋」
      h.rerender({ path: "/search?q=" });
      await vi.advanceTimersByTimeAsync(1500);
      expect(document.activeElement).toBe(box);
      box.value = "山";
      h.rerender({ path: "/search?q=" + encodeURIComponent("山") });
      await vi.advanceTimersByTimeAsync(300);
      box.value = "山上"; // typing goes on while the answer comes
      await vi.advanceTimersByTimeAsync(1500);
      expect(document.activeElement).toBe(box);
      h.rerender({ path: "/search?q=" + encodeURIComponent("山上") });
      await vi.advanceTimersByTimeAsync(1500);
      expect(document.activeElement).toBe(h1); // sent, and nothing more typed: the results are where to be
      box.focus();
      box.value = "2024"; // the address keeps digits in quotes
      h.rerender({ path: "/search?q=%222024%22" });
      await vi.advanceTimersByTimeAsync(1500);
      expect(document.activeElement).toBe(h1);
    } finally {
      h.unmount();
      form.remove();
      main.remove();
      vi.useRealTimers();
    }
  });
});
