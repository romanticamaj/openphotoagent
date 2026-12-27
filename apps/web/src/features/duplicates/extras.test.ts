import { expect, it } from "vitest";
import type { DuplicateGroup } from "../../lib/api";
import { copyId, extras, listText } from "./extras";

const file = (rel_path: string) => ({ root_alias: "photos", rel_path });
const exact: DuplicateGroup = {
  group_id: "hash:y", reason: "hash", representative: { asset_id: "y" }, reclaimable_bytes: 100,
  members: ["y1.jpg", "y2.jpg"].map((r) => ({ asset_id: "y", source_id: "s", size_bytes: 100, ...file(r) })),
};
const near: DuplicateGroup = {
  group_id: "n1", reason: "near", representative: { asset_id: "x" }, reclaimable_bytes: 100,
  members: [
    { asset_id: "x", size_bytes: 900, ...file("x.jpg"), locations: [file("x.jpg")] },
    { asset_id: "y", size_bytes: 100, ...file("y1.jpg"), locations: [file("y1.jpg"), file("y2.jpg")] },
  ],
};

it("[SRCH-DUP-017] 多出來的檔案每個只算一次；近似的照片放在兩個地方就是兩個檔案", () => {
  expect(extras([exact], {}).map((f) => f.path)).toEqual(["photos/y2.jpg"]);
  expect(extras([exact, near], {}).map((f) => f.path)).toEqual(["photos/y2.jpg", "photos/y1.jpg"]);
  expect(extras([exact, near], {}).reduce((n, f) => n + f.bytes, 0)).toBe(200);
});

it("[SRCH-DUP-017] 改留另一張時，多出來的跟著變；清單寫出留哪張、多的是哪些", () => {
  expect(copyId(exact, exact.members[1])).toBe("s/y2.jpg");
  expect(copyId(near, near.members[1])).toBe("y");
  expect(extras([near], { n1: "y" }).map((f) => f.path)).toEqual(["photos/x.jpg"]);
  expect(listText([near], { n1: "y" }, "保留", "多的")).toBe(["保留\tphotos/y1.jpg", "保留\tphotos/y2.jpg", "多的\tphotos/x.jpg"].join("\n"),
  );
});

it("[SRCH-DUP-023] 回歸：同一個檔案在兩組時，清單不會一處寫保留、另一處寫多的，也不重複列", () => {
  const lines = listText([exact, near], {}, "保留", "多的").split("\n").filter(Boolean);
  expect(lines).toEqual(["多的\tphotos/y2.jpg", "保留\tphotos/x.jpg", "多的\tphotos/y1.jpg"]);
});

it("[SRCH-DUP-025] 只有和保留的那張相近的才算多的；之前清理時特地留下的也不算", () => {
  const m = (id: string, near: string[], held = false) => ({ asset_id: id, size_bytes: 1, near, held, ...file(`${id}.jpg`), locations: [file(`${id}.jpg`)] });
  const g: DuplicateGroup = { group_id: "g", reason: "near", representative: { asset_id: "x" }, reclaimable_bytes: 2, members: [m("x", ["y", "z"]), m("y", ["x"]), m("z", ["x"])] };
  expect(extras([g], {}).map((f) => f.path)).toEqual(["photos/y.jpg", "photos/z.jpg"]);
  expect(extras([g], { g: "y" }).map((f) => f.path)).toEqual(["photos/x.jpg"]); // z is no copy of y
  expect(listText([g], { g: "y" }, "保留", "多的")).toBe("保留\tphotos/y.jpg\n保留\tphotos/z.jpg\n多的\tphotos/x.jpg");
  const held = { ...g, members: [m("x", ["y", "z"]), m("y", ["x"], true), m("z", ["x"])] };
  expect(extras([held], {}).map((f) => f.path)).toEqual(["photos/z.jpg"]);
});

it("[SRCH-DUP-023] 回歸：選來保留的那張已經不在清單裡時，回到代表張，不會整組都寫多的", () => {
  expect(extras([exact], { "hash:y": "s/gone.jpg" }).map((f) => f.path)).toEqual(["photos/y2.jpg"]);
  expect(extras([near], { n1: "gone" }).map((f) => f.path)).toEqual(["photos/y1.jpg", "photos/y2.jpg"]);
});
