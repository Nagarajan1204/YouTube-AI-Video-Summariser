# YouTube AI Video Summariser (Chrome Extension - Manifest V3)

A beginner-friendly Chrome Extension that extracts YouTube video transcripts, generates AI summaries and timestamped key points, and lets you chat with any YouTube video using the **Google Gemini API**.

---

## Project Folder Structure

```text
youtube-ai-summariser/
├── manifest.json              # Chrome Extension Manifest V3 configuration
├── README.md                  # Setup & architecture guide
├── icons/                     # Extension toolbar & Chrome Web Store icons
│   ├── icon16.png
│   ├── icon48.png
│   └── icon128.png
├── background/
│   └── service-worker.js      # Background service worker (calls Gemini API & caches data)
├── content/
│   └── youtube-transcript.js  # Content script (extracts YouTube transcript & seeks video)
├── popup/
│   ├── popup.html             # Popup UI structure (Summary, Key Points, Chat, Transcript, Settings)
│   ├── popup.css              # Popup UI styling
│   └── popup.js               # Popup UI logic & messaging
└── utils/
    └── gemini-api.js          # Google Gemini API helper functions
```

---

## How to Install & Test in Chrome

1. **Get a free Gemini API Key**
   - Visit [Google AI Studio](https://aistudio.google.com/apikey) and sign in with your Google account.
   - Click **Create API Key** and copy it.

2. **Load the Extension in Google Chrome**
   - Open Chrome and go to `chrome://extensions`.
   - Turn on **Developer mode** (top-right toggle).
   - Click **Load unpacked**.
   - Select the `youtube-ai-summariser` folder.

3. **Configure Your API Key**
   - Click the **YouTube AI Summariser** icon in your Chrome toolbar (pin it via the puzzle icon if needed).
   - Click the **⚙ (Settings)** icon in the top-right corner of the popup.
   - Paste your Gemini API key, click **Test Key** to confirm it works, and click **Save Settings**.

4. **Summarise & Chat**
   - Open any YouTube video that has captions/subtitles (`https://www.youtube.com/watch?v=...`).
   - Open the extension popup and click **Summarise Video**.
   - Browse the **Summary**, **Key Points** (click timestamps to jump in the video!), **Chat**, and **Transcript** tabs.
