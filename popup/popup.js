/**
 * popup/popup.js
 *
 * Controls the Extension Popup UI:
 * - Connects to the active YouTube tab to fetch video info & transcript
 * - Calls the background service worker to generate Gemini AI summaries & chat
 * - Saves and restores per-video results from chrome.storage.local
 * - Manages the Settings screen (Gemini API key, model, summary length)
 */

const VIDEO_CACHE_PREFIX = "video_cache_";
const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";

const state = {
  tabId: null,
  isYouTubeVideo: false,
  videoId: null,
  videoTitle: "",
  channelName: "",
  transcriptText: "",
  language: "",
  segmentCount: 0,
  summaryData: null,
  chatHistory: [],
  activeTab: "summary",
  settingsOpen: false,
  apiKey: "",
  model: DEFAULT_GEMINI_MODEL,
  summaryLength: "medium",
  isBusy: false
};

// DOM References
const el = {
  videoTitle: document.getElementById("videoTitle"),
  videoChannel: document.getElementById("videoChannel"),
  apiKeyBanner: document.getElementById("apiKeyBanner"),
  openSettingsFromBannerBtn: document.getElementById("openSettingsFromBannerBtn"),
  statusBanner: document.getElementById("statusBanner"),
  controlsBar: document.getElementById("controlsBar"),
  lengthSelect: document.getElementById("lengthSelect"),
  summariseBtn: document.getElementById("summariseBtn"),
  summariseBtnText: document.getElementById("summariseBtnText"),
  tabNav: document.getElementById("tabNav"),
  tabButtons: document.querySelectorAll(".tab-btn"),

  // Panels
  panels: {
    summary: document.getElementById("panel-summary"),
    keypoints: document.getElementById("panel-keypoints"),
    chat: document.getElementById("panel-chat"),
    transcript: document.getElementById("panel-transcript"),
    settings: document.getElementById("panel-settings")
  },

  // Summary
  summaryEmpty: document.getElementById("summaryEmpty"),
  summaryLoading: document.getElementById("summaryLoading"),
  loadingMessage: document.getElementById("loadingMessage"),
  summaryContent: document.getElementById("summaryContent"),
  tldrCard: document.getElementById("tldrCard"),
  tldrText: document.getElementById("tldrText"),
  topicsRow: document.getElementById("topicsRow"),
  summaryText: document.getElementById("summaryText"),
  copySummaryBtn: document.getElementById("copySummaryBtn"),

  // Key Points
  keypointsEmpty: document.getElementById("keypointsEmpty"),
  keypointsContent: document.getElementById("keypointsContent"),
  keypointsList: document.getElementById("keypointsList"),
  copyKeypointsBtn: document.getElementById("copyKeypointsBtn"),

  // Chat
  chatMessages: document.getElementById("chatMessages"),
  chatWelcome: document.getElementById("chatWelcome"),
  chatForm: document.getElementById("chatForm"),
  chatInput: document.getElementById("chatInput"),
  chatSendBtn: document.getElementById("chatSendBtn"),
  clearChatBtn: document.getElementById("clearChatBtn"),
  starterChips: document.querySelectorAll(".chip-btn"),

  // Transcript
  transcriptEmpty: document.getElementById("transcriptEmpty"),
  transcriptContent: document.getElementById("transcriptContent"),
  transcriptStats: document.getElementById("transcriptStats"),
  transcriptBody: document.getElementById("transcriptBody"),
  extractOnlyBtn: document.getElementById("extractOnlyBtn"),
  copyTranscriptBtn: document.getElementById("copyTranscriptBtn"),

  // Settings
  settingsToggleBtn: document.getElementById("settingsToggleBtn"),
  closeSettingsBtn: document.getElementById("closeSettingsBtn"),
  settingsForm: document.getElementById("settingsForm"),
  apiKeyInput: document.getElementById("apiKeyInput"),
  toggleApiKeyVisibility: document.getElementById("toggleApiKeyVisibility"),
  modelSelect: document.getElementById("modelSelect"),
  defaultLengthSelect: document.getElementById("defaultLengthSelect"),
  testKeyBtn: document.getElementById("testKeyBtn"),
  saveSettingsBtn: document.getElementById("saveSettingsBtn"),
  settingsStatus: document.getElementById("settingsStatus"),
  clearCacheBtn: document.getElementById("clearCacheBtn")
};

/* ---------------- Utility Helpers ---------------- */

function showStatus(message, type = "error") {
  el.statusBanner.textContent = message;
  el.statusBanner.className = `banner banner-${type}`;
  el.statusBanner.classList.remove("hidden");
}

function hideStatus() {
  el.statusBanner.classList.add("hidden");
  el.statusBanner.textContent = "";
}

function showSettingsStatus(message, type = "success") {
  el.settingsStatus.textContent = message;
  el.settingsStatus.className = `settings-status banner-${type}`;
  el.settingsStatus.classList.remove("hidden");
}

function escapeHtml(text) {
  return String(text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function parseTimestampToSeconds(ts) {
  if (!ts) return null;
  const parts = ts.replace(/[\[\]]/g, "").split(":").map(Number);
  if (parts.some(Number.isNaN)) return null;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return null;
}

async function copyTextWithFeedback(button, text) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    const original = button.textContent;
    button.textContent = "Copied!";
    setTimeout(() => {
      button.textContent = original;
    }, 1500);
  } catch {
    showStatus("Could not copy to clipboard.", "error");
  }
}

/* ---------------- Tab & Settings Navigation ---------------- */

function switchTab(tabName) {
  state.activeTab = tabName;
  state.settingsOpen = false;

  el.tabNav.classList.remove("hidden");
  el.controlsBar.classList.remove("hidden");

  el.tabButtons.forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tabName);
  });

  Object.entries(el.panels).forEach(([name, panelEl]) => {
    panelEl.classList.toggle("active", name === tabName);
  });
}

function openSettings() {
  state.settingsOpen = true;
  el.tabNav.classList.add("hidden");
  el.controlsBar.classList.add("hidden");
  el.settingsStatus.classList.add("hidden");

  Object.entries(el.panels).forEach(([name, panelEl]) => {
    panelEl.classList.toggle("active", name === "settings");
  });
}

function closeSettings() {
  switchTab(state.activeTab || "summary");
}

/* ---------------- Chrome Tab Messaging ---------------- */

async function ensureContentScriptAndSend(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch {
    // If the YouTube tab was already open before installing/reloading the extension,
    // inject the content script dynamically and retry once.
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content/youtube-transcript.js"]
    });
    return await chrome.tabs.sendMessage(tabId, message);
  }
}

async function seekVideoToTimestamp(timestampStr) {
  const seconds = parseTimestampToSeconds(timestampStr);
  if (seconds === null || !state.tabId) return;

  try {
    await ensureContentScriptAndSend(state.tabId, {
      type: "SEEK_TO_TIME",
      seconds
    });
  } catch {
    // Ignore if tab is closed or unavailable
  }
}

/* ---------------- Storage Helpers ---------------- */

async function loadSettings() {
  const stored = await chrome.storage.local.get([
    "geminiApiKey",
    "geminiModel",
    "summaryLength"
  ]);

  const availableModels = Array.from(el.modelSelect.options).map((opt) => opt.value);
  const storedModel = stored.geminiModel;
  const resolvedModel =
    storedModel && availableModels.includes(storedModel)
      ? storedModel
      : DEFAULT_GEMINI_MODEL;

  // Keep existing API key while migrating any unavailable saved model to the new default
  if (storedModel && storedModel !== resolvedModel) {
    await chrome.storage.local.set({ geminiModel: resolvedModel });
  }

  state.apiKey = stored.geminiApiKey || "";
  state.model = resolvedModel;
  state.summaryLength = stored.summaryLength || "medium";

  el.apiKeyInput.value = state.apiKey;
  el.modelSelect.value = state.model;
  el.defaultLengthSelect.value = state.summaryLength;
  el.lengthSelect.value = state.summaryLength;

  el.apiKeyBanner.classList.toggle("hidden", Boolean(state.apiKey));
}

async function loadVideoCache(videoId) {
  if (!videoId) return;
  const key = `${VIDEO_CACHE_PREFIX}${videoId}`;
  const stored = await chrome.storage.local.get(key);
  const cached = stored[key];

  if (!cached) return;

  state.transcriptText = cached.transcriptText || "";
  state.language = cached.language || "";
  state.segmentCount = cached.segmentCount || 0;
  state.summaryData = cached.summaryData || null;
  state.chatHistory = Array.isArray(cached.chatHistory) ? cached.chatHistory : [];
}

async function saveTranscriptToCache(transcriptRes) {
  if (!transcriptRes?.videoId) return;
  const key = `${VIDEO_CACHE_PREFIX}${transcriptRes.videoId}`;
  const existing = (await chrome.storage.local.get(key))[key] || {};
  await chrome.storage.local.set({
    [key]: {
      ...existing,
      videoId: transcriptRes.videoId,
      videoTitle: transcriptRes.title,
      channelName: transcriptRes.channel,
      language: transcriptRes.language,
      segmentCount: transcriptRes.segmentCount,
      transcriptText: transcriptRes.transcriptText,
      updatedAt: Date.now()
    }
  });
}

/* ---------------- UI Rendering ---------------- */

function renderSummary() {
  if (state.isBusy) {
    el.summaryEmpty.classList.add("hidden");
    el.summaryContent.classList.add("hidden");
    el.summaryLoading.classList.remove("hidden");
    return;
  }

  el.summaryLoading.classList.add("hidden");

  if (!state.summaryData) {
    el.summaryEmpty.classList.remove("hidden");
    el.summaryContent.classList.add("hidden");
    el.summariseBtnText.textContent = "Summarise Video";
    return;
  }

  el.summaryEmpty.classList.add("hidden");
  el.summaryContent.classList.remove("hidden");
  el.summariseBtnText.textContent = "Regenerate";

  const { tldr, summary, topics } = state.summaryData;

  if (tldr) {
    el.tldrCard.classList.remove("hidden");
    el.tldrText.textContent = tldr;
  } else {
    el.tldrCard.classList.add("hidden");
  }

  el.topicsRow.innerHTML = "";
  if (Array.isArray(topics) && topics.length > 0) {
    topics.forEach((topic) => {
      const span = document.createElement("span");
      span.className = "topic-tag";
      span.textContent = topic;
      el.topicsRow.appendChild(span);
    });
  }

  el.summaryText.innerHTML = "";
  const paragraphs = String(summary || "")
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean);

  paragraphs.forEach((paragraph) => {
    const p = document.createElement("p");
    p.textContent = paragraph;
    el.summaryText.appendChild(p);
  });
}

function renderKeyPoints() {
  const keyPoints = state.summaryData?.keyPoints || [];
  if (keyPoints.length === 0) {
    el.keypointsEmpty.classList.remove("hidden");
    el.keypointsContent.classList.add("hidden");
    return;
  }

  el.keypointsEmpty.classList.add("hidden");
  el.keypointsContent.classList.remove("hidden");
  el.keypointsList.innerHTML = "";

  keyPoints.forEach((kp) => {
    const li = document.createElement("li");
    li.className = "keypoint-card";

    const top = document.createElement("div");
    top.className = "keypoint-top";

    if (kp.timestamp) {
      const tsBtn = document.createElement("button");
      tsBtn.className = "timestamp-btn";
      tsBtn.type = "button";
      tsBtn.textContent = kp.timestamp;
      tsBtn.title = "Jump to this timestamp in the video";
      tsBtn.addEventListener("click", () => seekVideoToTimestamp(kp.timestamp));
      top.appendChild(tsBtn);
    }

    const title = document.createElement("span");
    title.className = "keypoint-title";
    title.textContent = kp.title || "Key Point";
    top.appendChild(title);

    const detail = document.createElement("p");
    detail.className = "keypoint-detail";
    detail.textContent = kp.detail || "";

    li.appendChild(top);
    li.appendChild(detail);
    el.keypointsList.appendChild(li);
  });
}

function formatChatMessageHtml(text) {
  let safe = escapeHtml(text);
  // Render **bold** markdown cleanly
  safe = safe.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  // Turn timestamps like [01:25] or [1:02:10] into clickable buttons
  safe = safe.replace(/\[(\d{1,2}:\d{2}(?::\d{2})?)\]/g, (_match, ts) => {
    return `<button type="button" class="timestamp-btn chat-ts" data-ts="${ts}">${ts}</button>`;
  });
  return safe;
}

function renderChat() {
  // Remove previous bubbles while keeping chatWelcome element
  Array.from(el.chatMessages.children).forEach((child) => {
    if (child !== el.chatWelcome) {
      child.remove();
    }
  });

  if (state.chatHistory.length === 0) {
    el.chatWelcome.classList.remove("hidden");
    return;
  }

  el.chatWelcome.classList.add("hidden");

  state.chatHistory.forEach((msg) => {
    const bubble = document.createElement("div");
    bubble.className = `chat-bubble ${msg.role === "user" ? "user" : "model"}`;

    if (msg.role === "model") {
      bubble.innerHTML = formatChatMessageHtml(msg.text);
      bubble.querySelectorAll(".chat-ts").forEach((btn) => {
        btn.addEventListener("click", () => seekVideoToTimestamp(btn.dataset.ts));
      });
    } else {
      bubble.textContent = msg.text;
    }

    el.chatMessages.appendChild(bubble);
  });

  el.chatMessages.scrollTop = el.chatMessages.scrollHeight;
}

function renderTranscript() {
  if (!state.transcriptText) {
    el.transcriptEmpty.classList.remove("hidden");
    el.transcriptContent.classList.add("hidden");
    return;
  }

  el.transcriptEmpty.classList.add("hidden");
  el.transcriptContent.classList.remove("hidden");
  el.transcriptStats.textContent = `${state.segmentCount || "Transcript"} segments • ${state.language || "Default"}`;
  el.transcriptBody.textContent = state.transcriptText;
}

function renderAll() {
  renderSummary();
  renderKeyPoints();
  renderChat();
  renderTranscript();
}

/* ---------------- Core Actions ---------------- */

async function extractTranscriptIfNeeded(force = false) {
  if (state.transcriptText && !force) {
    return true;
  }

  if (!state.isYouTubeVideo || !state.tabId) {
    showStatus("Please open a YouTube video page first.", "error");
    return false;
  }

  const res = await ensureContentScriptAndSend(state.tabId, {
    type: "EXTRACT_TRANSCRIPT"
  });

  if (!res || !res.ok) {
    showStatus(res?.error || "Could not extract transcript from this video.", "error");
    return false;
  }

  state.videoId = res.videoId;
  state.videoTitle = res.title;
  state.channelName = res.channel;
  state.transcriptText = res.transcriptText;
  state.language = res.language;
  state.segmentCount = res.segmentCount;

  el.videoTitle.textContent = state.videoTitle;
  el.videoChannel.textContent = state.channelName;

  await saveTranscriptToCache(res);
  renderTranscript();
  return true;
}

async function handleSummarise() {
  hideStatus();

  if (!state.apiKey) {
    showStatus("Please add your Gemini API key in Settings first.", "warning");
    openSettings();
    return;
  }

  if (!state.isYouTubeVideo) {
    showStatus("Open a YouTube video page (youtube.com/watch?v=...) to summarise.", "error");
    return;
  }

  state.isBusy = true;
  el.summariseBtn.disabled = true;
  switchTab("summary");
  el.loadingMessage.textContent = "Extracting YouTube transcript...";
  renderSummary();

  try {
    const hasTranscript = await extractTranscriptIfNeeded();
    if (!hasTranscript) {
      return;
    }

    el.loadingMessage.textContent = "Generating AI summary and key points with Gemini...";

    const response = await chrome.runtime.sendMessage({
      type: "SUMMARIZE_VIDEO",
      payload: {
        videoId: state.videoId,
        videoTitle: state.videoTitle,
        channelName: state.channelName,
        transcriptText: state.transcriptText,
        lengthMode: el.lengthSelect.value
      }
    });

    if (!response || !response.ok) {
      showStatus(response?.error || "Failed to generate summary.", "error");
      return;
    }

    state.summaryData = response.summaryData;
    renderAll();
  } catch (err) {
    showStatus(err?.message || "Something went wrong while summarising.", "error");
  } finally {
    state.isBusy = false;
    el.summariseBtn.disabled = false;
    renderSummary();
  }
}

async function handleSendChat(questionText) {
  hideStatus();
  const userMessage = questionText.trim();
  if (!userMessage) return;

  if (!state.apiKey) {
    showStatus("Please add your Gemini API key in Settings to chat.", "warning");
    openSettings();
    return;
  }

  if (!state.isYouTubeVideo) {
    showStatus("Open a YouTube video page first.", "error");
    return;
  }

  el.chatInput.value = "";
  el.chatInput.disabled = true;
  el.chatSendBtn.disabled = true;

  // Show user message immediately
  const previousHistory = [...state.chatHistory];
  state.chatHistory = [...previousHistory, { role: "user", text: userMessage }];
  renderChat();

  // Add temporary typing bubble
  const typingBubble = document.createElement("div");
  typingBubble.className = "chat-bubble model";
  typingBubble.textContent = "Thinking...";
  el.chatMessages.appendChild(typingBubble);
  el.chatMessages.scrollTop = el.chatMessages.scrollHeight;

  try {
    const hasTranscript = await extractTranscriptIfNeeded();
    if (!hasTranscript) {
      state.chatHistory = previousHistory;
      renderChat();
      return;
    }

    const response = await chrome.runtime.sendMessage({
      type: "CHAT_WITH_VIDEO",
      payload: {
        videoId: state.videoId,
        videoTitle: state.videoTitle,
        channelName: state.channelName,
        transcriptText: state.transcriptText,
        chatHistory: previousHistory,
        userMessage
      }
    });

    if (!response || !response.ok) {
      state.chatHistory = previousHistory;
      renderChat();
      showStatus(response?.error || "Failed to get a reply from Gemini.", "error");
      return;
    }

    state.chatHistory = response.chatHistory;
    renderChat();
  } catch (err) {
    state.chatHistory = previousHistory;
    renderChat();
    showStatus(err?.message || "Chat error.", "error");
  } finally {
    el.chatInput.disabled = false;
    el.chatSendBtn.disabled = false;
    el.chatInput.focus();
  }
}

/* ---------------- Initialization ---------------- */

async function initPopup() {
  await loadSettings();

  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!activeTab || !activeTab.id || !activeTab.url) {
    el.videoTitle.textContent = "No active tab detected";
    el.summariseBtn.disabled = true;
    return;
  }

  state.tabId = activeTab.id;
  const isYouTube = /^https:\/\/www\.youtube\.com\/(watch|shorts|live)/.test(activeTab.url);

  if (!isYouTube) {
    state.isYouTubeVideo = false;
    el.videoTitle.textContent = "Not a YouTube video page";
    el.videoChannel.textContent = "Open any video on youtube.com to start";
    el.summariseBtn.disabled = true;
    renderAll();
    return;
  }

  state.isYouTubeVideo = true;

  try {
    const info = await ensureContentScriptAndSend(state.tabId, { type: "GET_VIDEO_INFO" });
    if (info?.ok && info.videoId) {
      state.videoId = info.videoId;
      state.videoTitle = info.title || "YouTube Video";
      state.channelName = info.channel || "YouTube";
      el.videoTitle.textContent = state.videoTitle;
      el.videoChannel.textContent = state.channelName;

      await loadVideoCache(state.videoId);
    } else {
      el.videoTitle.textContent = activeTab.title?.replace(/\s*-\s*YouTube$/, "") || "YouTube Video";
      el.videoChannel.textContent = "Ready to extract transcript";
    }
  } catch {
    el.videoTitle.textContent = "Refresh this YouTube tab once";
    el.videoChannel.textContent = "Needed after installing the extension";
  }

  renderAll();
}

/* ---------------- Event Listeners ---------------- */

el.tabButtons.forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});

el.summariseBtn.addEventListener("click", handleSummarise);

el.extractOnlyBtn.addEventListener("click", async () => {
  hideStatus();
  el.extractOnlyBtn.disabled = true;
  el.extractOnlyBtn.textContent = "Extracting...";
  await extractTranscriptIfNeeded(true);
  el.extractOnlyBtn.disabled = false;
  el.extractOnlyBtn.textContent = "Extract Transcript";
});

el.copySummaryBtn.addEventListener("click", () => {
  if (!state.summaryData) return;
  const text = [
    state.summaryData.tldr ? `TL;DR: ${state.summaryData.tldr}` : "",
    state.summaryData.summary || ""
  ]
    .filter(Boolean)
    .join("\n\n");
  copyTextWithFeedback(el.copySummaryBtn, text);
});

el.copyKeypointsBtn.addEventListener("click", () => {
  const points = state.summaryData?.keyPoints || [];
  const text = points
    .map((kp) => `- ${kp.timestamp ? `[${kp.timestamp}] ` : ""}${kp.title}: ${kp.detail}`)
    .join("\n");
  copyTextWithFeedback(el.copyKeypointsBtn, text);
});

el.copyTranscriptBtn.addEventListener("click", () => {
  copyTextWithFeedback(el.copyTranscriptBtn, state.transcriptText);
});

el.chatForm.addEventListener("submit", (e) => {
  e.preventDefault();
  handleSendChat(el.chatInput.value);
});

el.starterChips.forEach((chip) => {
  chip.addEventListener("click", () => {
    handleSendChat(chip.dataset.question || chip.textContent);
  });
});

el.clearChatBtn.addEventListener("click", async () => {
  state.chatHistory = [];
  renderChat();
  if (state.videoId) {
    const key = `${VIDEO_CACHE_PREFIX}${state.videoId}`;
    const existing = (await chrome.storage.local.get(key))[key];
    if (existing) {
      await chrome.storage.local.set({
        [key]: { ...existing, chatHistory: [] }
      });
    }
  }
});

// Settings Events
el.settingsToggleBtn.addEventListener("click", () => {
  if (state.settingsOpen) {
    closeSettings();
  } else {
    openSettings();
  }
});

el.openSettingsFromBannerBtn.addEventListener("click", openSettings);
el.closeSettingsBtn.addEventListener("click", closeSettings);

el.toggleApiKeyVisibility.addEventListener("click", () => {
  const isPassword = el.apiKeyInput.type === "password";
  el.apiKeyInput.type = isPassword ? "text" : "password";
  el.toggleApiKeyVisibility.textContent = isPassword ? "Hide" : "Show";
});

el.testKeyBtn.addEventListener("click", async () => {
  const apiKey = el.apiKeyInput.value.trim();
  const model = el.modelSelect.value;

  if (!apiKey) {
    showSettingsStatus("Enter an API key first.", "error");
    return;
  }

  el.testKeyBtn.disabled = true;
  el.testKeyBtn.textContent = "Testing...";

  const res = await chrome.runtime.sendMessage({
    type: "TEST_API_KEY",
    payload: { apiKey, model }
  });

  el.testKeyBtn.disabled = false;
  el.testKeyBtn.textContent = "Test Key";

  if (res?.ok) {
    showSettingsStatus("Success! Your Gemini API key works.", "success");
  } else {
    showSettingsStatus(res?.error || "API key test failed.", "error");
  }
});

el.settingsForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const apiKey = el.apiKeyInput.value.trim();
  const model = el.modelSelect.value;
  const summaryLength = el.defaultLengthSelect.value;

  await chrome.storage.local.set({
    geminiApiKey: apiKey,
    geminiModel: model,
    summaryLength
  });

  state.apiKey = apiKey;
  state.model = model;
  state.summaryLength = summaryLength;
  el.lengthSelect.value = summaryLength;
  el.apiKeyBanner.classList.toggle("hidden", Boolean(apiKey));

  showSettingsStatus("Settings saved!", "success");
});

el.clearCacheBtn.addEventListener("click", async () => {
  const all = await chrome.storage.local.get(null);
  const cacheKeys = Object.keys(all).filter((k) => k.startsWith(VIDEO_CACHE_PREFIX));
  if (cacheKeys.length > 0) {
    await chrome.storage.local.remove(cacheKeys);
  }
  state.summaryData = null;
  state.chatHistory = [];
  state.transcriptText = "";
  renderAll();
  showSettingsStatus(`Cleared ${cacheKeys.length} cached video(s).`, "success");
});

document.addEventListener("DOMContentLoaded", initPopup);
