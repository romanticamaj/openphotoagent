import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../../lib/api";
import i18n from "../../lib/i18n";
import { AssignmentStatus } from "./ModelAssignment";
import { ModelCard, ModelsPage } from "./ModelsPage";

const mocks = vi.hoisted(() => ({ select: vi.fn(), status: vi.fn(), model: vi.fn() }));
const current = {
  id: "q4", key: "vision@q4", pin_state: "pinned", trust_remote_code: false, runtime: "llama.cpp",
  verification: "verified", selection_modes: ["auto", "cpu"], installation: { id: "one", status: "installed" },
  assignment: { tasks: ["caption", "tag", "classify"], mode:"auto", device:"Vulkan1" },
  size_bytes: 8000000, size_estimated: false, vram_gb: { weights: 4 }, ram_gb: 8,
  compat: { level: "ok", reasons: [] }, perf: { basis:"prior", prior:null },
};
const other = { ...current, id: "q8", key:"vision@q8", assignment:null, selection_modes:["auto"] };
const broken = { ...other, id:"bad", key:"vision@bad", verification:"corrupt", selection_modes:[],
  installation:{id:"bad", status:"corrupt"} };
const model = {
  id:"vision", kind:"vlm", display_name:"Local VLM", capabilities:["caption","tag","classify"], license:{spdx:"Apache-2.0"},
  best_variant:"q8", variants:[other,current,broken],
};
const idle = { revision:"rev1", checking:false, busy:false, issue:null, request:null };
const pending = {id:"next", status:"pending", mode:"cpu", variant:current.key, code:null};
vi.mock("@tanstack/react-router", () => ({ Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
vi.mock("./CaptionIndex", () => ({ CaptionIndex: () => null }));
vi.mock("../../lib/api", async (orig) => ({
  ...(await orig<typeof import("../../lib/api")>()),
  api: {
    roots: async () => [{ worker_id: "w", alias: "photos", mode: "ro" }],
    model: mocks.model, models: async () => ({items:[model]}),
    recommendation: async () => ({ mode:"standard",combo:{ variants:[other.key], download_bytes:0 } }),
    operations: async () => [], faceSettings: async () => ({ enabled:false }),
    modelSelection: mocks.status, selectModel:mocks.select,
  },
}));

function page(list = false) {
  const client = new QueryClient({ defaultOptions: {queries:{retry:false}} });
  render(<QueryClientProvider client={client}>{list ? <ModelsPage/> : <ModelCard modelId="vision"/>}</QueryClientProvider>);
  return client;
}

beforeEach(async () => {
  await i18n.changeLanguage("zh-TW");
  vi.resetAllMocks();
  mocks.select.mockResolvedValue({request_id:"next"});
  mocks.status.mockResolvedValue(idle);
  mocks.model.mockResolvedValue(model);
});

describe("verified desktop assignment", () => {
  it("[MDL-ASSIGN-007] 清單區分建議版本和已指派版本，不把指派當成已載入",async()=>{
    page(true);
    const row = await screen.findByRole("row",{name:/Local VLM/});
    expect(row.textContent).toMatch(/推薦.*q8/);
    expect(row.textContent).toMatch(/已指派.*q4.*Vulkan1/);
    expect(row.textContent).not.toContain("已載入");
  });
  it("[MDL-ASSIGN-007] 區分目前、可選和損壞狀態，支援 CPU 的版本才有 CPU 選項",async()=>{
    page();
    const selector = await screen.findByLabelText("辨識版本");
    expect(within(selector).getAllByRole("option")).toHaveLength(2);
    expect(screen.getByTestId("variant-q4").textContent).toMatch(/已指派.*描述.*標籤.*分類.*Vulkan1/);
    expect(screen.getByTestId("variant-q8").textContent).toContain("已核驗");
    expect(screen.getByTestId("variant-bad").textContent).toContain("核驗失敗");
    expect(screen.getByTestId("variant-bad").textContent).not.toContain("可用");
    expect(within(screen.getByLabelText("運算裝置")).getAllByRole("option")).toHaveLength(2);
    fireEvent.change(selector,{target:{value:other.key}});
    expect(within(screen.getByLabelText("運算裝置")).getAllByRole("option")).toHaveLength(1);
    expect(mocks.select).not.toHaveBeenCalled();
  });
  it("[MDL-ASSIGN-007] 搜尋模型需重建索引，不提供切換表單",async()=>{
    mocks.model.mockResolvedValue({...model,kind:"embedding",variants:[current]});
    page();
    expect(await screen.findByText(/重建.*索引/)).toBeTruthy();
    expect(screen.queryByLabelText("運算裝置")).toBeNull();
    expect(mocks.status).not.toHaveBeenCalled();
  });
  it("[MDL-ASSIGN-008] 明確確認後用版本號提交，輪詢同一請求，成功更新後不對其他請求顯示成功",async()=>{
    let finish!: (x:unknown) => void;
    mocks.status.mockImplementation((_worker,id) => id ? new Promise((resolve) => { finish = resolve; }) : Promise.resolve(idle));
    page();
    const mode = await screen.findByLabelText("運算裝置");
    fireEvent.change(mode,{target:{value:"cpu"}});
    expect(mocks.select).not.toHaveBeenCalled();
    expect(screen.getByText(/下個工作.*首次辨識/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button",{name:"套用設定"}));
    await waitFor(()=>expect(mocks.select).toHaveBeenCalledWith("w",{variant:current.key,mode:"cpu",expected:"rev1"}));
    await waitFor(()=>expect(mocks.status).toHaveBeenCalledWith("w","next"));
    expect(screen.getByText(/正在切換/)).toBeTruthy();
    await act(async()=>finish({...idle,revision:"next",request:{...pending,status:"selected"}}));
    expect(await screen.findByText(/已套用.*下個工作/)).toBeTruthy();
    await waitFor(()=>expect(mocks.model.mock.calls.length).toBeGreaterThan(1));
  });
  it("[MDL-ASSIGN-008] 舊回覆和別台機器的結果不能取代這次操作",async()=>{
    mocks.status.mockImplementation(async(_worker,id)=>id?{...idle,revision:"other",request:{...pending,id:"other",status:"selected"}}:idle);
    page();
    fireEvent.change(await screen.findByLabelText("運算裝置"),{target:{value:"cpu"}});
    fireEvent.click(screen.getByRole("button",{name:"套用設定"}));
    expect(await screen.findByText(/狀態已改變/)).toBeTruthy();
    expect(screen.queryByText(/已套用/)).toBeNull();
  });
  it("[MDL-ASSIGN-008] 忙碌不傳送，原釘選遺失時明示需重裝或另選",async()=>{
    mocks.status.mockResolvedValue({...idle,busy:true,issue:"MODEL_VERIFICATION_FAILED"});
    page();
    expect(await screen.findByText(/重新安裝.*其他版本/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("運算裝置"),{target:{value:"cpu"}});
    const button = screen.getByRole("button",{name:"套用設定"});
    expect(button.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(button);
    expect(mocks.select).not.toHaveBeenCalled();
    expect(screen.getByText(/工作完成/)).toBeTruthy();
  });
  it("[MDL-ASSIGN-008] 提交後的忙碌衝突不假裝成功",async()=>{
    mocks.select.mockRejectedValue(new ApiError(409,{code:"MODEL_SELECTION_BUSY"}));
    page();
    fireEvent.change(await screen.findByLabelText("運算裝置"),{target:{value:"cpu"}});
    fireEvent.click(screen.getByRole("button",{name:"套用設定"}));
    expect(await screen.findByText(/工作完成/)).toBeTruthy();
    expect(screen.queryByText(/已套用/)).toBeNull();
  });
});

it("[MDL-UI-030] 回歸：「尚未核驗」說接下來會怎樣（原本只有這四個字，像警告又沒有下一步）", () => {
  const v = { ...other, verification: "unknown" } as unknown as Parameters<typeof AssignmentStatus>[0]["variant"];
  const view = render(<AssignmentStatus variant={v} />);
  expect(view.container.textContent).toBe("已下載，還沒核對檔案。會自動核對，最晚在下次開啟 app 時完成。");
  view.rerender(<AssignmentStatus variant={{ ...v, pin_state: "unpinned" }} />); // nothing to compare it with: never promised
  expect(view.container.textContent).toBe("已下載。這個版本沒有可以比對的檔案指紋，所以不會標為已核驗。");
});
