import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { expect, it, vi } from "vitest";

const script = readFileSync(new URL("../extensions/reviews-listings/assets/app.js", import.meta.url), "utf8");

async function run(reviews: unknown[] | Error, editor = false) {
  const { window } = new JSDOM(
    `<div data-opentrust-shop="demo.myshopify.com" data-opentrust-editor="${editor}" style="display: none">
       <ul class="splide__list"></ul></div>`,
    { runScripts: "outside-only" },
  );
  const fetch = vi.fn(async () => {
    if (reviews instanceof Error) throw reviews;
    return { ok: true, json: async () => reviews };
  });
  const mount = vi.fn();
  Object.assign(window, { fetch, Splide: class { on() {} go() {} mount = mount; } });
  window.console.warn = () => {};
  window.eval(script);
  window.document.dispatchEvent(new window.Event("DOMContentLoaded"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  return { block: window.document.querySelector<HTMLElement>("[data-opentrust-shop]")!, fetch, mount };
}

it("shows reviews as text, so HTML inside a review never runs", async () => {
  const attack = `<img src=x onerror="alert(1)">`;
  const { block, fetch, mount } = await run([{ name: attack, description: attack, score: 4, created_at: new Date().toISOString() }]);
  expect(block.querySelector("img")).toBeNull();
  expect(block.querySelector(".content")!.textContent).toBe(attack);
  expect(block.querySelectorAll(".stars .active")).toHaveLength(4);
  expect(block.style.display).toBe("");
  expect(mount).toHaveBeenCalledOnce();
  expect(String((fetch.mock.calls as unknown[][])[0][0])).toContain("shop=eq.demo.myshopify.com");
});

it("stays hidden for customers when there are no reviews or they cannot be loaded", async () => {
  for (const result of [[], new Error("offline")]) {
    const { block, mount } = await run(result);
    expect(block.style.display).toBe("none");
    expect(block.querySelectorAll("li")).toHaveLength(0);
    expect(mount).not.toHaveBeenCalled();
  }
});

it("shows a placeholder in the theme editor", async () => {
  const { block } = await run([], true);
  expect(block.style.display).toBe("");
  expect(block.textContent).toContain("Your reviews will appear here");
});
