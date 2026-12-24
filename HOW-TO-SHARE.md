# How to Share & Install Find That Word

No terminal or coding needed for the person receiving it! Everything runs **100% locally, privately, and free** on their own device.

---

## Sending to a Mac User

**File to send:**
- For newer Macs (M1/M2/M3/M4, 2020+): `dist/Find That Word-1.0.0-arm64.dmg`
- For older Intel Macs: `dist/Find That Word-1.0.0.dmg`

**Instructions you can copy-paste to them:**
> 1. Double-click the **Find That Word** file and drag **Find That Word** into your **Applications** folder.
> 2. Open your Applications folder, **right-click** **Find That Word**, and click **Open** (then click **Open** once more — Mac asks this the first time for independent apps).
> 3. The first time it opens, it will guide you through one quick download (**Ollama**, the free private AI helper) and download the offline word-finding brain automatically.
> 4. When asked for **Microphone** permission, click **Allow**.
> 5. After that, just double-click **Find That Word** anytime — it works completely offline and privately!
>
> **How to use it:**
> - Tap **Talk**, describe the word you're looking for (pause as long as you need), and tap **Done**.
> - Tap any word card to hear it out loud.
> - Tap **Close** on a word if it's getting warm to see 3 closer words right away.
> - Tap **✓ That's it** when you find your word.
> - Tap **⚙️** in the top-right to change the voice or add family names, doctors, and places under **Names**.

---

## Sending to a Windows User

**File to send:**
- `dist/Find That Word Setup 1.0.0.exe` (standard installer — creates a Desktop icon)
- or `dist/Find That Word 1.0.0.exe` (single-file portable app — no install needed)

**Instructions you can copy-paste to them:**
> 1. Double-click **Find That Word Setup.exe**.
>    - If Windows shows a blue "Windows protected your PC" screen, click **More info** → **Run anyway** (this appears for independent apps not sold through the Microsoft Store).
> 2. Open **Find That Word** from your Desktop.
> 3. On the first launch, click **Download Free Ollama App** if prompted, install it, and click **Continue**. It will automatically finish setting up the free offline AI once.
> 4. Allow microphone access when asked. From then on, it works 100% privately and offline!

---

## Sending to an Android Phone User (`.apk`)

The native offline Android app is in `android-app/` (Kotlin + Jetpack Compose + Google MediaPipe on-device Gemma).

**How to build the `.apk` file to send them (2 easy ways):**
1. **Easiest (zero installs on your Mac):** Push this folder to a free GitHub repo → click the **Actions** tab → click **Build Mac, Windows, and Android Installers** → download **Find-That-Word-Android** (`.apk`) — it also builds the Mac `.dmg` and Windows `.exe` automatically!
2. **Or locally:** Open the `android-app/` folder in **Android Studio** → click **Build → Build Bundle(s) / APK(s) → Build APK(s)**.

**Instructions for the Android phone:**
> 1. Download the **Find That Word (.apk)** file on the Android phone and tap it to install (tap **Allow from this source** if Android asks).
> 2. Open **Find That Word**, tap **⚙️ → AI**, and load the offline Gemma `.task` model file once (you can download `gemma3-4b` or `gemma-2b-it` `.task` from Hugging Face / Kaggle).
> 3. Tap **⚙️ → Voice** to pick a favorite natural voice and add family names under **Names**.
> 4. Done! Everything now runs 100% offline right on the phone.
