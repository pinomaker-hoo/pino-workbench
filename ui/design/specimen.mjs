const tokens = [
  ["Canvas", "--color-canvas"],
  ["Surface", "--color-surface"],
  ["Text", "--color-text"],
  ["Muted", "--color-muted"],
  ["Action", "--color-action"],
  ["Selection", "--color-selection"],
  ["Success", "--color-success"],
  ["Danger", "--color-danger"],
];
const colors = document.getElementById("color-grid");
for (const [label, token] of tokens) {
  const card = document.createElement("article");
  card.className = "color-card";
  const swatch = document.createElement("div");
  swatch.className = "swatch";
  swatch.style.background = `var(${token})`;
  const content = document.createElement("div");
  const title = document.createElement("strong");
  title.textContent = label;
  const code = document.createElement("code");
  code.textContent = token;
  const value = document.createElement("small");
  content.append(title, code, value);
  card.append(swatch, content);
  colors.append(card);
}
function renderColors() {
  for (const card of colors.children)
    card.querySelector("small").textContent = getComputedStyle(
      card.firstChild,
    ).backgroundColor;
}
function theme(value) {
  document.documentElement.style.colorScheme =
    value === "system" ? "light dark" : value;
  renderColors();
}
document
  .getElementById("theme")
  .addEventListener("change", (e) => theme(e.target.value));
theme("light");
const media = matchMedia("(prefers-color-scheme: dark)");
media.addEventListener("change", renderColors);
for (const n of [1, 2, 3, 4, 5, 6, 8, 10]) {
  const row = document.createElement("div");
  row.className = "space-item";
  const code = document.createElement("code");
  code.textContent = `space-${n} / ${n * 4}px`;
  const bar = document.createElement("span");
  bar.style.width = `var(--space-${n})`;
  row.append(code, bar);
  document.getElementById("space-scale").append(row);
}
for (const button of document.querySelectorAll("[data-demo]"))
  button.addEventListener("click", () => {
    document.getElementById("demo-result").textContent =
      `“${button.dataset.demo}” 버튼을 눌렀습니다. 디자인 시스템 예시입니다.`;
  });
for (const tab of document.querySelectorAll("[role=tab]")) {
  tab.addEventListener("click", () => {
    for (const sibling of tab.parentElement.children)
      sibling.setAttribute("aria-selected", String(sibling === tab));
  });
  tab.addEventListener("keydown", (e) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) return;
    e.preventDefault();
    const tabs = [...tab.parentElement.children],
      index = tabs.indexOf(tab),
      next =
        e.key === "Home"
          ? 0
          : e.key === "End"
            ? tabs.length - 1
            : (index + (e.key === "ArrowRight" ? 1 : -1) + tabs.length) %
              tabs.length;
    tabs[next].focus();
    tabs[next].click();
  });
}
