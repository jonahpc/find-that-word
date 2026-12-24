# Find That Word

A calm, voice-first word-finding buddy designed for people living with **logopenic Primary Progressive Aphasia (lvPPA)** and Alzheimer's disease.

## Why it's designed this way
- **Patient listening (never cuts off mid-pause):** Tap once to start talking, pause as long as needed while searching for clues, and tap **"I'm Done"** when ready.
- **Short, big, visual answers:** Shows **1 to 3 large, high-contrast word cards** and reads them aloud calmly instead of overwhelming paragraphs.
- **Two modes built in:**
  - **Quick Help (Support Buddy):** Suggests the best word matches right away so they don't feel stuck mid-conversation.
  - **Gentle Hints (Speech Therapist style):** Walks through evidence-based cueing (meaning hint → starting sound → starting syllable) with a zero-pressure **"Show me the word"** button at any step.
- **My World (Personal Dictionary):** Family members can add names of children, doctors, pets, and favorite places in **Family Setup** — the app checks this list first and also passes those names to Whisper so names are heard accurately.
- **Works immediately with zero installs:** Runs in **Built-in Demo Mode** out of the box, and switches to **Live ChatGPT + Whisper + Natural Voice** the moment you add an OpenAI API key.

## Quick Start

Requires Node.js 18 or newer (no `npm install` needed).

```bash
cd /Users/jp38/.gemini/antigravity/scratch/find-that-word
npm start
```

Then open **http://localhost:3000** in your browser.

## Connecting ChatGPT (OpenAI)

1. Get an API key from [platform.openai.com/api-keys](https://platform.openai.com/api-keys).
2. Either:
   - Tap **⚙️ Family** in the top-right corner of the app, paste your key under **ChatGPT (OpenAI) Connection**, and tap **Save Connection**, **OR**
   - Copy `.env.example` to `.env` and set `OPENAI_API_KEY=sk-...`, then restart `npm start`.

## Trying It on an Android Phone

1. Because Android Chrome requires **HTTPS** to allow microphone access on a phone (other than `localhost`), the easiest way to test voice on an Android phone right away is to expose your running server with a free HTTPS tunnel, such as:
   ```bash
   npx cloudflared tunnel --url http://localhost:3000
   ```
   (Or deploy this folder to any Node host like Render, Railway, or Fly.io for a permanent private HTTPS link.)
2. Open that `https://...` link in **Chrome on Android**.
3. Tap Chrome's menu (**⋮**) → **Add to Home screen** → **Install**.
4. It now opens full-screen from the Android home screen just like a native app!

## Wrapping into a Native Android APK Later

Once you're happy with the experience, you can package `public/` directly into a native Android app with **Capacitor** (pointing API calls to your hosted backend URL) without rewriting the interface.
