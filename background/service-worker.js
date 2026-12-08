/**
 * background/service-worker.js
 *
 * Manifest V3 Background Service Worker.
 * Runs in the background to securely send requests to the Google Gemini API
 * and save cached summaries & chat history in chrome.storage.local.
 */

import {
  DEFAULT_GEMINI_MODEL,
  generateSummaryAndKeyPoints,
  chatWithVideo,
  verifyGeminiApiKey
} from "../utils/gemini-api.js";

const VIDEO_CACHE_PREFIX = "video_cache_";

const DEPRECATED_MODELS = new Set(["gemini-2.5-flash"]);

/**
 * Read saved extension settings from chrome.storage.local.
 */
async function getSettings() {
  const stored = await chrome.storage.local.get([
    "geminiApiKey",
    "geminiModel",
    "summaryLength"
  ]);
  const rawModel = stored.geminiModel;
  const model =
    !rawModel || DEPRECATED_MODELS.has(rawModel)
      ? DEFAULT_GEMINI_MODEL
      : rawModel;

  return {
    apiKey: stored.geminiApiKey || "",
    model,
    summaryLength: stored.summaryLength || "medium"
  };
}

/**
 * Save or update cached data (transcript, summary, chat) for a specific video ID.
 */
async function updateVideoCache(videoId, partialData) {
  if (!videoId) return;
  const key = `${VIDEO_CACHE_PREFIX}${videoId}`;
  const existing = (await chrome.storage.local.get(key))[key] || {};
  const updated = {
    ...existing,
    ...partialData,
    updatedAt: Date.now()
  };
  await chrome.storage.local.set({ [key]: updated });
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "SUMMARIZE_VIDEO") {
    (async () => {
      try {
        const settings = await getSettings();
        const {
          videoId,
          videoTitle,
          channelName,
          transcriptText,
          lengthMode
        } = message.payload;

        const summaryData = await generateSummaryAndKeyPoints({
          apiKey: settings.apiKey,
          model: settings.model,
          videoTitle,
          channelName,
          transcriptText,
          lengthMode: lengthMode || settings.summaryLength
        });

        await updateVideoCache(videoId, {
          videoId,
          videoTitle,
          channelName,
          transcriptText,
          summaryData,
          lengthMode: lengthMode || settings.summaryLength
        });

        sendResponse({ ok: true, summaryData });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err?.message || "Failed to generate summary."
        });
      }
    })();
    return true;
  }

  if (message?.type === "CHAT_WITH_VIDEO") {
    (async () => {
      try {
        const settings = await getSettings();
        const {
          videoId,
          videoTitle,
          channelName,
          transcriptText,
          chatHistory,
          userMessage
        } = message.payload;

        const replyText = await chatWithVideo({
          apiKey: settings.apiKey,
          model: settings.model,
          videoTitle,
          channelName,
          transcriptText,
          chatHistory,
          userMessage
        });

        const updatedHistory = [
          ...chatHistory,
          { role: "user", text: userMessage },
          { role: "model", text: replyText }
        ];

        await updateVideoCache(videoId, {
          chatHistory: updatedHistory
        });

        sendResponse({
          ok: true,
          replyText,
          chatHistory: updatedHistory
        });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err?.message || "Failed to get AI chat reply."
        });
      }
    })();
    return true;
  }

  if (message?.type === "TEST_API_KEY") {
    (async () => {
      try {
        const { apiKey, model } = message.payload || {};
        await verifyGeminiApiKey(apiKey, model || DEFAULT_GEMINI_MODEL);
        sendResponse({ ok: true });
      } catch (err) {
        sendResponse({
          ok: false,
          error: err?.message || "API key verification failed."
        });
      }
    })();
    return true;
  }
});
