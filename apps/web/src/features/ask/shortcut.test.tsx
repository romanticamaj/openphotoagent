// UX audit 155: with the Lightbox open, Ctrl+I opened 問 AI behind the modal and put focus on its hidden field.
import { fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAskShortcut } from "./shortcut";

function Host({ toggle }: { toggle: () => void }) {
  useAskShortcut(toggle);
  return null;
}

afterEach(() => document.body.querySelectorAll("[data-fake-modal]").forEach((el) => el.remove()));

describe("Ctrl+I, the shell's shortcut", () => {
  it("[ASK-UI-071] 回歸：有強制回應的對話框開著時，Ctrl+I 不會在它後面打開問 AI；關掉後照常開關（UX 稽核 155：燈箱開著時焦點跑到看不見的輸入框，Esc 沒反應）", () => {
    const toggle = vi.fn();
    render(<Host toggle={toggle} />);
    const modal = document.createElement("div");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("data-fake-modal", "");
    document.body.append(modal);
    fireEvent.keyDown(modal, { key: "i", ctrlKey: true });
    fireEvent.keyDown(window, { key: "I", metaKey: true });
    expect(toggle).not.toHaveBeenCalled();
    modal.remove();
    const e = new KeyboardEvent("keydown", { key: "i", ctrlKey: true, cancelable: true });
    window.dispatchEvent(e);
    expect(toggle).toHaveBeenCalledTimes(1);
    expect(e.defaultPrevented).toBe(true); // not the browser's own Ctrl+I
    fireEvent.keyDown(window, { key: "i", ctrlKey: true, altKey: true });
    fireEvent.keyDown(window, { key: "i" });
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it("[ASK-UI-071] 不是強制回應的面板（活動）開著時，Ctrl+I 仍然有效", () => {
    const toggle = vi.fn();
    render(<Host toggle={toggle} />);
    const aside = document.createElement("aside");
    aside.setAttribute("role", "dialog");
    aside.setAttribute("aria-modal", "false");
    aside.setAttribute("data-fake-modal", "");
    document.body.append(aside);
    fireEvent.keyDown(window, { key: "i", ctrlKey: true });
    expect(toggle).toHaveBeenCalledTimes(1);
  });
});
