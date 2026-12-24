"use strict";

// Shared settings model for the worker, content script and every extension page.
globalThis.WAB = (() => {

  // One strength per level, shared by every surface and the page cover.
  const LEVEL_BLUR = { low: 4, medium: 8, high: 16 };
  const LEVELS = Object.keys(LEVEL_BLUR);
  const blurFor = (prefs) => LEVEL_BLUR[prefs.level] ?? LEVEL_BLUR.medium;

  // IDs and ordering are shared by storage, CSS and the popup.
  function group(id, icon, label, desc, leaves, on = true) {
    const children = leaves.map(([id, label, desc]) => ({ id, label, desc, on: true }));
    return { id, icon, label, desc, on, children };
  }
  const GROUPS = [
    group("messages", "message-square", "Messages", "Chat text, previews and replies", [
      ["messages_text", "Message text", "Text, captions and polls"],
      ["previews", "Chat previews", "The last message under each chat"],
      ["messages_out", "Your own messages", "Messages you sent"],
      ["messages_senders", "Sender names", "Names above group messages"],
      ["messages_cards", "Contact cards", "Contacts shared in chats"],
      ["messages_reply", "Reply preview", "The quote above the message box"],
      ["messages_status", "Status text", "Text statuses and captions"],
    ]),
    group("media", "image", "Photos & videos", "Images, videos, GIFs and stickers", [
      ["media_photos", "Photos", "Images and quoted photos"],
      ["media_videos", "Videos & GIFs", "Previews and playback"],
      ["media_stickers", "Stickers", "Sticker messages"],
      ["media_voice", "Voice & audio", "Voice notes and audio files"],
      ["media_maps", "Locations", "Shared map previews"],
      ["media_viewer", "Gallery & viewer", "Info panel media and the full-screen viewer"],
      ["media_status", "Status photos & videos", "Photos and videos in Status"],
    ]),
    group("links", "link", "Links", "Link cards and web addresses", [
      ["links_previews", "Link cards", "Title, address and summary"],
      ["links_inline", "Links in messages", "Web addresses inside messages"],
      ["links_gallery", "Links tab", "Links tab in the info panel"],
    ]),
    group("docs", "file-text", "Documents", "File names and previews", [
      ["docs_chat", "In chats", "Document cards in conversations"],
      ["docs_gallery", "Docs tab", "Docs tab in the info panel"],
    ]),
    group("input", "pencil-line", "Typing", "What you write and search for", [
      ["input_chat", "Message box", "What you're typing"],
      ["input_search", "Search", "Text you search for"],
    ]),
    group("names", "contact-round", "Names", "Contacts and groups, not your own", [
      ["names_list", "Chat list & dialogs", "Names in lists and forward menus"],
      ["names_header", "Chat header", "The open chat's name"],
      ["names_info", "Info panel", "Name, number and about"],
    ], false),
    group("pics", "circle-user-round", "Profile photos", "Photos and letter avatars, not your own", [
      ["pics_list", "Chat list & dialogs", "Photos in lists and menus"],
      ["pics_header", "Chat header", "The open chat's photo"],
      ["pics_info", "Info panel", "Profile photo and participants"],
    ], false),
  ];
  const GROUP = Object.fromEntries(GROUPS.map((group) => [group.id, group]));
  const TOGGLES = GROUPS.flatMap((group) => [group, ...group.children]);
  const LEAF_GROUP = Object.fromEntries(
    GROUPS.flatMap(({ id, children }) => children.map((child) => [child.id, id])),
  );
  const LEAF_IDS = Object.keys(LEAF_GROUP);

  const DEFAULT_PANIC = "Alt+X";
  const MAX_PEBBLE_TIMERS = 3;
  const MAX_PEBBLE_SECONDS = 3600;

  const object = (value) =>
    value && typeof value === "object" && !Array.isArray(value) ? value : {};
  const bounded = (value, min, max, fallback) => {
    const number = Number(value);
    return value !== null && value !== "" && Number.isFinite(number)
      ? Math.min(max, Math.max(min, Math.round(number)))
      : fallback;
  };
  const AUTO_HIDE_CHOICES = [0, 5, 10, 30, 60];
  const nearest = (choices, value) =>
    choices.reduce((a, b) =>
      Math.abs(b - value) < Math.abs(a - value) ? b : a,
    );
  const className = (id) => `wab-off-${id.replaceAll("_", "-")}`;

  // Configuration state, independent of the main power switch.
  function leafActive(prefs, id) {
    return Object.hasOwn(LEAF_GROUP, id) &&
      !!prefs.toggles[LEAF_GROUP[id]] && !!prefs.toggles[id];
  }
  function setGroup(prefs, id, on) {
    if (!Object.hasOwn(GROUP, id)) return;
    const { children } = GROUP[id];
    // Turning a master on must never leave every child off.
    if (on && !children.some((child) => prefs.toggles[child.id]))
      for (const child of children) prefs.toggles[child.id] = true;
    prefs.toggles[id] = on;
  }
  function setLeaf(prefs, id, on) {
    if (!Object.hasOwn(LEAF_GROUP, id)) return;
    prefs.toggles[id] = on;
    if (on) prefs.toggles[LEAF_GROUP[id]] = true;
  }
  const revealDelay = (prefs) =>
    prefs.revealDelayMode === "instant"
      ? 0
      : prefs.revealDelayMode === "relaxed"
        ? 300
        : prefs.revealDelayMode === "custom"
          ? prefs.revealDelayMs
          : 150;

  async function sendMessage(message) {
    const response = await chrome.runtime.sendMessage(message);
    if (response?.error) throw new Error(response.error);
    return response;
  }

  function hotkey(value) {
    if (typeof value !== "string") return null;
    const parts = value.replace(/\s/g, "").toUpperCase().split("+");
    const key = parts.pop();
    const aliases = {
      CONTROL: "Ctrl",
      CTRL: "Ctrl",
      ALT: "Alt",
      SHIFT: "Shift",
      META: "Meta",
      CMD: "Meta",
      COMMAND: "Meta",
    };
    const modifiers = parts.map((p) => aliases[p]);
    if (
      !/^[A-Z0-9]$/.test(key) ||
      modifiers.some((p) => !p) ||
      new Set(modifiers).size !== modifiers.length
    )
      return null;
    if (!modifiers.some((p) => ["Ctrl", "Alt", "Meta"].includes(p)))
      return null;
    return [
      ...["Ctrl", "Alt", "Shift", "Meta"].filter((p) => modifiers.includes(p)),
      key,
    ].join("+");
  }

  function eventHotkey(event) {
    const key = /^Key[A-Z]$/.test(event.code)
      ? event.code.slice(3)
      : /^Digit\d$/.test(event.code)
        ? event.code.slice(5)
        : event.key;
    return hotkey(
      [
        event.ctrlKey && "Ctrl",
        event.altKey && "Alt",
        event.shiftKey && "Shift",
        event.metaKey && "Meta",
        key,
      ]
        .filter(Boolean)
        .join("+"),
    );
  }

  const normalizePebbleTimers = (value) =>
    !Array.isArray(value)
      ? [5, 10, 15]
      : [
          ...new Set(
            value
              .filter(
                (seconds) =>
                  typeof seconds === "number" &&
                  seconds >= 1 &&
                  seconds <= MAX_PEBBLE_SECONDS,
              )
              .map(Math.round),
          ),
        ].slice(0, MAX_PEBBLE_TIMERS);
  function normalizePrefs(value) {
    const raw = object(value),
      toggles = object(raw.toggles);
    const panicHotkey = hotkey(raw.panicHotkey) || DEFAULT_PANIC;
    const toggleHotkey = hotkey(raw.toggleHotkey);
    const out = {
      v: 3,
      on: raw.on !== false,
      level: LEVELS.includes(raw.level) ? raw.level : "medium",
      toggles: {},
    };
    for (const { id, on } of TOGGLES)
      out.toggles[id] = typeof toggles[id] === "boolean" ? toggles[id] : on;
    Object.assign(out, {
      pauseVideoOnBlur: raw.pauseVideoOnBlur !== false,
      autoResumeVideo: raw.autoResumeVideo !== false,
      revealDelayMode: ["instant", "normal", "relaxed", "custom"].includes(
        raw.revealDelayMode,
      )
        ? raw.revealDelayMode
        : "normal",
      revealDelayMs: bounded(raw.revealDelayMs, 0, 600, 150),
      autoHideSec: nearest(
        AUTO_HIDE_CHOICES,
        bounded(raw.autoHideSec, 0, 600, 0),
      ),
      idleTimeoutSec: bounded(raw.idleTimeoutSec, 0, 900, 30),
      coverOnLoad: raw.coverOnLoad === true,
      coverClickRelease: raw.coverClickRelease !== false,
      theme: ["system", "light", "dark"].includes(raw.theme)
        ? raw.theme
        : "system",
      panicHotkey,
      toggleHotkey: toggleHotkey !== panicHotkey ? toggleHotkey || "" : "",
      interactionMode: ["hover", "click", "hold"].includes(raw.interactionMode)
        ? raw.interactionMode
        : "hover",
      pebbleEnabled: raw.pebbleEnabled !== false,
      pebbleTimers: normalizePebbleTimers(raw.pebbleTimers),
    });
    return out;
  }

  async function loadPrefs() {
    const saved = await chrome.storage.sync.get("prefs");
    return normalizePrefs(saved.prefs);
  }

  return {
    LEVELS,
    GROUPS,
    LEAF_IDS,
    DEFAULT_PANIC,
    MAX_PEBBLE_TIMERS,
    MAX_PEBBLE_SECONDS,
    AUTO_HIDE_CHOICES,
    className,
    blurFor,
    leafActive,
    setGroup,
    setLeaf,
    revealDelay,
    sendMessage,
    eventHotkey,
    normalizePebbleTimers,
    normalizePrefs,
    loadPrefs,
  };
})();
