const QUALITY_KEY = "anime-library:quality";

export const QUALITY_OPTIONS = [
  { value: "auto", label: "Auto" },
  { value: "hd1080", label: "1080p" },
  { value: "hd720", label: "720p" },
  { value: "large", label: "480p" },
  { value: "medium", label: "360p" },
];

const QUALITY_LABELS = {
  highres: "4320p",
  hd2880: "2880p",
  hd2160: "2160p",
  hd1440: "1440p",
  hd1080: "1080p",
  hd720: "720p",
  large: "480p",
  medium: "360p",
  small: "240p",
  tiny: "144p",
  default: "Auto",
};

let apiPromise = null;

function loadYouTubeAPI() {
  if (window.YT && window.YT.Player) return Promise.resolve(window.YT);
  if (apiPromise) return apiPromise;

  apiPromise = new Promise((resolve, reject) => {
    const previous = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (typeof previous === "function") previous();
      resolve(window.YT);
    };

    if (!document.querySelector("script[data-youtube-api]")) {
      const script = document.createElement("script");
      script.src = "https://www.youtube.com/iframe_api";
      script.async = true;
      script.dataset.youtubeApi = "1";
      script.onerror = () => reject(new Error("Could not load the YouTube player."));
      document.head.appendChild(script);
    }

    window.setTimeout(() => {
      if (window.YT && window.YT.Player) resolve(window.YT);
      else reject(new Error("The YouTube player timed out."));
    }, 12000);
  });

  return apiPromise;
}

function getPreferredQuality() {
  try {
    const value = localStorage.getItem(QUALITY_KEY);
    return QUALITY_OPTIONS.some((option) => option.value === value) ? value : "auto";
  } catch {
    return "auto";
  }
}

function setPreferredQuality(value) {
  try {
    localStorage.setItem(QUALITY_KEY, value);
  } catch {
    /* storage unavailable */
  }
}

function formatTime(seconds) {
  const safe = Math.max(0, Math.floor(Number(seconds) || 0));
  const minutes = Math.floor(safe / 60);
  return `${minutes}:${String(safe % 60).padStart(2, "0")}`;
}

export function showPlayerFallback({ root, videoId, message = "This trailer can't be played right now." }) {
  if (!root) return;
  const fallback = root.querySelector("#player-fallback");
  const poster = root.querySelector("#player-poster");
  const controls = root.querySelector("#player-controls");
  const menu = root.querySelector("#quality-menu");

  if (controls) controls.hidden = true;
  if (menu) menu.hidden = true;
  if (poster) poster.classList.add("is-hidden");

  if (fallback) {
    fallback.hidden = false;
    fallback.innerHTML = `
      <h2>Trailer unavailable</h2>
      <p>${message}</p>
      ${
        videoId
          ? `<a class="btn btn--gold" href="https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}" target="_blank" rel="noopener noreferrer">Open on YouTube ↗</a>`
          : ""
      }
    `;
  }
}

export async function initTrailerPlayer({ root, videoId }) {
  const YT = await loadYouTubeAPI();

  const poster = root.querySelector("#player-poster");
  const toggle = root.querySelector('[data-player="toggle"]');
  const mute = root.querySelector('[data-player="mute"]');
  const fullscreen = root.querySelector('[data-player="fullscreen"]');
  const seek = root.querySelector("#player-seek");
  const currentEl = root.querySelector("[data-time-current]");
  const durationEl = root.querySelector("[data-time-duration]");
  const qualityBtn = root.querySelector("#quality-btn");
  const qualityLabel = root.querySelector("#quality-label");
  const qualityMenu = root.querySelector("#quality-menu");

  let player = null;
  let preferred = getPreferredQuality();
  let duration = 0;
  let ticker = 0;
  let idleTimer = 0;
  let playing = false;
  let seeking = false;

  const qualityText = (value) => QUALITY_LABELS[value] || "Auto";

  function updateQualityLabel(actualQuality) {
    const actual = qualityText(actualQuality);
    if (preferred === "auto") {
      qualityLabel.textContent = actual === "Auto" ? "Auto" : `Auto · ${actual}`;
    } else {
      qualityLabel.textContent = actual === "Auto" ? qualityText(preferred) : actual;
    }
    qualityLabel.title = `Preferred: ${
      preferred === "auto" ? "Auto" : qualityText(preferred)
    } · Playing: ${actual}`;
  }

  function syncQualityMenu() {
    qualityMenu.querySelectorAll("[data-quality]").forEach((button) => {
      const active = button.dataset.quality === preferred;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-checked", String(active));
    });
  }

  function closeQualityMenu() {
    qualityMenu.hidden = true;
    qualityBtn.setAttribute("aria-expanded", "false");
  }

  function applyQuality(value) {
    preferred = value;
    setPreferredQuality(value);
    syncQualityMenu();
    qualityLabel.textContent = value === "auto" ? "Auto" : qualityText(value);
    if (!player || typeof player.setPlaybackQuality !== "function") return;
    try {
      player.setPlaybackQuality(value === "auto" ? "default" : value);
    } catch {
      /* YouTube may ignore quality requests */
    }
  }

  function setPlaying(next) {
    playing = next;
    const playIcon = toggle.querySelector("[data-icon-play]");
    const pauseIcon = toggle.querySelector("[data-icon-pause]");
    if (playIcon) playIcon.hidden = next;
    if (pauseIcon) pauseIcon.hidden = !next;
    toggle.setAttribute("aria-label", next ? "Pause" : "Play");
    if (!next) {
      root.classList.remove("is-idle");
      window.clearTimeout(idleTimer);
    }
  }

  function syncMute() {
    if (!player || typeof player.isMuted !== "function") return;
    const muted = player.isMuted();
    const volumeIcon = mute.querySelector("[data-icon-volume]");
    const mutedIcon = mute.querySelector("[data-icon-muted]");
    if (volumeIcon) volumeIcon.hidden = muted;
    if (mutedIcon) mutedIcon.hidden = !muted;
    mute.setAttribute("aria-label", muted ? "Unmute" : "Mute");
  }

  function stopTicker() {
    if (ticker) window.clearInterval(ticker);
    ticker = 0;
  }

  function updateProgress() {
    if (!player || typeof player.getCurrentTime !== "function") return;
    duration = player.getDuration() || duration;
    const current = player.getCurrentTime() || 0;

    if (!seeking) {
      const value = duration ? (current / duration) * 1000 : 0;
      seek.value = String(value);
      seek.style.setProperty("--seek", `${value / 10}%`);
      currentEl.textContent = formatTime(current);
    }
    durationEl.textContent = formatTime(duration);
  }

  function startTicker() {
    stopTicker();
    ticker = window.setInterval(updateProgress, 500);
  }

  function markActive() {
    root.classList.remove("is-idle");
    window.clearTimeout(idleTimer);
    if (playing) {
      idleTimer = window.setTimeout(() => root.classList.add("is-idle"), 3000);
    }
  }

  function togglePlay() {
    if (!player || typeof player.getPlayerState !== "function") return;
    if (player.getPlayerState() === YT.PlayerState.PLAYING) player.pauseVideo();
    else player.playVideo();
  }

  function toggleMute() {
    if (!player) return;
    if (player.isMuted()) player.unMute();
    else player.mute();
    syncMute();
  }

  async function toggleFullscreen() {
    try {
      if (!document.fullscreenElement) await root.requestFullscreen();
      else await document.exitFullscreen();
    } catch {
      /* fullscreen may be blocked */
    }
  }

  toggle.addEventListener("click", togglePlay);
  mute.addEventListener("click", toggleMute);
  fullscreen.addEventListener("click", toggleFullscreen);

  seek.addEventListener("input", () => {
    seeking = true;
    const percent = Number(seek.value) / 10;
    seek.style.setProperty("--seek", `${percent}%`);
    if (duration) currentEl.textContent = formatTime((Number(seek.value) / 1000) * duration);
  });

  seek.addEventListener("change", () => {
    if (player && duration) {
      player.seekTo((Number(seek.value) / 1000) * duration, true);
    }
    seeking = false;
  });

  qualityBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    const willOpen = qualityMenu.hidden;
    qualityMenu.hidden = !willOpen;
    qualityBtn.setAttribute("aria-expanded", String(willOpen));
    if (willOpen) {
      const active = qualityMenu.querySelector(".quality-option.is-active");
      if (active) active.focus({ preventScroll: true });
    }
  });

  qualityMenu.querySelectorAll("[data-quality]").forEach((button) => {
    button.addEventListener("click", (event) => {
      event.stopPropagation();
      applyQuality(button.dataset.quality);
      closeQualityMenu();
      qualityBtn.focus({ preventScroll: true });
    });
  });

  document.addEventListener("click", (event) => {
    if (qualityMenu.hidden) return;
    if (qualityMenu.contains(event.target) || qualityBtn.contains(event.target)) return;
    closeQualityMenu();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeQualityMenu();
  });

  poster.addEventListener("click", () => player?.playVideo());
  poster.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      player?.playVideo();
    }
  });

  root.addEventListener("pointermove", markActive);
  root.addEventListener("pointerleave", () => {
    if (playing) root.classList.add("is-idle");
  });
  root.addEventListener("focusin", () => {
    root.classList.remove("is-idle");
    window.clearTimeout(idleTimer);
  });

  root.addEventListener("keydown", (event) => {
    if (event.target.closest("button, input, select, a")) return;
    if (event.key === " " || event.key === "k") {
      event.preventDefault();
      togglePlay();
    } else if (event.key === "m") {
      event.preventDefault();
      toggleMute();
    } else if (event.key === "f") {
      event.preventDefault();
      toggleFullscreen();
    }
  });

  player = new YT.Player("yt-frame", {
    videoId,
    playerVars: {
      autoplay: 0,
      controls: 0,
      disablekb: 1,
      modestbranding: 1,
      rel: 0,
      playsinline: 1,
      iv_load_policy: 3,
      origin: window.location.origin,
    },
    events: {
      onReady(event) {
        duration = event.target.getDuration() || 0;
        durationEl.textContent = formatTime(duration);
        currentEl.textContent = formatTime(0);
        if (preferred !== "auto") {
          try {
            event.target.setPlaybackQuality(preferred);
          } catch {
            /* ignore */
          }
        }
        syncQualityMenu();
        syncMute();
        try {
          updateQualityLabel(event.target.getPlaybackQuality());
        } catch {
          updateQualityLabel("default");
        }
      },
      onStateChange(event) {
        if (event.data === YT.PlayerState.PLAYING) {
          poster.classList.add("is-hidden");
          setPlaying(true);
          startTicker();
          markActive();
        } else if (event.data === YT.PlayerState.PAUSED) {
          setPlaying(false);
          stopTicker();
          updateProgress();
        } else if (event.data === YT.PlayerState.ENDED) {
          setPlaying(false);
          stopTicker();
          poster.classList.remove("is-hidden");
          seek.value = "0";
          seek.style.setProperty("--seek", "0%");
          currentEl.textContent = formatTime(0);
        }
      },
      onPlaybackQualityChange(event) {
        updateQualityLabel(event.data);
      },
      onError() {
        showPlayerFallback({
          root,
          videoId,
          message: "This trailer is unavailable in your region or has been removed.",
        });
      },
    },
  });

  syncQualityMenu();
  updateQualityLabel("default");
}
