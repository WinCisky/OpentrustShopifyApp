(() => {
  // Public, read-only key: it can only read published reviews.
  const API_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImdqY2xtcHRwdmFlcHlrcGdoYWRsIiwicm9sZSI6ImFub24iLCJpYXQiOjE2NTY3OTQ4OTksImV4cCI6MTk3MjM3MDg5OX0.n-WN4gsTP7HgmXjnupOtu-j0fj2hIiACEhy3NagJZt4";
  const API_URL = "https://gjclmptpvaepykpghadl.supabase.co/rest/v1/shop_reviews";

  const UNITS = [
    ["year", 31536000],
    ["month", 2592000],
    ["day", 86400],
    ["hour", 3600],
    ["minute", 60],
  ];

  function timeSince(date) {
    const seconds = Math.max(0, (Date.now() - date.getTime()) / 1000);
    for (const [unit, length] of UNITS) {
      const count = Math.floor(seconds / length);
      if (count >= 1) return `${count} ${unit}${count > 1 ? "s" : ""} ago`;
    }
    return "just now";
  }

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    // Reviews are written by customers: always text, never HTML.
    if (text) node.textContent = text;
    return node;
  }

  function slide(review) {
    const item = element("li", "splide__slide review");
    const stars = element("div", "stars");
    for (let i = 1; i <= 5; i++) stars.append(element("span", i <= review.score ? "active" : "", "★"));
    item.append(
      stars,
      element("div", "content", review.description),
      element("div", "name", review.name),
      element("div", "time", timeSince(new Date(review.created_at))),
    );
    return item;
  }

  async function fetchReviews(shop) {
    const query = new URLSearchParams({
      shop: `eq.${shop}`,
      select: "name,description,score,created_at",
      order: "created_at.desc",
      limit: "10",
    });
    const response = await fetch(`${API_URL}?${query}`, {
      headers: { apikey: API_KEY, Authorization: `Bearer ${API_KEY}` },
    });
    if (!response.ok) throw new Error(`Reviews not available (${response.status})`);
    return response.json();
  }

  async function render(block) {
    if (block.dataset.opentrustReady) return;
    block.dataset.opentrustReady = "true";
    const list = block.querySelector(".splide__list");
    const inEditor = block.dataset.opentrustEditor === "true";

    const reviews = await fetchReviews(block.dataset.opentrustShop).catch((error) => {
      console.warn("[Opentrust]", error.message);
      return [];
    });
    if (reviews.length) {
      list.replaceChildren(...reviews.map(slide));
    } else if (inEditor) {
      const placeholder = element("li", "splide__slide review");
      placeholder.append(element("div", "content", "Your reviews will appear here. Customers see nothing until you receive the first one."));
      list.replaceChildren(placeholder);
    } else {
      return; // No reviews: the block stays hidden.
    }

    block.style.display = "";
    const splide = new window.Splide(block, {
      type: reviews.length > 3 ? "loop" : "slide",
      focus: "center",
      arrows: false,
      drag: "free",
      snap: true,
      perPage: 3,
      gap: 10,
      breakpoints: { 1040: { perPage: 2 }, 640: { perPage: 1 } },
    });
    splide.on("click", (clicked) => splide.go(clicked.index));
    splide.mount();
  }

  const renderAll = () => document.querySelectorAll("[data-opentrust-shop]").forEach(render);

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", renderAll);
  else renderAll();
  // The theme editor redraws sections without reloading the page.
  document.addEventListener("shopify:section:load", renderAll);
})();
