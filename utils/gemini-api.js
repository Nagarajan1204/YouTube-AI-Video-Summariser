/**
 * utils/gemini-api.js
 *
 * Helper functions to communicate with the Google Gemini REST API.
 * Uses the `generateContent` endpoint with `X-goog-api-key` authentication.
 */

export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";

const GEMINI_API_BASE = "https://generativelanguage.googleapis.com/v1beta/models";

/**
 * Low-level wrapper around Gemini's generateContent REST endpoint.
 */
async function callGemini({
  apiKey,
  model = DEFAULT_GEMINI_MODEL,
  systemInstruction = null,
  contents,
  responseMimeType = "text/plain",
  temperature = 0.4
}) {
  if (!apiKey || !apiKey.trim()) {
    throw new Error("Gemini API key is missing. Open Settings to add your API key.");
  }

  const cleanModel = encodeURIComponent(model || DEFAULT_GEMINI_MODEL);
  const endpoint = `${GEMINI_API_BASE}/${cleanModel}:generateContent`;

  const requestBody = {
    contents,
    generationConfig: {
      temperature,
      responseMimeType
    }
  };

  if (systemInstruction) {
    requestBody.systemInstruction = {
      parts: [{ text: systemInstruction }]
    };
  }

  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-goog-api-key": apiKey.trim()
      },
      body: JSON.stringify(requestBody)
    });
  } catch (networkError) {
    throw new Error(`Network error while contacting Gemini API: ${networkError.message}`);
  }

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    const apiMessage = data?.error?.message || `HTTP ${response.status}`;
    if (response.status === 400 || response.status === 401 || response.status === 403) {
      throw new Error(`API Key / Request Error: ${apiMessage}`);
    }
    if (response.status === 429) {
      throw new Error("Rate limit reached on your Gemini API key. Wait a moment and try again.");
    }
    throw new Error(`Gemini API Error: ${apiMessage}`);
  }

  const candidate = data?.candidates?.[0];
  const parts = candidate?.content?.parts;

  if (!Array.isArray(parts) || parts.length === 0) {
    const blockReason = data?.promptFeedback?.blockReason || candidate?.finishReason;
    throw new Error(
      blockReason
        ? `Gemini could not respond (reason: ${blockReason}).`
        : "Gemini returned an empty response."
    );
  }

  return parts.map((p) => p.text || "").join("").trim();
}

/**
 * Safely parse JSON returned by Gemini, even if wrapped in markdown code blocks.
 */
function safeParseJson(rawText) {
  const trimmed = rawText.trim();
  const fenceMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  const candidate = fenceMatch ? fenceMatch[1] : trimmed;
  return JSON.parse(candidate);
}

/**
 * Generate a structured summary, TL;DR, topics, and timestamped key points
 * from a YouTube video transcript.
 */
export async function generateSummaryAndKeyPoints({
  apiKey,
  model = DEFAULT_GEMINI_MODEL,
  videoTitle,
  channelName,
  transcriptText,
  lengthMode = "medium"
}) {
  const lengthGuides = {
    short: "Keep the summary brief (1 short paragraph, ~80-120 words) and include 4-5 key points.",
    medium: "Write a clear summary (2-3 paragraphs, ~180-250 words) and include 5-7 key points.",
    detailed: "Write a thorough summary (3-5 paragraphs, ~300-450 words) and include 7-10 key points."
  };

  const lengthInstruction = lengthGuides[lengthMode] || lengthGuides.medium;

  const systemInstruction = [
    "You are an expert AI video analyst who turns YouTube transcripts into clear, beginner-friendly summaries.",
    "Always base your response strictly on the provided transcript. Do not invent facts not present in the transcript.",
    "Return valid JSON only matching this exact schema:",
    "{",
    '  "tldr": "One crisp sentence summarizing the whole video.",',
    '  "summary": "Well-structured summary paragraphs separated by double newlines (\\n\\n).",',
    '  "topics": ["Topic 1", "Topic 2", "Topic 3"],',
    '  "keyPoints": [',
    '    { "timestamp": "01:25", "title": "Short heading", "detail": "1-2 sentence explanation." }',
    "  ]",
    "}"
  ].join("\n");

  const prompt = [
    `Video Title: ${videoTitle}`,
    `Channel: ${channelName}`,
    `Length Preference: ${lengthInstruction}`,
    "",
    "Transcript:",
    transcriptText
  ].join("\n");

  const rawOutput = await callGemini({
    apiKey,
    model,
    systemInstruction,
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    responseMimeType: "application/json",
    temperature: 0.3
  });

  try {
    const parsed = safeParseJson(rawOutput);
    return {
      tldr: typeof parsed.tldr === "string" ? parsed.tldr : "",
      summary: typeof parsed.summary === "string" ? parsed.summary : rawOutput,
      topics: Array.isArray(parsed.topics) ? parsed.topics.slice(0, 6) : [],
      keyPoints: Array.isArray(parsed.keyPoints)
        ? parsed.keyPoints.map((kp) => ({
            timestamp: kp?.timestamp ? String(kp.timestamp) : "",
            title: kp?.title ? String(kp.title) : "Key Point",
            detail: kp?.detail ? String(kp.detail) : ""
          }))
        : []
    };
  } catch {
    // Graceful fallback if JSON parsing fails for any reason
    return {
      tldr: "",
      summary: rawOutput,
      topics: [],
      keyPoints: []
    };
  }
}

/**
 * Send a multi-turn chat message grounded in the video's transcript.
 */
export async function chatWithVideo({
  apiKey,
  model = DEFAULT_GEMINI_MODEL,
  videoTitle,
  channelName,
  transcriptText,
  chatHistory = [],
  userMessage
}) {
  const systemInstruction = [
    "You are a helpful AI assistant answering questions about a specific YouTube video.",
    "Use ONLY the transcript below as your source of truth.",
    "When helpful, reference timestamps from the transcript like [02:14].",
    "If the user asks something that is not covered in the video, say clearly that the video does not mention it.",
    "Keep answers clear, accurate, and easy to understand.",
    "",
    `Video Title: ${videoTitle}`,
    `Channel: ${channelName}`,
    "",
    "--- VIDEO TRANSCRIPT ---",
    transcriptText
  ].join("\n");

  // Keep up to the last 16 messages to stay fast and concise
  const recentHistory = chatHistory.slice(-16).map((msg) => ({
    role: msg.role === "model" ? "model" : "user",
    parts: [{ text: msg.text }]
  }));

  const contents = [
    ...recentHistory,
    { role: "user", parts: [{ text: userMessage }] }
  ];

  return callGemini({
    apiKey,
    model,
    systemInstruction,
    contents,
    responseMimeType: "text/plain",
    temperature: 0.4
  });
}

/**
 * Quick test call to verify that a Gemini API key is valid.
 */
export async function verifyGeminiApiKey(apiKey, model = DEFAULT_GEMINI_MODEL) {
  const reply = await callGemini({
    apiKey,
    model,
    contents: [{ role: "user", parts: [{ text: 'Reply with the single word "OK".' }] }],
    responseMimeType: "text/plain",
    temperature: 0
  });
  return Boolean(reply);
}
