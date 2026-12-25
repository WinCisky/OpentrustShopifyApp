(() => {
  // Public, read-only key: it can only read published reviews.
  const API_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImdqY2xtcHRwdmFlcHlrcGdoYWRsIiwicm9sZSI6ImFub24iLCJpYXQiOjE2NTY3OTQ4OTksImV4cCI6MTk3MjM3MDg5OX0.n-WN4gsTP7HgmXjnupOtu-j0fj2hIiACEhy3NagJZt4";
  const API_URL = "https://gjclmptpvaepykpghadl.supabase.co/rest/v1/shop_reviews";

  // The same star is on opentrust.it and in the app's page.
  const STAR =
    "M10.9 3.26Q12 0.9 13.1 3.26L14.82 6.94Q15.41 8.21 16.8 8.38L20.83 8.87Q23.41 9.19 21.51 10.97L18.54 13.74Q17.52 14.69 17.78 16.07L18.56 20.06Q19.05 22.61 16.78 21.35L13.22 19.38Q12 18.7 10.78 19.38L7.22 21.35Q4.95 22.61 5.44 20.06L6.22 16.07Q6.48 14.69 5.46 13.74L2.49 10.97Q0.59 9.19 3.17 8.87L7.2 8.38Q8.59 8.21 9.18 6.94Z";

  const UNITS = [
    ["year", 31536000],
    ["month", 2592000],
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
  ];

  /** "2 days ago", in the language of the store. */
  function timeSince(date, language) {
    const seconds = Math.max(0, (Date.now() - date.getTime()) / 1000);
    const [unit, length] = UNITS.find((entry) => seconds >= entry[1]) ?? UNITS[UNITS.length - 1];
    return new Intl.RelativeTimeFormat(language, { numeric: "auto" }).format(-Math.floor(seconds / length), unit);
  }

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    // Reviews are written by customers: always text, never HTML.
    if (text) node.textContent = text;
    return node;
  }

  /** For screen readers, which would read the stars one by one. */
  function describe(node, label) {
    node.setAttribute("role", "img");
    node.setAttribute("aria-label", label);
    return node;
  }

  function star(full) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", full ? "opentrust-star" : "opentrust-star opentrust-empty-star");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", STAR);
    svg.append(path);
    return svg;
  }

  function stars(score, texts) {
    const node = describe(element("div", "opentrust-stars"), texts.score.replace("{n}", score));
    node.append(...[1, 2, 3, 4, 5].map((n) => star(n <= score)));
    return node;
  }

  function card(review, texts) {
    const item = element("li", "opentrust-card");
    const more = element("button", "opentrust-more", texts.more);
    more.type = "button";
    more.style.display = "none";
    more.setAttribute("aria-expanded", "false");
    more.addEventListener("click", () => {
      const open = item.classList.toggle("opentrust-open");
      more.textContent = open ? texts.less : texts.more;
      more.setAttribute("aria-expanded", String(open));
    });
    const author = element("div", "opentrust-author");
    author.append(
      element("span", "opentrust-name", review.name),
      element("span", "opentrust-time", timeSince(new Date(review.created_at), texts.language)),
    );
    item.append(stars(review.score, texts), element("div", "opentrust-text", review.description), more, author);
    return item;
  }

  /** Every review carries the same average and total, which count all the reviews of the store. */
  function summary({ average, total }, texts) {
    const score = Number(average).toLocaleString(texts.language, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
    const value = describe(element("div", "opentrust-average"), texts.score.replace("{n}", score));
    const icon = element("span", "opentrust-stars");
    icon.append(star(true));
    value.append(icon, score);
    const count = `${Number(total).toLocaleString(texts.language)} ${Number(total) === 1 ? texts.review : texts.reviews}`;
    return [value, element("div", "opentrust-count", count)];
  }

  async function fetchReviews(shop) {
    const query = new URLSearchParams({
      shop: `eq.${shop}`,
      select: "name,description,score,created_at,average,total",
      order: "created_at.desc",
      limit: "10",
    });
    const response = await fetch(`${API_URL}?${query}`, {
      headers: { apikey: API_KEY, Authorization: `Bearer ${API_KEY}` },
    });
    if (!response.ok) throw new Error(`Reviews not available (${response.status})`);
    return response.json();
  }

  /** Arrows and "read more" appear only where they are needed, which depends on the width. */
  function fit(block, list) {
    const { scrollLeft, clientWidth, scrollWidth } = list;
    const [previous, next] = block.querySelectorAll(".opentrust-arrow");
    block.querySelector(".opentrust-arrows").style.display = scrollWidth > clientWidth + 1 ? "" : "none";
    previous.disabled = scrollLeft < 2;
    next.disabled = scrollLeft + clientWidth > scrollWidth - 2;
    for (const item of list.querySelectorAll(".opentrust-card:not(.opentrust-open)")) {
      const text = item.querySelector(".opentrust-text");
      item.querySelector(".opentrust-more").style.display = text.scrollHeight > text.clientHeight + 1 ? "" : "none";
    }
  }

  async function render(block) {
    if (block.dataset.opentrustReady) return;
    block.dataset.opentrustReady = "true";
    const texts = block.dataset;
    const list = block.querySelector(".opentrust-list");

    const reviews = await fetchReviews(texts.opentrustShop).catch((error) => {
      console.warn("[Opentrust]", error.message);
      return [];
    });
    if (!reviews.length) {
      if (texts.opentrustEditor !== "true") return; // The block stays hidden.
      const placeholder = element("li", "opentrust-card");
      placeholder.append(element("div", "", texts.empty));
      list.replaceChildren(placeholder);
      block.querySelector(".opentrust-header").style.display = "none";
      block.style.display = "";
      return;
    }

    block.querySelector(".opentrust-summary").replaceChildren(...summary(reviews[0], texts));
    list.replaceChildren(...reviews.map((review) => card(review, texts)));
    block.style.display = "";

    const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
    for (const arrow of block.querySelectorAll(".opentrust-arrow"))
      arrow.addEventListener("click", () => list.scrollBy({ left: arrow.dataset.direction * list.clientWidth, behavior }));
    list.addEventListener("scroll", () => fit(block, list), { passive: true });
    new ResizeObserver(() => fit(block, list)).observe(list);
  }

  const renderAll = () => document.querySelectorAll("[data-opentrust-shop]").forEach(render);

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", renderAll);
  else renderAll();
  // The theme editor redraws sections without reloading the page.
  document.addEventListener("shopify:section:load", renderAll);
})();
