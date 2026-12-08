import { card } from "./card.styles.js";

const app = document.querySelector("#app");
if (app) {
  app.innerHTML = `<article class="${card}">Vite, with Tailwind through PostCSS.</article>`;
}
