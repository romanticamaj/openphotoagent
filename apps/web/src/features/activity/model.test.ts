import { describe, expect, it } from "vitest";
import i18n from "../../lib/i18n";
import { opTypeKey, worthListing } from "./model";
describe("what an operation is called", () => {
  it("[OP-020] 分析資料夾叫「AI 分析」，整理工作仍叫「整理」", () => {
    expect(opTypeKey({ type: "job.label", subject: { kind: "job", id: "j", job_kind: "label" } })).toBe("job.analyze");
    expect(opTypeKey({ type: "job.label", subject: { kind: "job", id: "j", job_kind: "organize" } })).toBe("job.label");
    expect(opTypeKey({ type: "scan" })).toBe("scan");
  });
});

describe("what 「最近完成」 lists", () => {
  it("[VID-PLAY-UI-009] watching a video leaves no row behind; one that could not be prepared does", () => {
    expect(["succeeded", "cancelled", "failed"].map((status) => worthListing({ type: "video.play", status }))).toEqual([false, false, true]);
    expect(worthListing({ type: "scan", status: "succeeded" })).toBe(true);
  });
  it.each(["zh-TW", "en"])("[VID-IDX-002] every status has a word in %s, also while it is stopping", async (language) => {
    await i18n.changeLanguage(language);
    for (const status of ["queued", "waiting", "running", "pausing", "paused", "cancelling", "cancelled", "succeeded", "failed", "interrupted"]) {
      expect(i18n.exists(`activity.status.${status}`), status).toBe(true);
    }
  });
});
