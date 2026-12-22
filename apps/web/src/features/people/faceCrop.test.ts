import { describe, expect, it } from "vitest";
import { cropToFace } from "./faceCrop";

describe("a square tile cut towards the face that matched", () => {
  it("[FACE-UI-047] 橫的照片往臉的那一側裁，框跟著臉；臉不會被裁在外面", () => {
    // 400 × 200, a face at the right: a centred square would cut half of it off
    const c = cropToFace([0.8, 0.3, 0.15, 0.4], [400, 200], 100);
    expect(c.width).toBe(200);
    expect(c.left).toBe(-100); // as far right as the photo goes
    expect(c.box).toEqual({ left: 60, top: 30, width: 30, height: 40 });
  });
  it("[FACE-UI-047] 合照裡很小的臉放大到看得到，最多 2 倍，且不露出照片外面", () => {
    const c = cropToFace([0.02, 0.02, 0.04, 0.05], [400, 200], 100);
    expect(c.width).toBe(400);
    expect(c.left).toBeCloseTo(0);
    expect(c.top).toBeCloseTo(0);
    expect(c.box.width).toBeCloseTo(16);
  });
});
