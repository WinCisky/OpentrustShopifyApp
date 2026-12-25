import { readdirSync, readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { expect, it, vi } from "vitest";
import { TEXTS } from "../app/texts";

const EXTENSION = new URL("../extensions/reviews-listings/", import.meta.url);
const read = (file: string) => readFileSync(new URL(file, EXTENSION), "utf8");
const script = read("assets/app.js");
const review = (values = {}) => ({
  name: "ann•••", description: "Great", score: 4, average: 4.3, total: 30, created_at: new Date(Date.now() - 2 * 864e5).toISOString(), ...values,
});

async function run(reviews: unknown[] | Error, { editor = false, language = "en" } = {}) {
  const { window } = new JSDOM(
    `<div data-opentrust-shop="demo.myshopify.com" data-opentrust-editor="${editor}" data-language="${language}" data-review="review"
       data-reviews="reviews" data-score="{n} out of 5" data-more="More" data-less="Less" data-empty="Nothing yet" style="display: none">
       <div class="opentrust-header"><div class="opentrust-summary"></div>
         <div class="opentrust-arrows"><button class="opentrust-arrow"></button><button class="opentrust-arrow"></button></div></div>
       <ul class="opentrust-list"></ul></div>`,
    { runScripts: "outside-only" },
  );
  const fetch = vi.fn(async () => {
    if (reviews instanceof Error) throw reviews;
    return { ok: true, json: async () => reviews };
  });
  Object.assign(window, { fetch, matchMedia: () => ({ matches: false }), ResizeObserver: class { observe() {} } });
  window.console.warn = () => {};
  window.eval(script);
  window.document.dispatchEvent(new window.Event("DOMContentLoaded"));
  await new Promise((resolve) => setTimeout(resolve, 20));
  const block = window.document.querySelector<HTMLElement>("[data-opentrust-shop]")!;
  return { block, fetch, text: (selector: string) => block.querySelector(selector)?.textContent };
}

it("shows reviews as text, so HTML inside a review never runs", async () => {
  const attack = `<img src=x onerror="alert(1)">`;
  const { block, fetch, text } = await run([review({ name: attack, description: attack })]);
  expect(block.querySelector("img")).toBeNull();
  expect(text(".opentrust-text")).toBe(attack);
  expect(text(".opentrust-name")).toBe(attack);
  expect(block.style.display).toBe("");
  expect(String((fetch.mock.calls as unknown[][])[0][0])).toContain("shop=eq.demo.myshopify.com");
});

it("shows stars, average and dates in the language of the store", async () => {
  const { block, text } = await run([review(), review({ score: 1 })], { language: "it" });
  const shown = [...block.querySelectorAll(".opentrust-card .opentrust-stars")].map((stars) => [
    stars.getAttribute("aria-label"),
    ...[...stars.children].map((star) => !star.classList.contains("opentrust-empty-star")),
  ]);
  expect(shown).toEqual([["4 out of 5", true, true, true, true, false], ["1 out of 5", true, false, false, false, false]]);
  expect(text(".opentrust-average")).toBe("4,3");
  expect(block.querySelectorAll(".opentrust-average svg")).toHaveLength(1);
  expect(text(".opentrust-count")).toBe("30 reviews");
  expect(text(".opentrust-time")).toBe("l’altro ieri");
  expect((await run([review({ total: 1 })])).text(".opentrust-count")).toBe("1 review");
});

it("stays hidden for customers when there are no reviews or they cannot be loaded", async () => {
  for (const result of [[], new Error("offline")]) {
    const { block } = await run(result);
    expect(block.style.display).toBe("none");
    expect(block.querySelectorAll("li")).toHaveLength(0);
  }
});

it("shows a placeholder in the theme editor", async () => {
  const { block, text } = await run([], { editor: true });
  expect(block.style.display).toBe("");
  expect(text(".opentrust-list")).toBe("Nothing yet");
});

const locales = readdirSync(new URL("locales/", EXTENSION));

it("has every setting of the theme editor in English and in Italian", () => {
  const block = read("blocks/classic.liquid");
  const schema = block.slice(block.indexOf("{% schema %}"));
  const used = [...schema.matchAll(/"t:reviews\.(\w+)"/g)].map(([, key]) => key).sort();
  expect(schema.match(/"(name|label|content)"/g)).toHaveLength(used.length);
  const files = locales.filter((name) => name.endsWith(".schema.json"));
  expect(files.sort()).toEqual(["en.default.schema.json", "it.schema.json"]);
  for (const file of files) expect(Object.keys(JSON.parse(read(`locales/${file}`)).reviews).sort(), file).toEqual(used);
  // The app's page tells the merchant which block to look for, and the editor's sidebar has room for 25 characters.
  for (const [language, file] of [["en", files[0]], ["it", files[1]]] as const) {
    const { name } = JSON.parse(read(`locales/${file}`)).reviews;
    expect(TEXTS[language].themeHelp).toContain(`"${name}"`);
    expect(name.length).toBeLessThan(25);
  }
});

it("has every text in every language", () => {
  const used = [...read("blocks/classic.liquid").matchAll(/'reviews\.(\w+)' \| t/g)].map(([, key]) => key).sort();
  for (const file of locales.filter((name) => !name.endsWith(".schema.json"))) {
    const texts: Record<string, string> = JSON.parse(read(`locales/${file}`)).reviews;
    expect(Object.keys(texts).sort(), file).toEqual(used);
    expect(texts.score, file).toContain("{n}");
  }
});
