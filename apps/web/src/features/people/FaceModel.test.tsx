// 「加強孩子辨識」: an optional face model, taken only by someone who accepts its terms (07 §1.4, ADR-0085).
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../lib/api";
import { formatDate } from "../../lib/dates";
import i18n from "../../lib/i18n";

const s = vi.hoisted(() => ({ settings: vi.fn(), choose: vi.fn(), ops: vi.fn(), pause: vi.fn(), resume: vi.fn(), cancel: vi.fn(), people: vi.fn() }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  api: { faceSettings: s.settings, chooseFaceModel: s.choose, operations: s.ops, pauseOp: s.pause, resumeOp: s.resume, cancelOp: s.cancel, people: s.people },
}));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => <a href={to}>{children}</a>,
  useNavigate: () => vi.fn(),
}));

import { FaceModelHint, FaceModelNote } from "./FaceModel";
import { FaceSettingsPage, PeoplePage } from "./PeoplePage";

const KIDS = "insightface-buffalo-l";
type Model = Record<string, unknown>;
const settings = (model: Model = {}, kids: Model = {}) => ({
  enabled: true, prompt_dismissed: true, workspace_name: "w", worker_purge_pending: false, space_id: 1,
  model: {
    id: "auraface-v1", name: "AuraFace", license: "Apache-2.0", switching: null, previous: null,
    choices: [
      { id: "auraface-v1", name: "AuraFace", installed: true, accepted: true, size_bytes: 260e6 },
      { id: KIDS, name: "InsightFace buffalo_l", installed: false, accepted: false, size_bytes: 288621354, license_url: "https://github.com/deepinsight/insightface#from-the-api", estimate: { photos: 85220, low_s: 7300, high_s: 17000 }, ...kids },
    ],
    ...model,
  },
});
const op = (status: string, more: Model = {}) => ({ id: "op1", type: "face.reembed", status, subject: {}, progress: { done: 1, total: 4 }, waiting_reason: null, error: null, ...more });
const moving = (more: Model = {}) => ({ operation_id: "op1", phase: "reembedding", done: 1, total: 9, paused: false, ...more });
const steps = (c: HTMLElement) => within(within(c).getByRole("list", { name: "步驟" })).getAllByRole("listitem").map((x) => x.dataset.step);
/** the operations the server lists, by type */
let listed: ReturnType<typeof op>[] = [];
const ui = (node: React.ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
  return qc;
};
const card = () => screen.findByTestId("face-model");
const accept = async () => {
  const c = within(await card());
  fireEvent.click(c.getByRole("checkbox"));
  fireEvent.click(c.getByRole("button", { name: "同意並下載" }));
};

beforeEach(async () => {
  await i18n.changeLanguage("zh-TW");
  vi.resetAllMocks();
  localStorage.clear();
  listed = [];
  s.ops.mockImplementation(async (q: string) => listed.filter((o) => q.includes(`type=${o.type}`)));
  s.people.mockResolvedValue({ people: [], others: 0, merge_suggestions: [] });
  s.settings.mockResolvedValue(settings());
});

describe("an optional face model for children", () => {
  it("[FACE-UI-086] 說清楚好處、限制、代價與條款；沒勾選不下載，不用也一樣容易", async () => {
    ui(<FaceSettingsPage />);
    const c = await card();
    expect(within(c).getByRole("heading", { name: "加強孩子辨識" })).toBeTruthy();
    expect(c.textContent).toMatch(/隔了幾年/); // what it does not solve
    expect(c.textContent).toMatch(/約 27\d MB|約 28\d MB/);
    expect(c.textContent).toMatch(/重新計算/);
    expect(c.textContent).toMatch(/不能用於商業用途/);
    expect(c.textContent).not.toMatch(/buffalo|onnx|w600k/i);
    expect(within(c).getByRole("link", { name: /條款/ }).getAttribute("href")).toMatch(/^https:\/\/github\.com\/deepinsight\/insightface/);
    // [FACE-UI-094] the link is the API's, and how long it takes is said before anyone agrees
    expect(within(c).getByRole("link", { name: /條款/ }).getAttribute("href")).toBe("https://github.com/deepinsight/insightface#from-the-api");
    expect(c.textContent).toMatch(/85,220 張照片，大約 2～5 小時，在背景進行/);
    const go = within(c).getByRole("button", { name: "同意並下載" });
    expect(go.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(go);
    expect(s.choose).not.toHaveBeenCalled();
    const no = within(c).getByRole("button", { name: "不用，維持原本的" });
    expect(no.className).toContain("btn-md");
    fireEvent.click(no);
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "再看看" }));
    expect(screen.getByRole("checkbox")).toBeTruthy();
    expect(s.choose).not.toHaveBeenCalled();
    });

  it("[FACE-UI-094] 沒有估計就不說時間；不是 https 的連結不顯示", async () => {
    s.settings.mockResolvedValue(settings({}, { estimate: null, license_url: "javascript:alert(1)" }));
    ui(<FaceSettingsPage />);
    const c = await card();
    expect(c.textContent).not.toMatch(/大約/);
    expect(c.textContent).toMatch(/重新計算/);
    expect(within(c).queryByRole("link", { name: /條款/ })).toBeNull();
  });

  it("[FACE-UI-086] 人臉關閉，或沒有這個選擇時，沒有這張卡", async () => {
    s.settings.mockResolvedValue({ ...settings(), enabled: false });
    ui(<FaceSettingsPage />);
    await screen.findByRole("button", { name: "開啟人臉辨識" });
    expect(screen.queryByTestId("face-model")).toBeNull();
    cleanup();
    s.settings.mockResolvedValue(settings({ choices: [] }));
    ui(<FaceSettingsPage />);
    await screen.findByRole("button", { name: "停用人臉辨識" });
    expect(screen.queryByTestId("face-model")).toBeNull();
  });

  it("[FACE-UI-087] 同意後一次就開始：下載和重新計算都由伺服器接著做；連按不會送兩次", async () => {
    s.choose.mockImplementation(async () => {
      s.settings.mockResolvedValue(settings({ switching: moving({ phase: "downloading", done: 100e6, total: 288621354 }) }));
      return { operation_id: "op1" };
    });
    ui(<FaceSettingsPage />);
    await accept();
    fireEvent.click(screen.getByRole("button", { name: "同意並下載" }));
    const c = await card();
    await waitFor(() => expect(steps(c)).toEqual(["now", "next", "next"]));
    expect(s.choose).toHaveBeenCalledTimes(1);
    expect(s.choose).toHaveBeenCalledWith(KIDS, true);
    expect(c.textContent).toMatch(/95 MB／275 MB|100 MB／289 MB/);
  });

  it("[FACE-UI-087] [FACE-UI-106] 已下載：不說要下載；同意過也重新勾選", async () => {
    s.settings.mockResolvedValue(settings({}, { installed: true, accepted: true }));
    s.choose.mockResolvedValue({ operation_id: "op1" });
    ui(<FaceSettingsPage />);
    const c = await card();
    expect(c.textContent).not.toMatch(/MB/);
    expect(within(c).getByRole<HTMLInputElement>("checkbox").checked).toBe(false);
    fireEvent.click(within(c).getByRole("checkbox"));
    fireEvent.click(within(c).getByRole("button", { name: "同意並開始" }));
    await waitFor(() => expect(s.choose).toHaveBeenCalledWith(KIDS, true));
  });

  it("[FACE-UI-106] 小字說是哪個模型、從哪裡來；沒有照片要算就不說時間；取消後勾選框是空的", async () => {
    s.settings.mockResolvedValue(settings({}, { model_name: "InsightFace buffalo_l", source: "github.com/deepinsight/insightface", estimate: { photos: 0, low_s: 5, high_s: 40 } }));
    s.choose.mockImplementation(async () => {
      s.settings.mockResolvedValue(settings({ switching: moving({ phase: "downloading" }) }, { accepted: true }));
      return { operation_id: "op1" };
    });
    s.cancel.mockImplementation(async () => void s.settings.mockResolvedValue(settings({}, { accepted: true })));
    ui(<FaceSettingsPage />);
    const c = await card();
    expect(within(c).getByTestId("face-model-source").textContent).toBe("InsightFace buffalo_l · github.com/deepinsight/insightface");
    expect(c.textContent).not.toMatch(/0 張照片/);
    await accept();
    fireEvent.click(await within(c).findByRole("button", { name: "取消，維持原本的" }));
    const box = await within(c).findByRole<HTMLInputElement>("checkbox");
    expect(box.checked).toBe(false);
    expect(within(c).getByRole("button", { name: "同意並下載" }).getAttribute("aria-disabled")).toBe("true");
  });

  it("[FACE-UI-106] 暫停時不說「會在背景繼續」；下載的數字跟著工作走", async () => {
    s.settings.mockResolvedValue(settings({ switching: moving({ phase: "downloading", done: 0, total: 288621354, paused: true }) }));
    ui(<FaceSettingsPage />);
    const c = await card();
    await within(c).findByRole("button", { name: "繼續" });
    expect(c.textContent).not.toMatch(/會在背景繼續/);
    expect(c.textContent).toMatch(/已暫停.*按「繼續」/);
    cleanup();
    s.settings.mockResolvedValue(settings({ switching: moving({ phase: "downloading", done: 0, total: 288621354 }) }));
    listed = [op("running", { type: "model.download", subject: { id: `${KIDS}@onnx-fp32` }, progress: { done: 120e6, total: 288621354 } })];
    ui(<FaceSettingsPage />);
    await waitFor(() => expect(screen.getByTestId("face-model").textContent).toMatch(/120 MB／289 MB|114 MB／275 MB/));
  });

  it("[FACE-UI-088] 步驟、張數、剩餘時間；可以暫停、繼續、取消", async () => {
    const now = { phase: "reembedding", done: 12340, total: 85220 };
    s.settings.mockResolvedValue(settings({ switching: moving(now) }));
    listed = [op("running", { eta: { state: "rough", p50_s: 1200 } })];
    ui(<FaceSettingsPage />);
    const c = await card();
    expect(steps(c)).toEqual(["done", "now", "next"]);
    expect(c.querySelector("[aria-current=step]")?.textContent).toContain("重新計算");
    await waitFor(() => expect(c.textContent).toMatch(/12,340／85,220 張臉，剩約 20 分鐘/));
    expect(within(c).queryByRole("checkbox")).toBeNull();
    fireEvent.click(within(c).getByRole("button", { name: "暫停" }));
    await waitFor(() => expect(s.pause).toHaveBeenCalledWith("op1"));
    fireEvent.click(within(c).getByRole("button", { name: "取消，維持原本的" }));
    await waitFor(() => expect(s.cancel).toHaveBeenCalledWith("op1"));
    cleanup();
    s.settings.mockResolvedValue(settings({ switching: moving({ ...now, paused: true }) }));
    ui(<FaceSettingsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "繼續" }));
    await waitFor(() => expect(s.resume).toHaveBeenCalledWith("op1"));
  });

  it("[FACE-UI-089] 失敗時說原因，並可以再試；原本的照常使用", async () => {
    s.settings.mockResolvedValue(settings({}, { accepted: true }));
    listed = [op("failed", { error: { code: "NET_UNREACHABLE", params: { host: "github.com" } } })];
    s.choose.mockResolvedValue({ operation_id: "op2" });
    ui(<FaceSettingsPage />);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(i18n.t("errors.NET_UNREACHABLE.title", { host: "github.com" }));
    expect(alert.textContent).toContain("原本的辨識方式照常使用");
    fireEvent.click(within(alert).getByRole("button", { name: "再試一次" }));
    await waitFor(() => expect(s.choose).toHaveBeenCalledWith(KIDS, false));
  });

  it("[FACE-UI-089] 下載是另一個工作：最後一次下載失敗也說，之後成功了就不再說", async () => {
    s.settings.mockResolvedValue(settings({}, { accepted: true }));
    const download = { type: "model.download", subject: { id: `${KIDS}@onnx-fp32` } };
    listed = [op("cancelled", { id: "01" }), op("failed", { ...download, id: "02", error: { code: "NET_UNREACHABLE", params: { host: "github.com" } } }), op("failed", { ...download, id: "03", subject: { id: "other@q4" }, error: { code: "DL_NOT_FOUND" } })];
    ui(<FaceSettingsPage />);
    expect((await screen.findByRole("alert")).textContent).toContain(i18n.t("errors.NET_UNREACHABLE.title", { host: "github.com" }));
    cleanup();
    listed = [...listed, op("succeeded", { ...download, id: "04" })];
    ui(<FaceSettingsPage />);
    await card();
    await waitFor(() => expect(s.ops).toHaveBeenCalledTimes(4));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("[FACE-UI-089] 錯誤缺少內容時不露出 {host}", async () => {
    listed = [op("failed", { error: { code: "NET_UNREACHABLE" } })];
    ui(<FaceSettingsPage />);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).not.toContain("{");
    expect(alert.textContent).toContain("沒有換成");
  });

  it("[FACE-UI-088] 等待時說在等什麼", async () => {
    s.settings.mockResolvedValue(settings({ switching: moving() }));
    listed = [op("waiting", { waiting_reason: "SOURCE_OFFLINE" })];
    ui(<FaceSettingsPage />);
    const c = await card();
    await waitFor(() => expect(c.textContent).toContain("照片所在的資料夾現在連不到"));
  });

  it("[FACE-UI-089] 不能開始時（磁碟不足）說原因與下一步", async () => {
    s.choose.mockRejectedValue(new ApiError(409, { detail: { code: "DISK_INSUFFICIENT_MODELS", params: { req: 1, free: 0 }, fixes: [{ id: "free_space", type: "action" }] } }));
    ui(<FaceSettingsPage />);
    await accept();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(i18n.t("errors.DISK_INSUFFICIENT_MODELS.title"));
    expect(within(alert).getByRole("link").getAttribute("href")).toBe("/system/doctor");
  });

  it("[FACE-UI-090] 換的期間，人物頁用一行說目前是原本的結果", async () => {
    s.settings.mockResolvedValue(settings({ switching: moving() }));
    ui(<PeoplePage />);
    expect((await screen.findByTestId("face-model-note")).textContent).toMatch(/目前的結果來自原本的辨識方式/);
  });

  it("[FACE-UI-091] 換好後說一次，名字都保留；7 天內可以換回", async () => {
    const until = new Date(Date.now() + 6 * 864e5).toISOString();
    s.settings.mockResolvedValue(settings({ id: KIDS, previous: { id: "auraface-v1", until } }, { installed: true, accepted: true }));
    s.choose.mockResolvedValue({});
    ui(<FaceModelNote />);
    const note = await screen.findByTestId("face-model-note");
    expect(note.textContent).toContain("已換成新的辨識方式，你命名和確認過的都保留");
    fireEvent.click(within(note).getByRole("button", { name: "換回原本的" }));
    await waitFor(() => expect(s.choose).toHaveBeenCalledWith("auraface-v1", false));
    fireEvent.click(within(note).getByRole("button", { name: "知道了" }));
    expect(screen.queryByTestId("face-model-note")).toBeNull();
    cleanup();
    ui(<><FaceModelNote /><FaceSettingsPage /></>);
    // said once; the way back stays in settings
    expect(await screen.findByRole("button", { name: "換回原本的" })).toBeTruthy();
    expect(screen.queryByTestId("face-model-note")).toBeNull();
  });

  it("[FACE-UI-091] 過了 7 天：說換回要重新計算", async () => {
    s.settings.mockResolvedValue(settings({ id: KIDS, previous: null }, { installed: true, accepted: true }));
    ui(<><FaceModelNote /><FaceSettingsPage /></>);
    expect(await screen.findByRole("button", { name: "換回原本的（要重新計算）" })).toBeTruthy();
    expect(screen.queryByTestId("face-model-note")).toBeNull();
  });

  it("[FACE-UI-092] 建議：只說一次、可以關掉；已在用、正在換或說過不用就不說", async () => {
    ui(<FaceModelHint />);
    const hint = await screen.findByTestId("face-model-hint");
    expect(within(hint).getByRole("link").getAttribute("href")).toBe("/settings/faces");
    fireEvent.click(within(hint).getByRole("button", { name: "不用" }));
    expect(screen.queryByTestId("face-model-hint")).toBeNull();
    const none = async (key?: string) => {
      cleanup();
      if (key) localStorage.setItem(key, "1");
      ui(<FaceModelHint />);
      await act(async () => {});
      expect(screen.queryByTestId("face-model-hint")).toBeNull();
    };
    await none(); // another person: said already
    localStorage.clear();
    s.settings.mockResolvedValue(settings({ id: KIDS }));
    await none();
    s.settings.mockResolvedValue(settings({ switching: moving() }));
    await none();
    s.settings.mockResolvedValue(settings());
    await none("opa.faces.model.no");
  });
});

describe("the way back, before and after (review round 166)", () => {
  it("[FACE-UI-114] 同意之前就說可以換回、多久、名字會保留；模型是誰做的和條款在一起，都在勾選之前", async () => {
    ui(<FaceSettingsPage />);
    const c = await card();
    expect(c.textContent).toMatch(/換好後 7 天內可以馬上換回.*之後.*重新計算/);
    expect(c.textContent).toMatch(/命名和確認過的都會保留/);
  });

  it("[FACE-UI-114] 換好後說到哪一天之前可以馬上換回", async () => {
    const until = new Date(Date.now() + 5 * 86400e3);
    s.settings.mockResolvedValue(settings({ id: KIDS, previous: { id: "auraface-v1", until: until.toISOString() } }, { installed: true, accepted: true }));
    ui(<FaceSettingsPage />);
    const c = await card();
    await within(c).findByRole("button", { name: "換回原本的" });
    expect(c.textContent).toContain(`${formatDate(until, "dateTime", "zh-TW")}前可以馬上換回`);
  });

  it("[FACE-UI-114] 進度的時間說是已經過的；取消後說已取消", async () => {
    s.settings.mockResolvedValue(settings({ switching: moving() }));
    listed = [op("running", { active_ms: 6000 })];
    s.cancel.mockResolvedValue({});
    ui(<FaceSettingsPage />);
    const c = await card();
    await waitFor(() => expect(within(c).getByTestId("elapsed").textContent).toMatch(/^已經過 /));
    s.settings.mockResolvedValue(settings());
    fireEvent.click(within(c).getByRole("button", { name: "取消，維持原本的" }));
    await waitFor(() => expect(c.textContent).toContain("已取消，維持原本的辨識方式"));
  });
});
