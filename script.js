(() => {
  const root = document.documentElement;
  const themeToggle = document.querySelector(".theme-toggle");
  const themeColor = document.querySelector('meta[name="theme-color"]');
  const systemTheme = window.matchMedia("(prefers-color-scheme: dark)");
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const supportsObserver = "IntersectionObserver" in window;

  if (supportsObserver && !reducedMotion.matches) {
    root.classList.add("motion-ready");
    const revealItems = [...document.querySelectorAll(".reveal")];
    const revealObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          entry.target.addEventListener(
            "transitionend",
            () => entry.target.style.setProperty("will-change", "auto"),
            { once: true },
          );
          entry.target.classList.add("is-visible");
          revealObserver.unobserve(entry.target);
        });
      },
      { threshold: 0.08, rootMargin: "0px 0px -4% 0px" },
    );

    revealItems.forEach((item) => {
      const siblings = [...(item.parentElement?.children ?? [])].filter((child) =>
        child.classList.contains("reveal"),
      );
      const siblingIndex = Math.max(0, siblings.indexOf(item));
      item.style.setProperty("--reveal-delay", `${Math.min(siblingIndex, 2) * 60}ms`);
      revealObserver.observe(item);
    });

    const heroVisual = document.querySelector(".hero-visual");
    if (heroVisual) {
      const heroObserver = new IntersectionObserver(
        ([entry]) => heroVisual.classList.toggle("is-in-view", entry.isIntersecting),
        { rootMargin: "120px 0px" },
      );
      heroObserver.observe(heroVisual);
    }
  }

  const updateThemeControls = () => {
    const isLight = root.dataset.theme === "light";
    themeToggle?.setAttribute("aria-pressed", String(isLight));
    themeToggle?.setAttribute(
      "aria-label",
      isLight ? "Switch to dark mode" : "Switch to light mode",
    );
    themeColor?.setAttribute("content", isLight ? "#f6f9fb" : "#050d16");
  };

  updateThemeControls();

  systemTheme.addEventListener?.("change", (event) => {
    let hasSavedTheme = false;
    try {
      const savedTheme = localStorage.getItem("specula-theme");
      hasSavedTheme = savedTheme === "light" || savedTheme === "dark";
    } catch (_) {}

    if (hasSavedTheme) return;
    root.dataset.theme = event.matches ? "dark" : "light";
    updateThemeControls();
  });

  themeToggle?.addEventListener("click", () => {
    const nextTheme = root.dataset.theme === "light" ? "dark" : "light";
    root.dataset.theme = nextTheme;
    try {
      localStorage.setItem("specula-theme", nextTheme);
    } catch (_) {}
    updateThemeControls();
  });

  const copyText = async (value) => {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(value);
      return;
    }

    const fallback = document.createElement("textarea");
    fallback.value = value;
    fallback.setAttribute("readonly", "");
    fallback.style.position = "fixed";
    fallback.style.opacity = "0";
    document.body.appendChild(fallback);
    fallback.select();
    const copied = document.execCommand("copy");
    fallback.remove();
    if (!copied) throw new Error("Copy unavailable");
  };

  const builder = document.querySelector("[data-command-builder]");
  if (builder) {
    const modeButtons = [...builder.querySelectorAll("[data-builder-mode]")];
    const agentButtons = [...builder.querySelectorAll("[data-builder-agent]")];
    const installerButtons = [...builder.querySelectorAll("[data-builder-installer]")];
    const sourceButtons = [...builder.querySelectorAll("[data-builder-source]")];
    const installConfigRows = [...builder.querySelectorAll("[data-install-config]")];
    const runConfigRows = [...builder.querySelectorAll("[data-run-config]")];
    const command = builder.querySelector("[data-generated-command]");
    const hints = builder.querySelectorAll("[data-installer-help], [data-source-help]");
    const copyButton = builder.querySelector("[data-copy-target]");
    const copyLabel = [...copyButton.childNodes];
    let resetTimer;

    const resetCopy = () => {
      if (resetTimer === undefined) return;
      window.clearTimeout(resetTimer);
      resetTimer = undefined;
      copyButton.replaceChildren(...copyLabel);
    };

    copyButton.addEventListener("click", async () => {
      const text = command.textContent;
      let feedback;
      try {
        await copyText(text);
        feedback = "Copied ✓";
      } catch (_) {
        feedback = "Copy failed";
      }
      if (text !== command.textContent) return;
      window.clearTimeout(resetTimer);
      copyButton.textContent = feedback;
      resetTimer = window.setTimeout(resetCopy, 1600);
    });

    // Install commands follow README.md#setup and docs/Usage.md#install in specular-org/Specular;
    // keep them in sync. The site adds the virtual environment steps for pip.
    const installers = {
      pipx: ["pipx install specular-cli"],
      uv: ["uv tool install specular-cli"],
      pip: [
        "python3 -m venv .venv",
        ". .venv/bin/activate",
        "python -m pip install specular-cli",
      ],
    };
    let mode = "install";
    let installer = "pipx";
    let agent = "claude-code";
    let source = "working";

    const selectButton = (buttons, selected) => {
      buttons.forEach((button) => {
        const value =
          button.dataset.builderMode ??
          button.dataset.builderInstaller ??
          button.dataset.builderAgent ??
          button.dataset.builderSource;
        button.setAttribute("aria-pressed", String(value === selected));
      });
    };

    // Keep prompts out of the copied text. A multi-line invocation gets one prompt.
    const showCommands = (...commands) => {
      command.replaceChildren();
      commands.forEach((line, index) => {
        const [name] = line.split(" ", 1);
        const executable = document.createElement("span");
        executable.textContent = name;
        if (index) command.append("\n");
        command.append(executable, line.slice(name.length));
      });
    };

    const renderCommand = () => {
      resetCopy();
      const isRun = mode === "run";
      installConfigRows.forEach((row) => {
        row.hidden = isRun;
      });
      runConfigRows.forEach((row) => {
        row.hidden = !isRun;
      });
      hints.forEach((hint) => {
        hint.hidden = isRun
          ? hint.dataset.sourceHelp !== source
          : hint.dataset.installerHelp !== installer;
      });

      if (!isRun) {
        showCommands(...installers[installer], "specular setup");
        return;
      }

      const options = [];
      if (agent !== "claude-code") options.push(`--agent=${agent}`);
      if (source === "keep") options.push("--keep-original");
      options.push("--artifact=/path/to/repo");
      showCommands(["specular run mysys", ...options].join(" \\\n  "));
    };

    modeButtons.forEach((button) => {
      button.addEventListener("click", () => {
        mode = button.dataset.builderMode;
        selectButton(modeButtons, mode);
        renderCommand();
      });
    });

    installerButtons.forEach((button) => {
      button.addEventListener("click", () => {
        installer = button.dataset.builderInstaller;
        selectButton(installerButtons, installer);
        renderCommand();
      });
    });

    agentButtons.forEach((button) => {
      button.addEventListener("click", () => {
        agent = button.dataset.builderAgent;
        selectButton(agentButtons, agent);
        renderCommand();
      });
    });

    sourceButtons.forEach((button) => {
      button.addEventListener("click", () => {
        source = button.dataset.builderSource;
        selectButton(sourceButtons, source);
        renderCommand();
      });
    });

    renderCommand();
  }

  document.querySelectorAll("[data-copy]").forEach((button) => {
    button.addEventListener("click", async () => {
      const previous = button.innerHTML;
      try {
        await copyText(button.dataset.copy ?? "");
        button.textContent = "Copied ✓";
      } catch (_) {
        button.textContent = "Copy failed";
      }
      window.setTimeout(() => {
        button.innerHTML = previous;
      }, 1600);
    });
  });
})();
