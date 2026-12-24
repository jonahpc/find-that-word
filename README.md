# Find That Word

A calm, free, 100% offline word-finding app designed for people with **aphasia**.

Describe the word you're looking for in your own words — take as long as you need, pause freely — and Find That Word suggests **1 to 3 everyday words** with big cards and natural spoken playback. Everything runs privately on your own device with no accounts, no subscriptions, and no cloud uploads.

## Download & Install

### Option 1 — Mac via Terminal (fastest, pulls directly from GitHub)
Downloads only the lightweight code from GitHub and pulls the local AI model (`gemma3:4b`) directly via Ollama:

```bash
curl -fsSL https://raw.githubusercontent.com/jonahpc/find-that-word/main/install.sh | bash
```

Then double-click **`Find That Word.command`** on your Desktop (it auto-updates from GitHub whenever you're online).

### Option 2 — Click-to-Download Installers (Mac `.dmg` & Android `.apk`)
Go to the [**Latest Release**](https://github.com/jonahpc/find-that-word/releases/latest) page:

- **Mac (Apple Silicon — M1/M2/M3/M4, 2020 or newer):** `Find-That-Word-...-Mac-Apple-Silicon.dmg`
- **Mac (older Intel Mac):** `Find-That-Word-...-Mac-Intel.dmg`
- **Android (phone or tablet):** `Find-That-Word-...-Android.apk`

*(None of the installers bundle the LLM weights — the offline language model is downloaded once locally on first launch.)*

## First-Time Setup

### Mac (`.dmg`)
1. Open the downloaded `.dmg` file and drag **Find That Word** into **Applications**.
2. Open **Applications**, right-click **Find That Word**, and click **Open** (macOS asks once for apps downloaded outside the App Store).
3. On first launch, follow the one-time setup prompt to install free local [Ollama](https://ollama.com) (the private on-device AI engine).
4. Allow **Microphone** access when asked.

### Android
1. Download the `.apk` file on your Android device and tap it to install (tap **Allow from this source** if prompted).
2. Open **Find That Word** and tap the one-time **Download offline AI** button (downloads the free local language model once).
3. Allow **Microphone** access when asked.

## Designed for Aphasia

- **Patient listening:** Tap **Talk**, pause as long as you need while searching for words, and tap **Done** when ready — it never cuts you off mid-pause.
- **Calm, uncluttered screen:** Large buttons, no live scrolling transcript while speaking, and no distracting follow-up questions.
- **1 to 3 big word cards:** Tap any word to hear it aloud, tap **Close** to see 3 closer words right away, or tap **That's it** when you find your word.
- **Personal Names:** Add family members, friends, doctors, pets, and favorite places in **⚙️ → Names** so they are recognized accurately.
- **100% private & free:** Speech recognition, text-to-speech, and word-finding all run locally on your Mac or Android device.

## For Developers

### Run locally (Mac)
Requires Node.js 18+, Python 3.12+, and [Ollama](https://ollama.com) with `gemma3:4b`:

```bash
git clone https://github.com/jonahpc/find-that-word.git
cd find-that-word
ollama pull gemma3:4b
npm start
```

Open `http://localhost:3000` in your browser, or run the Electron app:

```bash
cd desktop
npm install
npm start
```

### Build Mac & Android Releases
Pushing a version tag (e.g., `v1.0.8`) triggers GitHub Actions to build both Mac `.dmg` installers and the Android `.apk` and automatically publish them to **Releases**.
