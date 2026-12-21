import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";
import { Button } from "./Button";

it("[SHELL-013] 共用的 Button 有三個尺寸：沒寫就是 md（36 px），sm 32、lg 44；高度來自 btn-sm／btn-md／btn-lg，不是每頁自己的樣式", () => {
  render(<><Button>a</Button><Button size="sm">b</Button><Button size="lg">c</Button></>);
  const cls = (name: string) => screen.getByRole("button", { name }).className.split(" ");
  expect(cls("a")).toEqual(expect.arrayContaining(["btn", "btn-md"]));
  expect(cls("b")).toEqual(expect.arrayContaining(["btn", "btn-sm"]));
  expect(cls("c")).toEqual(expect.arrayContaining(["btn", "btn-lg"]));
  expect(cls("b")).not.toContain("btn-md");
});
