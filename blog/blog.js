(() => {
  const toolbar = document.querySelector(".filters");
  const notices = document.getElementById("results");
  const buttons = toolbar.querySelectorAll("button");
  const posts = [...document.querySelectorAll(".item")];

  for (const button of buttons) {
    button.addEventListener("click", () => {
      const mode = button.dataset.filter;
      for (const tab of buttons) tab.setAttribute("aria-pressed", String(button === tab));
      for (const item of posts) item.hidden = mode !== "all" && item.dataset.kind !== mode;
      const count = posts.filter((item) => !item.hidden).length;
      notices.textContent =
        mode === "all" ? "All posts" : count + (mode === "series" ? " series" : " articles");
    });
  }
  toolbar.hidden = false;

  const viewer = document.querySelector(".viewer");
  if (typeof viewer.showModal !== "function") return;
  const control = document.querySelector("#zoom-control").content.firstElementChild;
  const stage = viewer.querySelector(".image-stage");
  const caption = viewer.querySelector("#viewer-label");

  for (const post of posts) {
    const figure = post.querySelector("figure");
    const graphic = figure.firstElementChild;
    const title = post.querySelector("h2").textContent;
    const trigger = control.cloneNode(true);
    trigger.setAttribute("aria-label", "Enlarge figure from " + title);
    trigger.addEventListener("click", () => {
      stage.replaceChildren(graphic.cloneNode(true));
      caption.textContent = post.querySelector(".author").textContent + " · " + title;
      viewer.showModal();
    });
    figure.append(trigger);
  }

  viewer.querySelector(".close").addEventListener("click", () => viewer.close());
  viewer.addEventListener("click", (event) => {
    if (event.target === viewer) viewer.close();
  });
  viewer.addEventListener("close", () => stage.replaceChildren());
})();
