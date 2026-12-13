const PRESS_TARGETS = [
  ".icon-btn",
  ".menu-toggle",
  ".card__shelf",
  ".btn",
  ".card__poster",
  ".download-option",
  ".download-quality",
  ".episode-chip",
  ".trailer-card",
  ".shelf-arrow",
  ".shelf-item__poster",
].join(", ");

/**
 * Add the glass ripple/press effect to interactive surfaces.
 * Safe to call on pages that do not load the full site shell.
 */
export function initPress() {
  if (document.documentElement.dataset.pressReady === "true") return;
  document.documentElement.dataset.pressReady = "true";

  document.addEventListener("pointerdown", (event) => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const target = event.target instanceof Element
      ? event.target.closest(PRESS_TARGETS)
      : null;
    if (!target || target.disabled) return;

    const rect = target.getBoundingClientRect();
    const ripple = document.createElement("span");
    ripple.className = "glass-ripple";
    ripple.setAttribute("aria-hidden", "true");
    ripple.style.left = `${event.clientX - rect.left}px`;
    ripple.style.top = `${event.clientY - rect.top}px`;
    ripple.style.setProperty(
      "--ripple-scale",
      Math.min(28, Math.max(7, (Math.max(rect.width, rect.height) / 14) * 1.15)).toFixed(1)
    );
    target.appendChild(ripple);
    ripple.addEventListener("animationend", () => ripple.remove(), { once: true });
  });
}
