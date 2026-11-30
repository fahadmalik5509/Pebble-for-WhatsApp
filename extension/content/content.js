"use strict";

(() => {
  const runtimeOk = () => {
    try {
      return !!chrome.runtime.id;
    } catch {
      return false;
    }
  };
  if (!runtimeOk()) return;
  const root = document.documentElement;
  const removers = [];
  let torn = false,
    ready = false,
    panic = false,
    pebble = null;
  let prefs = WAB.normalizePrefs(),
    owner = null,
    armed = null,
    armX = 0,
    armY = 0;
  let idleTimer = null,
    revealTimer = null,
    hideTimer = null,
    videoFrame = null,
    videoControlClick = false,
    holdTimer = null,
    dwellTimer = null,
    holdTarget = null,
    holdPointer = null,
    holdX = 0,
    holdY = 0,
    holdRevealed = false,
    suppressClick = false,
    suppressClickTimer = null,
    blurredCache = new WeakMap();
  const HOLD_MS = 300;
  const pausedVideos = new Set();
  let prevX = 0,
    prevY = 0,
    prevT = 0;
  const ANCHORS = [
    '[data-testid="msg-container"]',
    '[data-testid="cell-frame-container"]',
    '[data-testid="message-yourself-row"]',
    "#main header",
    '[data-testid="media-canvas"]',
    '[data-testid~="media-canvas-img"]',
    '[data-testid="media-viewer-modal"] :is([data-testid~="media-zoomable"], [data-testid~="media-image"], [data-testid~="media-video"], [data-testid~="media-gif"])',
    '[data-testid="link-gallery-msg"] > div:last-child',
    '[data-testid="document-thumb"]',
    '[data-testid="shared_location_map_image"]',
    '[data-testid="quoted-message-preview"]',
    '[data-testid="contact-info-header"]',
    '[data-testid="drawer-right"] svg:has(image)',
    '[data-testid="drawer-right"] [data-testid~="contact-info-subtitle"]',
    '[data-testid="chat-info-drawer"] span.selectable-text',
    '#main div[data-testid="conversation-compose-box-input"]',
    'footer div[data-testid="conversation-compose-box-input"]',
    '#main footer [contenteditable="true"]',
    '#side [data-testid="chat-list-search-container"]',
    '#side input[role="textbox"]',
    '[data-testid="drawer-right"] input',
    'div[role="dialog"] input',
    'div[role="dialog"] [role="listitem"]',
    'div[role="dialog"] [role="row"]',
    '[data-testid="status-row-cell"]',
    '[data-testid="status-image"]',
    '[data-testid="status-image-thumbnail"]',
    '[data-testid="media-url-provider"]',
    '[data-testid="status-player-uie"] [style*="--x-height: 40px"]',
    '[data-testid="status-player-contact-name"]',
    '[data-testid="status-caption-text"]',
    '[data-testid="media-hub-list-row"]',
    '[data-testid="conversation-subheader"]',
    '[data-testid="media-caption-input-container"]',
    '[data-testid="edit-message-composer"]',
    '[data-testid^="poll-question-input"]',
    '[data-testid^="poll-option-input"]',
    '[data-testid="li-block"]',
    '[data-testid="li-report-spam"]',
    "video",
  ];
  const anchors = ANCHORS.join(",");

  function alive() {
    if (!torn && !runtimeOk()) teardown();
    return !torn;
  }
  function listen(target, type, callback, options) {
    const handler = (event) => {
      if (alive()) callback(event);
    };
    target.addEventListener(type, handler, options);
    removers.push(() => target.removeEventListener(type, handler, options));
  }
  function watch(event, callback) {
    const handler = (...args) => {
      if (alive()) callback(...args);
    };
    event.addListener(handler);
    removers.push(() => event.removeListener(handler));
  }
  function report(error) {
    const message = String(error?.message ?? error);
    if (!runtimeOk() || message.startsWith("Extension context invalidated"))
      teardown();
    else console.warn("Pebble:", message);
  }
  async function send(message) {
    if (!alive()) return;
    return WAB.sendMessage(message);
  }
  function teardown() {
    if (torn) return;
    torn = true;
    clearTimeout(idleTimer);
    clearTimeout(hideTimer);
    clearTimeout(holdTimer);
    clearTimeout(dwellTimer);
    clearTimeout(suppressClickTimer);
    cancelAnimationFrame(videoFrame);
    pebble?.destroy();
    pebble = null;
    holdTarget = null;
    holdPointer = null;
    holdRevealed = false;
    suppressClick = false;
    clearReveal();
    for (const remove of removers.splice(0)) {
      try {
        remove();
      } catch {}
    }
    root.classList.remove("wab-peek");
    for (const name of ["--wab-blur", "--wab-msg-halo"])
      root.style.removeProperty(name);
    root.classList.add("wab-off");
    for (const leaf of WAB.LEAVES)
      root.classList.remove(WAB.className(leaf.id));
  }

  function videos() {
    for (const video of pausedVideos)
      if (!video.isConnected) pausedVideos.delete(video);
    return document.querySelectorAll("video");
  }
  const playingWithin = (element) =>
    [...videos()].some(
      (video) => element.contains(video) && !video.paused && !video.ended,
    );
  function setVideoPlayback(video, playing) {
    // WhatsApp's full video player needs its playback UI to update autoplay
    // intent. Inline GIFs and other raw media use the native video API.
    const player = video.closest('[data-testid~="media-video"]');
    const icon = playing ? "ic-play-arrow-filled" : "ic-pause-filled";
    // WhatsApp keeps the same click surface when its toolbar is hidden.
    const surface = player?.querySelector('[role="group"]')?.firstElementChild;
    const control =
      (player &&
        [...player.querySelectorAll("button")].find(
          (button) => button.querySelector("svg title")?.textContent === icon,
        )) ||
      (surface?.matches("div:empty") ? surface : null);
    if (control) {
      videoControlClick = true;
      try {
        control.click();
      } finally {
        videoControlClick = false;
      }
    } else {
      // No control surface matched; fall back to the native API rather than
      // leaving the video playing behind the blur (and retrying every sync).
      if (playing) video.play().catch(() => {});
      else video.pause();
    }
  }
  // Chat videos and the full-screen viewer are separate switches.
  function videoBlurActive(video) {
    if (video.closest('[data-testid="status-player-uie"]'))
      return WAB.leafActive(prefs, "media_status");
    if (video.closest('[data-testid="media-viewer-modal"]'))
      return WAB.leafActive(prefs, "media_viewer");
    return (
      !!video.closest('[data-testid="msg-container"]') &&
      WAB.leafActive(prefs, "media_videos")
    );
  }
  function syncVideos() {
    // With video pausing off and nothing tracked, this scan is a no-op.
    if (!prefs.pauseVideoOnBlur && pausedVideos.size === 0) return;
    const peek = root.classList.contains("wab-peek");
    for (const video of videos()) {
      const revealed = owner?.contains(video) && revealTimer === null;
      const hidden =
        !torn &&
        prefs.on &&
        prefs.pauseVideoOnBlur &&
        (panic || (videoBlurActive(video) && !peek && !revealed));
      if (hidden && !video.paused && !video.ended) {
        pausedVideos.add(video);
        setVideoPlayback(video, false);
      } else if (!hidden && pausedVideos.has(video)) {
        pausedVideos.delete(video);
        if (prefs.autoResumeVideo && video.paused && !video.ended)
          setVideoPlayback(video, true);
      }
    }
  }
  function queueVideoSync() {
    if (document.hidden) {
      syncVideos();
      return;
    }
    if (videoFrame !== null) return;
    // Wait until playback has started, then let WhatsApp render its Pause control.
    videoFrame = requestAnimationFrame(() => {
      videoFrame = null;
      if (alive()) syncVideos();
    });
  }

  function clearRevealState() {
    clearTimeout(revealTimer);
    clearTimeout(hideTimer);
    revealTimer = null;
    hideTimer = null;
    if (owner)
      for (const name of [
        "--wab-reveal",
        "--wab-duration",
        "--wab-delay",
        "--wab-text-clip",
      ])
        owner.style.removeProperty(name);
    owner = null;
    armed = null;
  }
  function clearReveal() {
    const previous = owner;
    clearRevealState();
    // Re-blur transitions invalidate reveal-period verdicts: a cached 0 blur
    // would make the next hover miss a genuinely re-blurred element. Starting
    // from no owner re-blurs nothing, so the warm caches survive.
    if (previous !== null) {
      blurredCache = new WeakMap();
      blurCache = new WeakMap();
      fallbackCache = new WeakMap();
    }
    // Clearing a reveal can only change video visibility inside the old
    // owner, so the scan is skipped unless that owner holds a video or
    // something is paused.
    if (
      (previous && (previous.matches("video") || previous.querySelector("video"))) ||
      pausedVideos.size
    )
      syncVideos();
  }
  function cancelHold() {
    clearTimeout(holdTimer);
    holdTimer = null;
    const hadReveal = holdRevealed;
    holdTarget = null;
    holdPointer = null;
    holdRevealed = false;
    if (hadReveal) clearReveal();
  }
  function startHold(event) {
    if (!canReveal() || prefs.interactionMode !== "hold") return;
    if (event.button !== 0 || event.isPrimary === false) return;
    if (pebble?.owns(event) || videoControlClick) return;
    const target = revealOwner(event);
    if (!target || !statusMediaTarget(target, event)) return;
    cancelHold();
    suppressClick = false;
    holdTarget = target;
    holdPointer = event.pointerId;
    holdX = event.clientX;
    holdY = event.clientY;
    holdTimer = setTimeout(() => {
      holdTimer = null;
      if (!alive() || !canReveal() || prefs.interactionMode !== "hold") return;
      if (!holdTarget || holdTarget !== target) return;
      holdRevealed = true;
      reveal(target);
    }, HOLD_MS);
  }
  function moveHold(event) {
    if (!holdTarget || event.pointerId !== holdPointer) return;
    if (
      !holdTarget.isConnected ||
      Math.hypot(event.clientX - holdX, event.clientY - holdY) > 6 ||
      !containsPoint(holdTarget, event.clientX, event.clientY)
    )
      cancelHold();
  }
  function endHold(event) {
    if (!holdTarget || event.pointerId !== holdPointer) return;
    clearTimeout(holdTimer);
    holdTimer = null;
    const revealed = holdRevealed;
    holdTarget = null;
    holdPointer = null;
    holdRevealed = false;
    if (!revealed) return;
    clearReveal();
    // The click that follows a long press is part of the peek gesture, not an
    // action. A short click never sets this flag, so it still opens normally.
    suppressClick = true;
    clearTimeout(suppressClickTimer);
    suppressClickTimer = setTimeout(() => {
      suppressClick = false;
      suppressClickTimer = null;
    }, 500);
  }
  function reveal(element) {
    clearReveal();
    owner = element;
    const delay =
      prefs.interactionMode === "hover" ? WAB.revealDelay(prefs) : 0;
    const duration = matchMedia("(prefers-reduced-motion: reduce)").matches
      ? 10
      : prefs.revealDelayMode === "instant"
        ? 40
        : 150;
    element.style.setProperty("--wab-reveal", "0");
    element.style.setProperty("--wab-text-clip", "0px");
    element.style.setProperty("--wab-duration", `${duration / 1000}s`);
    element.style.setProperty("--wab-delay", `${delay / 1000}s`);
    // Resume only once the visual reveal has finished, never during its delay.
    revealTimer = setTimeout(() => {
      revealTimer = null;
      if (alive()) syncVideos();
    }, delay + duration);
    scheduleAutoHide(element);
  }
  // "Re-blur after N seconds". Never cuts off a video that is playing.
  function scheduleAutoHide(element) {
    clearTimeout(hideTimer);
    hideTimer = null;
    if (!prefs.autoHideSec) return;
    hideTimer = setTimeout(() => {
      if (!alive() || owner !== element) return;
      if (playingWithin(element)) scheduleAutoHide(element);
      else clearReveal();
    }, prefs.autoHideSec * 1000);
  }
  function outermostOwner(target) {
    // closest() skips every ancestor below the nearest match in one native
    // call; only the walk above the nearest match can find an outer owner.
    let best = target instanceof Element ? target.closest(anchors) : null;
    for (
      let element = best?.parentElement;
      element && element !== document.body && element !== root;
      element = element.parentElement
    ) {
      if (element.matches(anchors)) best = element;
    }
    return best;
  }
  // The status viewer puts a full-screen hit layer over the media. Reveal
  // only while the pointer is actually over the status photo/video, so
  // moving to the black surround restores blur.
  function statusMediaTarget(owner, event) {
    if (
      !owner.closest('[data-testid="status-player-uie"]') ||
      !owner.matches(
        '[data-testid="status-image"], [data-testid="status-image-thumbnail"], [data-testid="media-url-provider"]',
      )
    )
      return true;
    const media = [...owner.querySelectorAll("img, video")].filter((el) => {
      const rect = el.getBoundingClientRect();
      return rect.width >= 120 && rect.height >= 120;
    });
    if (!media.length) return true;
    return media.some((el) => containsPoint(el, event.clientX, event.clientY));
  }
  // A blur can sit on a painted sibling underneath a clickable overlay (the
  // contact-info avatar is exactly that). Discover the painted blur at the
  // pointer instead of trusting only the event target's ancestors.
  // getComputedStyle forces style resolution, and the pointer pipeline calls
  // this many times per frame. Cache per element, briefly.
  let blurCache = new WeakMap();
  let fallbackCache = new WeakMap();
  function blurPixels(element, now = performance.now()) {
    const cached = blurCache.get(element);
    if (cached && now - cached.at < 150) return cached.value;
    const style = getComputedStyle(element);
    let value = 0;
    if (
      style.filter !== "none" &&
      style.display !== "none" &&
      style.visibility !== "hidden" &&
      style.opacity !== "0"
    ) {
      const match = /blur\(([\d.]+)px\)/.exec(style.filter);
      value = match ? parseFloat(match[1]) : 0;
    }
    blurCache.set(element, { at: now, value });
    return value;
  }
  function containsPoint(element, x, y) {
    const rect = element.getBoundingClientRect();
    return (
      rect.width > 0 &&
      rect.height > 0 &&
      x >= rect.left &&
      x <= rect.right &&
      y >= rect.top &&
      y <= rect.bottom
    );
  }
  const area = (element) => {
    const rect = element.getBoundingClientRect();
    return rect.width * rect.height;
  };
  function smallestBlurred(root, x, y, now = performance.now()) {
    if (root.childElementCount === 0 || area(root) > 250000) return null;
    let best = null;
    let bestArea = Infinity;
    // A live collection iterates without materializing an array of the whole
    // subtree; no DOM mutation happens inside this loop. The visit cap bounds
    // the worst case for small-area roots with huge hidden subtrees.
    const all = root.getElementsByTagName("*");
    for (let i = 0; i < all.length && i < 2000; i++) {
      const element = all[i];
      // Geometry first: the point is inside at most one element per level, so
      // this prunes nearly every descendant before the blur style read.
      if (!containsPoint(element, x, y) || blurPixels(element, now) === 0) continue;
      const size = area(element);
      if (size < bestArea) {
        best = element;
        bestArea = size;
      }
    }
    return best;
  }
  // The fallback scan visits whole sibling subtrees, so while the pointer is
  // traveling it is skipped: it only matters once the pointer dwells.
  function nearestBlurred(event, allowFallback = true) {
    const target = event.target;
    if (!(target instanceof Element)) return null;
    const x = event.clientX,
      y = event.clientY,
      now = performance.now();
    // Per-target verdicts instead of a single slot: jitter across an element
    // boundary alternates two targets and would otherwise thrash the cache.
    const cached = blurredCache.get(target);
    if (
      cached &&
      now - cached.at < 120 &&
      Math.abs(x - cached.x) < 4 &&
      Math.abs(y - cached.y) < 4 &&
      (cached.value === null || cached.value.isConnected)
    )
      return cached.value;
    let value = null;
    // The hovered element itself or a blurred ancestor (normal path). Style
    // reads come before geometry reads: an unblurred ancestor is the common
    // case, and skipping getBoundingClientRect for it is pure savings.
    for (
      let node = target;
      node && node !== document.documentElement;
      node = node.parentElement
    ) {
      if (blurPixels(node, now) > 0 && containsPoint(node, x, y)) {
        value = node;
        break;
      }
    }
    // A blurred descendant painted under a clickable overlay (avatar case).
    // The scan visits every descendant, so remember its verdict per target:
    // travel within 4 px of the same target skips the whole walk, and a
    // detached target is treated as a miss.
    if (!value && allowFallback) {
      const now2 = performance.now();
      const cached = fallbackCache.get(target);
      if (
        cached &&
        now2 - cached.at < 120 &&
        Math.abs(x - cached.x) < 4 &&
        Math.abs(y - cached.y) < 4 &&
        (!cached.value || cached.value.isConnected)
      ) {
        value = cached.value;
      } else {
        value = smallestBlurred(target, x, y);
        fallbackCache.set(target, { at: now2, x, y, value });
      }
    }
    // A blurred painted sibling below an overlay. Travel-gated: the overlay
    // case is a dwell case, so this scan runs only when the pointer is slow.
    if (!value && allowFallback) {
      let node = target;
      for (
        let depth = 0;
        node && node !== document.body && node !== root && depth < 5;
        depth++, node = node.parentElement
      ) {
        const parent = node.parentElement;
        if (!parent || parent === document.body || parent === root) break;
        const candidates = [];
        let best = null;
        let bestArea = Infinity;
        for (const sibling of parent.children) {
          if (sibling === node || sibling.id === "pebble-helper") continue;
          // One rect per sibling: containment and area from the same read.
          const rect = sibling.getBoundingClientRect();
          const size = rect.width * rect.height;
          if (size === 0 || size > 250000) continue;
          if (
            x < rect.left ||
            x > rect.right ||
            y < rect.top ||
            y > rect.bottom
          )
            continue;
          if (blurPixels(sibling, now) > 0) candidates.push(sibling);
          const found = smallestBlurred(sibling, x, y, now);
          if (found) candidates.push(found);
        }
        for (const candidate of candidates) {
          const size = area(candidate);
          if (size < bestArea) {
            best = candidate;
            bestArea = size;
          }
        }
        value = best;
        if (value) break;
      }
    }
    blurredCache.set(target, { x, y, at: now, value });
    return value;
  }
  // Identity/caption in the status header are their own reveal targets even
  // though they sit inside the full-screen media layer.
  function revealOwner(event, allowFallback = true) {
    // The fallback scans can only change the outcome when no anchor was
    // found, so the anchor is computed first and gates them.
    const anchor = outermostOwner(event.target);
    // Both status identity selectors are in ANCHORS, so this check only runs
    // when the anchor is actually status media.
    const identity =
      anchor &&
      anchor.matches(
        '[data-testid="status-image"], [data-testid="status-image-thumbnail"], [data-testid="media-url-provider"]',
      )
        ? event.target instanceof Element
          ? event.target.closest(
              '[data-testid="status-player-contact-name"], [data-testid="status-caption-text"]',
            )
          : null
        : null;
    if (identity) return identity;
    const blurred = nearestBlurred(event, !anchor);
    if (anchor && (!blurred || anchor.contains(blurred))) return anchor;
    return blurred || anchor;
  }
  const canReveal = () => !torn && ready && prefs.on && !panic;
  function syncPeek() {
    const was = root.classList.contains("wab-peek");
    const peek = !!(pebble?.revealed && canReveal());
    root.classList.toggle("wab-peek", peek);
    // wab-peek forces --wab-reveal to 0 everywhere; cached blur verdicts read
    // during the peek are wrong the moment it ends.
    if (was !== peek) {
      blurredCache = new WeakMap();
      blurCache = new WeakMap();
      fallbackCache = new WeakMap();
    }
    syncVideos();
  }
  function clearPeek() {
    pebble?.cancel();
    syncPeek();
  }

  // Re-arming a timer on every input event costs two timer ops per event.
  // A pending arm is only refreshed when it is more than 250 ms stale, so the
  // deadline never drifts more than 250 ms early.
  let lastArm = 0;
  function resetIdle() {
    // Disabled idle needs no clock read, no bookkeeping and no timer churn;
    // both disable paths (applyPrefs, applyPanic) clear a pending arm first.
    if (!prefs.on || prefs.idleTimeoutSec === 0 || panic) return;
    const now = performance.now();
    if (idleTimer && now - lastArm < 250) return;
    lastArm = now;
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (!alive() || document.visibilityState !== "visible") return;
      if (
        prefs.interactionMode === "hover" &&
        owner?.matches(":hover") &&
        playingWithin(owner)
      ) {
        resetIdle();
        return;
      }
      send({ type: "WAB_PANIC_ENGAGE" }).catch(report);
    }, prefs.idleTimeoutSec * 1000);
  }
  function clearAwayState() {
    cancelHold();
    clearPeek();
    clearReveal();
  }
  function applyPrefs(value) {
    prefs = WAB.normalizePrefs(value);
    blurredCache = new WeakMap();
    blurCache = new WeakMap();
    fallbackCache = new WeakMap();
    clearTimeout(dwellTimer);
    const blur = WAB.blurFor(prefs);
    root.classList.toggle("wab-off", !prefs.on);
    root.style.setProperty("--wab-blur", `${blur}px`);
    // Chromium does not accept calc() for overflow-clip-margin.
    root.style.setProperty("--wab-msg-halo", `${blur * 2}px`);
    cancelHold();
    clearPeek();
    pebble?.update({
      enabled: prefs.on && prefs.pebbleEnabled,
      presets: prefs.pebbleTimers,
    });
    // One class per leaf surface; CSS keys on exactly that class.
    for (const leaf of WAB.LEAVES)
      root.classList.toggle(
        WAB.className(leaf.id),
        !(prefs.on && WAB.leafActive(prefs, leaf.id)),
      );
    clearReveal();
    // The idle deadline may have changed with these settings.
    clearTimeout(idleTimer);
    idleTimer = null;
    resetIdle();
  }
  function applyPanic(on) {
    panic = on;
    clearTimeout(idleTimer);
    idleTimer = null;
    if (on) {
      cancelHold();
      clearPeek();
      clearReveal();
      return;
    }
    syncVideos();
    resetIdle();
  }

  // Wake before calculating a reveal target. All handlers share one owner;
  // resetIdle() is called first inside each existing handler.
  listen(
    document,
    "pointermove",
    (event) => {
      resetIdle();
      clearTimeout(dwellTimer);
      moveHold(event);
      // Pointer speed gate: the fallback scan (overlay/avatar discovery) is a
      // dwell case, so it is skipped while the pointer is traveling fast.
      const now2 = performance.now();
      const moved = Math.hypot(event.clientX - prevX, event.clientY - prevY);
      const fast = prevT > 0 && moved / Math.max(1, now2 - prevT) > 1.2;
      prevX = event.clientX;
      prevY = event.clientY;
      prevT = now2;
      if (!canReveal() || prefs.interactionMode !== "hover") return;
      // Inside the already-revealed owner the reveal target cannot change,
      // except in the status viewer where the surround logic needs the walk.
      if (
        owner &&
        owner.contains(event.target) &&
        !owner.closest('[data-testid="status-player-uie"]')
      )
        return;
      const target = revealOwner(event, !fast);
      if (target && !statusMediaTarget(target, event)) {
        clearReveal();
        return;
      }
      if (target === owner) return;
      if (owner) clearReveal();
      if (!target) {
        armed = null;
        if (fast) {
          // The travel gate deferred the fallback scan; run it once the
          // pointer stops for 40 ms, so stopping on the avatar case still
          // arms the reveal like a normal hover would.
          const dwellTarget = event.target;
          const dwellX = event.clientX;
          const dwellY = event.clientY;
          clearTimeout(dwellTimer);
          dwellTimer = setTimeout(() => {
            dwellTimer = null;
            if (!alive() || !canReveal() || prefs.interactionMode !== "hover")
              return;
            if (!dwellTarget.isConnected || owner) return;
            const found = revealOwner(
              { target: dwellTarget, clientX: dwellX, clientY: dwellY },
              true,
            );
            if (found) {
              armed = found;
              armX = dwellX;
              armY = dwellY;
            }
          }, 40);
        }
        return;
      }
      if (armed !== target) {
        armed = target;
        armX = event.clientX;
        armY = event.clientY;
      } else if (Math.hypot(event.clientX - armX, event.clientY - armY) > 3)
        reveal(target);
    },
    { capture: true, passive: true },
  );
  listen(
    document,
    "click",
    (event) => {
      if (pebble?.owns(event)) return;
      if (suppressClick) {
        suppressClick = false;
        clearTimeout(suppressClickTimer);
        suppressClickTimer = null;
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (videoControlClick) return;
      if (panic) {
        event.preventDefault();
        event.stopImmediatePropagation();
        if (prefs.coverClickRelease)
          send({ type: "WAB_PANIC_RELEASE" }).catch(report);
        return;
      }
      if (!canReveal() || prefs.interactionMode !== "click") return;
      const target = revealOwner(event);
      if (target && !statusMediaTarget(target, event)) {
        clearReveal();
        return;
      }
      if (target !== owner) {
        if (target) reveal(target);
        else clearReveal();
      }
    },
    { capture: true },
  );
  for (const type of ["scroll", "wheel"])
    listen(
      document,
      type,
      () => {
        // Disabled or panicked: idle cover is irrelevant and nothing can be
        // armed, held or revealed.
        if (!prefs.on || panic) return;
        resetIdle();
        // Nothing armed, held or revealed means scrolling cannot change any
        // extension state, so the whole cancel path is skipped.
        if (owner === null && armed === null && holdTimer === null && holdTarget === null)
          return;
        if (owner === null && holdTarget === null && holdTimer === null) {
          // Only a pending arm: scrolling kills it without the full teardown.
          armed = null;
          return;
        }
        cancelHold();
        const needsSync = owner !== null;
        clearRevealState();
        if (needsSync) syncVideos();
      },
      { capture: true, passive: true },
    );
  listen(
    document,
    "pointerdown",
    (event) => {
      resetIdle();
      clearTimeout(dwellTimer);
      if (owner && outermostOwner(event.target) !== owner) clearReveal();
      startHold(event);
    },
    { capture: true },
  );
  listen(document, "pointerup", endHold, {
    capture: true,
    passive: true,
  });
  listen(document, "pointercancel", cancelHold, {
    capture: true,
    passive: true,
  });
  listen(
    document,
    "contextmenu",
    (event) => {
      if (holdRevealed) event.preventDefault();
    },
    { capture: true },
  );
  listen(document, "pointerleave", (event) => {
    if (!event.relatedTarget) {
      clearTimeout(dwellTimer);
      cancelHold();
      clearReveal();
    }
  });
  listen(document, "playing", queueVideoSync, { capture: true });
  listen(window, "blur", clearAwayState);
  listen(document, "visibilitychange", () => {
    if (document.visibilityState === "hidden") clearAwayState();
    else resetIdle();
  });

  listen(
    window,
    "keydown",
    (event) => {
      resetIdle();
      // Every valid hotkey carries Ctrl, Alt or Meta, so ordinary typing
      // skips the combo parsing entirely.
      if (!event.ctrlKey && !event.altKey && !event.metaKey) return;
      const combo = WAB.eventHotkey(event);
      if (combo && combo === prefs.toggleHotkey) {
        if (!event.repeat) {
          event.preventDefault();
          event.stopPropagation();
          send({ type: "WAB_TOGGLE_KEY", combo }).catch(report);
        }
        return;
      }
      if (combo === prefs.panicHotkey) {
        clearPeek();
        event.preventDefault();
        event.stopPropagation();
        // Auto-repeat must not re-send the toggle: holding the hotkey would
        // strobe the cover on and off instead of latching it.
        if (!event.repeat) send({ type: "WAB_PANIC_KEY", combo }).catch(report);
      }
    },
    { capture: true },
  );
  async function initialize() {
    // Registration can also throw if the extension is reloaded mid-startup.
    // A settings change landing during startup is newer than the snapshot the
    // initial read is about to return; hold it and apply it after.
    let startupPrefs = null;
    watch(chrome.storage.sync.onChanged, (changes) => {
      if (!changes.prefs) return;
      if (ready) applyPrefs(changes.prefs.newValue);
      else startupPrefs = changes.prefs.newValue;
    });
    watch(chrome.storage.local.onChanged, (changes) => {
      if (changes.wabPanic) applyPanic(changes.wabPanic.newValue === true);
      if (changes.pebblePosition)
        pebble?.setPosition(changes.pebblePosition.newValue);
    });

    // The two reads and the worker handshake are independent; starting the
    // handshake first lets the worker's init overlap the storage round trips.
    const settingsP = WAB.loadPrefs().catch((error) => {
      report(error);
      return null;
    });
    const localP = chrome.storage.local
      .get(["wabPanic", "pebblePosition"])
      .catch((error) => {
        report(error);
        return {};
      });
    const initP = send({ type: "WAB_INIT" }).catch((error) => {
      report(error);
      return null;
    });
    const [settings, local] = await Promise.all([settingsP, localP]);
    if (!alive() || !settings) return;
    ready = true;
    applyPrefs(startupPrefs ?? settings);
    applyPanic(local.wabPanic === true);
    const response = await initP;
    if (!response || !alive()) return;
    applyPanic(response.panic);
    pebble = WAB.createPebble({
      parent: root,
      position: local.pebblePosition,
      canReveal,
      onActivity: resetIdle,
      onReveal() {
        // Per-item hover/click reveals must not outlive a Pebble interaction.
        syncPeek();
        clearReveal();
      },
      onPosition: async (position) => {
        if (!alive()) return;
        try {
          await chrome.storage.local.set({ pebblePosition: position });
        } catch (error) {
          report(error);
        }
      },
      onError: report,
    });
    pebble.update({
      enabled: prefs.on && prefs.pebbleEnabled,
      presets: prefs.pebbleTimers,
    });
    // "Start covered": engage once per page load, before anything is read.
    if (prefs.on && prefs.coverOnLoad && !response.panic)
      send({ type: "WAB_PANIC_ENGAGE" }).catch(report);
  }
  initialize().catch(report);
})();
