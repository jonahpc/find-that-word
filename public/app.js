// Find That Word — 100% Local & Private voice-first word retrieval (Ollama + Whisper + Kokoro)

const STORAGE_KEYS = {
  prefs: 'ftw_prefs_v3',
  personal: 'ftw_personal_v2',
  history: 'ftw_history_v1',
};

const DEFAULT_PREFS = {
  autoSpeak: true,
  speechSpeed: 0.93,
  deviceVoiceURI: '',
};

const ROBOTIC_VOICES = [
  'albert', 'bad news', 'bahh', 'bells', 'boing', 'bubbles', 'cellos', 'eddy',
  'flo', 'fred', 'good news', 'grandma', 'grandpa', 'jester', 'junior', 'kathy',
  'organ', 'ralph', 'reed', 'rocko', 'sandy', 'shelley', 'superstar', 'trinoids',
  'whisper', 'wobble', 'zarvox', 'espeak',
];

const PREFERRED_VOICE_PATTERNS = [
  /google us english/i,
  /natural/i,
  /neural/i,
  /premium/i,
  /enhanced/i,
  /siri/i,
  /^samantha/i,
  /^ava/i,
  /^zoe/i,
  /^karen/i,
  /^daniel/i,
];

const state = {
  prefs: loadJson(STORAGE_KEYS.prefs, DEFAULT_PREFS),
  personalItems: loadPersonalItems(),
  history: loadJson(STORAGE_KEYS.history, []),
  serverStatus: {
    provider: 'local',
    engine: 'setup',
    ollamaReady: false,
    ollamaModel: 'gemma3:4b',
    ollamaModels: [],
    localWhisperReady: false,
    localKokoroReady: false,
    localVoice: 'af_heart',
    hasApiKey: false,
    model: 'gpt-4o-mini',
    ttsVoice: 'coral',
    keyPreview: '',
  },
  availableVoices: [],

  // Turn-by-turn word retrieval memory
  turns: [],
  rejectedWords: [],
  closeWords: [],
  lastResult: null,
  selectedCandidate: null,

  // Voice capture
  isListening: false,
  transcriptFinal: '',
  transcriptInterim: '',
  recognition: null,
  mediaRecorder: null,
  mediaStream: null,
  audioChunks: [],
  cancelRequested: false,
  micHeardSound: false,
  audioContext: null,
  meterRaf: null,

  // Playback
  currentAudio: null,
  ttsCache: new Map(),
};

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return structuredClone(fallback);
    const parsed = JSON.parse(raw);
    if (Array.isArray(fallback)) {
      return Array.isArray(parsed) ? parsed : structuredClone(fallback);
    }
    return { ...structuredClone(fallback), ...parsed };
  } catch {
    return structuredClone(fallback);
  }
}

function loadPersonalItems() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.personal);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function savePrefs() {
  localStorage.setItem(STORAGE_KEYS.prefs, JSON.stringify(state.prefs));
}

function savePersonalItems() {
  localStorage.setItem(STORAGE_KEYS.personal, JSON.stringify(state.personalItems));
}

function saveHistory() {
  localStorage.setItem(STORAGE_KEYS.history, JSON.stringify(state.history.slice(0, 30)));
}

// ---------- DOM Elements ----------
const el = {
  noticeBanner: document.getElementById('noticeBanner'),
  noticeText: document.getElementById('noticeText'),
  noticeCopyLogBtn: document.getElementById('noticeCopyLogBtn'),
  noticeReportBugBtn: document.getElementById('noticeReportBugBtn'),

  stageTalk: document.getElementById('stageTalk'),
  stageLoading: document.getElementById('stageLoading'),
  stageResults: document.getElementById('stageResults'),
  stageFound: document.getElementById('stageFound'),

  talkBtn: document.getElementById('talkBtn'),
  listeningCue: document.getElementById('listeningCue'),
  voiceOrb: document.getElementById('voiceOrb'),
  orbIdleIcon: document.getElementById('orbIdleIcon'),
  micIcon: document.getElementById('micIcon'),
  voiceBars: document.getElementById('voiceBars'),
  micLabel: document.getElementById('micLabel'),
  cancelTalkBtn: document.getElementById('cancelTalkBtn'),
  toggleTypeBtn: document.getElementById('toggleTypeBtn'),
  typeForm: document.getElementById('typeForm'),
  clueInput: document.getElementById('clueInput'),
  guideStart: document.getElementById('guideStart'),
  guideStop: document.getElementById('guideStop'),
  startFreshFromTalkBtn: document.getElementById('startFreshFromTalkBtn'),

  replayReplyBtn: document.getElementById('replayReplyBtn'),
  wordCardsContainer: document.getElementById('wordCardsContainer'),
  addMoreClueBtn: document.getElementById('addMoreClueBtn'),
  startFreshBtn: document.getElementById('startFreshBtn'),

  foundEmoji: document.getElementById('foundEmoji'),
  foundWord: document.getElementById('foundWord'),
  foundSpeakBtn: document.getElementById('foundSpeakBtn'),
  findAnotherBtn: document.getElementById('findAnotherBtn'),

  openSetupBtn: document.getElementById('openSetupBtn'),
  demoConnectBtn: document.getElementById('demoConnectBtn'),
  closeSetupBtn: document.getElementById('closeSetupBtn'),
  setupModal: document.getElementById('setupModal'),
  sheetTabs: document.querySelectorAll('.sheet-tab'),
  tabVoice: document.getElementById('tabVoice'),
  tabPeople: document.getElementById('tabPeople'),
  tabAi: document.getElementById('tabAi'),

  localVoiceBlock: document.getElementById('localVoiceBlock'),
  localVoiceSelect: document.getElementById('localVoiceSelect'),
  testLocalVoiceBtn: document.getElementById('testLocalVoiceBtn'),
  openaiVoiceBlock: document.getElementById('openaiVoiceBlock'),
  apiVoiceSelect: document.getElementById('apiVoiceSelect'),
  testOpenAIVoiceBtn: document.getElementById('testOpenAIVoiceBtn'),
  deviceVoiceBlock: document.getElementById('deviceVoiceBlock'),
  deviceVoiceSelect: document.getElementById('deviceVoiceSelect'),
  testDeviceVoiceBtn: document.getElementById('testDeviceVoiceBtn'),
  speedPills: document.querySelectorAll('#speedPills .choice-pill'),
  prefAutoSpeak: document.getElementById('prefAutoSpeak'),

  personalForm: document.getElementById('personalForm'),
  personalName: document.getElementById('personalName'),
  personalClues: document.getElementById('personalClues'),
  personalList: document.getElementById('personalList'),

  apiStatusPill: document.getElementById('apiStatusPill'),
  localStackSummary: document.getElementById('localStackSummary'),
  ollamaModelGroup: document.getElementById('ollamaModelGroup'),
  ollamaModelSelect: document.getElementById('ollamaModelSelect'),
  apiConfigForm: document.getElementById('apiConfigForm'),
  apiKeyInput: document.getElementById('apiKeyInput'),
  apiModelSelect: document.getElementById('apiModelSelect'),
  useLocalBtn: document.getElementById('useLocalBtn'),
  apiSaveMsg: document.getElementById('apiSaveMsg'),
  insecureContextNote: document.getElementById('insecureContextNote'),

  historyBlock: document.getElementById('historyBlock'),
  historyList: document.getElementById('historyList'),
  clearHistoryBtn: document.getElementById('clearHistoryBtn'),
  appVersionLabel: document.getElementById('appVersionLabel'),
  cornerVersion: document.getElementById('cornerVersion'),
  refreshLogsBtn: document.getElementById('refreshLogsBtn'),
  copyLogsUiBtn: document.getElementById('copyLogsUiBtn'),
  reportBugUiBtn: document.getElementById('reportBugUiBtn'),
  openLogsFolderBtn: document.getElementById('openLogsFolderBtn'),
  logsViewer: document.getElementById('logsViewer'),
};

// ---------- Device Fallback Voice Ranking ----------
function scoreVoice(voice) {
  const name = (voice.name || '').toLowerCase();
  const lang = (voice.lang || '').toLowerCase();
  if (!lang.startsWith('en')) return -1000;
  if (ROBOTIC_VOICES.some((bad) => name.includes(bad))) return -500;
  let score = lang === 'en-us' ? 20 : 12;
  for (let i = 0; i < PREFERRED_VOICE_PATTERNS.length; i++) {
    if (PREFERRED_VOICE_PATTERNS[i].test(voice.name)) {
      score += 100 - i * 4;
      break;
    }
  }
  if (!voice.localService) score += 15;
  return score;
}

function loadDeviceVoices() {
  if (!('speechSynthesis' in window)) return;
  const raw = window.speechSynthesis.getVoices() || [];
  if (!raw.length) return;
  const english = raw
    .filter((v) => (v.lang || '').toLowerCase().startsWith('en'))
    .filter((v) => !ROBOTIC_VOICES.some((bad) => (v.name || '').toLowerCase().includes(bad)))
    .sort((a, b) => scoreVoice(b) - scoreVoice(a));

  state.availableVoices = english.length ? english : raw;
  if (!state.prefs.deviceVoiceURI || !state.availableVoices.some((v) => v.voiceURI === state.prefs.deviceVoiceURI)) {
    state.prefs.deviceVoiceURI = state.availableVoices[0]?.voiceURI || '';
    savePrefs();
  }
  el.deviceVoiceSelect.innerHTML = '';
  state.availableVoices.forEach((v) => {
    const opt = document.createElement('option');
    opt.value = v.voiceURI;
    opt.textContent = `${v.name} (${v.lang})`;
    if (v.voiceURI === state.prefs.deviceVoiceURI) opt.selected = true;
    el.deviceVoiceSelect.appendChild(opt);
  });
}

if ('speechSynthesis' in window) {
  loadDeviceVoices();
  window.speechSynthesis.onvoiceschanged = loadDeviceVoices;
}

// ---------- UI Helpers ----------
function showStage(name) {
  el.stageTalk.classList.toggle('hidden', name !== 'talk');
  el.stageLoading.classList.toggle('hidden', name !== 'loading');
  el.stageResults.classList.toggle('hidden', name !== 'results');
  el.stageFound.classList.toggle('hidden', name !== 'found');
}

function showNotice(message, isError = false) {
  if (!message) {
    el.noticeBanner.classList.add('hidden');
    el.noticeText.textContent = '';
    el.noticeCopyLogBtn.classList.add('hidden');
    el.noticeReportBugBtn.classList.add('hidden');
    return;
  }
  el.noticeText.textContent = message;
  el.noticeBanner.classList.toggle('error', isError);
  el.noticeCopyLogBtn.classList.toggle('hidden', !isError);
  el.noticeReportBugBtn.classList.toggle('hidden', !isError);
  el.noticeBanner.classList.remove('hidden');
}

function updateTalkStageUI() {
  const inProgress = state.turns.length > 0;
  el.startFreshFromTalkBtn.classList.toggle('hidden', !inProgress);
}

// ---------- Speech Output (Local Kokoro-82M) ----------
function stopSpeaking() {
  if (state.currentAudio) {
    state.currentAudio.pause();
    state.currentAudio = null;
  }
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
}

function canUseServerTTS() {
  const useLocal = state.serverStatus.provider === 'local' || !state.serverStatus.hasApiKey;
  return useLocal ? state.serverStatus.localKokoroReady : state.serverStatus.hasApiKey;
}

async function speakText(text, forceSpeak = false, overrideVoice = '') {
  if (!text) return;
  if (!forceSpeak && !state.prefs.autoSpeak) return;
  stopSpeaking();

  const speed = Number(state.prefs.speechSpeed) || 0.93;

  if (canUseServerTTS()) {
    const useLocal = state.serverStatus.provider === 'local' || !state.serverStatus.hasApiKey;
    const voice = overrideVoice || (useLocal ? state.serverStatus.localVoice : state.serverStatus.ttsVoice);
    const cacheKey = `${useLocal ? 'local' : 'openai'}:${voice}:${speed}:${text}`;
    try {
      let audioUrl = state.ttsCache.get(cacheKey);
      if (!audioUrl) {
        const res = await fetch('/api/speak', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, speed, voice }),
        });
        if (!res.ok) throw new Error('TTS unavailable');
        const blob = await res.blob();
        audioUrl = URL.createObjectURL(blob);
        state.ttsCache.set(cacheKey, audioUrl);
      }
      const audio = new Audio(audioUrl);
      state.currentAudio = audio;
      await audio.play();
      return;
    } catch {
      // fall back to device voice
    }
  }

  if ('speechSynthesis' in window) {
    if (!state.availableVoices.length) loadDeviceVoices();
    const utter = new SpeechSynthesisUtterance(text);
    const chosen = state.availableVoices.find((v) => v.voiceURI === state.prefs.deviceVoiceURI);
    if (chosen) {
      utter.voice = chosen;
      utter.lang = chosen.lang;
    } else {
      utter.lang = 'en-US';
    }
    utter.rate = speed;
    window.speechSynthesis.speak(utter);
  }
}

// ---------- Patient Voice Capture + Live Voice Bars ----------
const SpeechRecognitionCtor = window.SpeechRecognition || window.webkitSpeechRecognition || null;

function setListeningUI(listening) {
  el.talkBtn.classList.toggle('listening', listening);
  el.talkBtn.setAttribute('aria-pressed', String(listening));
  el.voiceOrb.classList.toggle('listening', listening);
  el.orbIdleIcon.classList.toggle('hidden', listening);
  el.voiceBars.classList.toggle('hidden', !listening);
  el.micIcon.textContent = listening ? '✓' : '🎤';
  el.micLabel.textContent = listening ? 'Done' : 'Talk';
  el.cancelTalkBtn.classList.toggle('hidden', !listening);
  if (el.listeningCue) el.listeningCue.classList.toggle('hidden', !listening);
  if (el.guideStart) el.guideStart.classList.toggle('active', !listening);
  if (el.guideStop) {
    el.guideStop.classList.toggle('active', listening);
    el.guideStop.classList.toggle('stop-active', listening);
  }
}

function stopVoiceMeter() {
  if (state.meterRaf) {
    cancelAnimationFrame(state.meterRaf);
    state.meterRaf = null;
  }
  if (state.audioContext) {
    state.audioContext.close().catch(() => {});
    state.audioContext = null;
  }
  el.voiceOrb.style.setProperty('--voice-scale', '1');
  el.voiceOrb.style.setProperty('--aura-scale', '1');
  el.voiceOrb.style.setProperty('--aura-opacity', '0');
  el.voiceOrb.style.setProperty('--btn-scale', '1');
  el.voiceBars.querySelectorAll('span').forEach((bar) => {
    bar.style.height = '14px';
  });
}

function startVoiceMeter(stream) {
  stopVoiceMeter();
  state.micHeardSound = false;
  const bars = Array.from(el.voiceBars.querySelectorAll('span'));
  const weights = [0.68, 0.92, 1.0, 0.9, 0.65];

  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const source = ctx.createMediaStreamSource(stream);
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    analyser.smoothingTimeConstant = 0.72;
    source.connect(analyser);
    const freqData = new Uint8Array(analyser.frequencyBinCount);
    state.audioContext = ctx;

    const binRanges = [[2, 5], [5, 10], [10, 18], [18, 28], [28, 42]];

    const tick = () => {
      if (!state.isListening) return;
      analyser.getByteFrequencyData(freqData);
      let overall = 0;
      const t = performance.now() / 600;

      for (let b = 0; b < bars.length; b++) {
        const [start, end] = binRanges[b];
        let sum = 0;
        for (let i = start; i < end && i < freqData.length; i++) sum += freqData[i];
        const avg = sum / Math.max(1, end - start) / 255;
        overall += avg;
        const idleBreath = 12 + Math.sin(t + b * 0.9) * 3;
        const height = Math.min(56, idleBreath + avg * 56 * weights[b]);
        bars[b].style.height = `${Math.round(height)}px`;
      }

      const level = overall / bars.length;
      if (level > 0.05) state.micHeardSound = true;

      el.voiceOrb.style.setProperty('--voice-scale', (1 + Math.min(0.24, level * 0.75)).toFixed(3));
      el.voiceOrb.style.setProperty('--aura-scale', (1 + Math.min(0.42, level * 1.25)).toFixed(3));
      el.voiceOrb.style.setProperty('--btn-scale', (1 + Math.min(0.06, level * 0.18)).toFixed(3));
      el.voiceOrb.style.setProperty('--aura-opacity', Math.min(0.95, 0.35 + level * 1.6).toFixed(2));

      state.meterRaf = requestAnimationFrame(tick);
    };
    state.meterRaf = requestAnimationFrame(tick);
  } catch {
    // optional visual feedback
  }
}

function canUseServerWhisper() {
  return state.serverStatus.localWhisperReady || state.serverStatus.hasApiKey;
}

async function startListening() {
  stopSpeaking();
  showNotice('');
  state.cancelRequested = false;
  state.transcriptFinal = '';
  state.transcriptInterim = '';
  state.audioChunks = [];
  state.micHeardSound = false;

  if (!window.isSecureContext && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') {
    showNotice('Voice needs HTTPS on phones. Tap Type below for now.', false);
    el.typeForm.classList.remove('hidden');
    el.clueInput.focus();
    return;
  }

  let startedAny = false;
  let micError = '';

  if (canUseServerWhisper() && navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined') {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      state.mediaStream = stream;
      const preferredTypes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
      const mimeType = preferredTypes.find((t) => MediaRecorder.isTypeSupported(t)) || '';
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) state.audioChunks.push(e.data);
      };
      recorder.start(250);
      state.mediaRecorder = recorder;
      startedAny = true;
      state.isListening = true;
      startVoiceMeter(stream);
    } catch (err) {
      micError = err?.name === 'NotAllowedError'
        ? 'Microphone permission was blocked in this browser.'
        : (err?.message || 'Could not access the microphone.');
    }
  }

  if (!startedAny && SpeechRecognitionCtor) {
    try {
      const rec = new SpeechRecognitionCtor();
      rec.lang = 'en-US';
      rec.continuous = true;
      rec.interimResults = true;
      rec.onresult = (event) => {
        let finalChunk = '';
        let interimChunk = '';
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const res = event.results[i];
          if (res.isFinal) finalChunk += res[0].transcript + ' ';
          else interimChunk += res[0].transcript;
        }
        if (finalChunk) state.transcriptFinal = `${state.transcriptFinal} ${finalChunk}`.trim();
        state.transcriptInterim = interimChunk.trim();
      };
      rec.onerror = (event) => {
        if (event.error === 'no-speech' || event.error === 'aborted') return;
        state.isListening = false;
        stopVoiceMeter();
        setListeningUI(false);
        showNotice(`Voice error (${event.error}). Try Type below.`, true);
        el.typeForm.classList.remove('hidden');
      };
      rec.onend = () => {
        if (state.isListening && !state.cancelRequested) {
          try { rec.start(); } catch { /* ignore */ }
        }
      };
      rec.start();
      state.recognition = rec;
      startedAny = true;
      state.isListening = true;
    } catch (err) {
      micError = micError || err?.message || 'Voice unavailable.';
    }
  }

  if (!startedAny) {
    showNotice(micError || 'Mic unavailable in this browser. Tap Type below.', true);
    el.typeForm.classList.remove('hidden');
    el.clueInput.focus();
    return;
  }

  setListeningUI(true);
}

async function stopListening(shouldSubmit = true) {
  state.isListening = false;
  state.cancelRequested = !shouldSubmit;
  stopVoiceMeter();
  setListeningUI(false);

  if (state.recognition) {
    try {
      state.recognition.onend = null;
      state.recognition.stop();
    } catch { /* ignore */ }
    state.recognition = null;
  }

  const liveText = `${state.transcriptFinal} ${state.transcriptInterim}`.trim();

  let audioBlob = null;
  const usedRecorder = Boolean(state.mediaRecorder);
  if (state.mediaRecorder) {
    const recorder = state.mediaRecorder;
    state.mediaRecorder = null;
    audioBlob = await new Promise((resolve) => {
      recorder.onstop = () => {
        const type = recorder.mimeType || 'audio/webm';
        resolve(state.audioChunks.length ? new Blob(state.audioChunks, { type }) : null);
      };
      try {
        if (recorder.state === 'recording') {
          if (typeof recorder.requestData === 'function') {
            try { recorder.requestData(); } catch { /* ignore */ }
          }
          recorder.stop();
        } else {
          resolve(state.audioChunks.length ? new Blob(state.audioChunks, { type: recorder.mimeType || 'audio/webm' }) : null);
        }
      } catch {
        resolve(null);
      }
    });
  }

  if (state.mediaStream) {
    state.mediaStream.getTracks().forEach((t) => t.stop());
    state.mediaStream = null;
  }

  if (!shouldSubmit) return;

  let finalClue = liveText;
  let transcribeError = '';

  if (usedRecorder) {
    if (!audioBlob || audioBlob.size < 100) {
      showStage('talk');
      showNotice('Microphone did not capture any audio. Check mic permission or open in Chrome.', true);
      return;
    }
    showStage('loading');
    try {
      const namesHint = state.personalItems.map((p) => p.name).join(', ');
      const res = await fetch('/api/transcribe', {
        method: 'POST',
        headers: {
          'Content-Type': audioBlob.type || 'audio/webm',
          'X-Personal-Names': encodeURIComponent(namesHint),
        },
        body: audioBlob,
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        if (data.text) finalClue = data.text.trim();
      } else {
        transcribeError = data.error || `Voice error (${res.status})`;
      }
    } catch (err) {
      transcribeError = err?.message || 'Could not reach local transcription service.';
    }
  }

  if (transcribeError) {
    showStage('talk');
    showNotice(transcribeError, true);
    return;
  }

  if (!finalClue) {
    showStage('talk');
    const hint = usedRecorder && !state.micHeardSound
      ? 'No sound reached the microphone — check mic access or try Chrome.'
      : "Didn't catch any words — try again or tap Type.";
    showNotice(hint, false);
    return;
  }

  await submitClue(finalClue);
}

// ---------- Word Retrieval (Conversational + 1-Tap Close) ----------
async function submitClue(clueText) {
  const cleaned = String(clueText || '').trim();
  if (!cleaned) return;

  showNotice('');
  state.turns.push({ role: 'user', text: cleaned });
  showStage('loading');

  try {
    const res = await fetch('/api/find-word', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        turns: state.turns,
        rejectedWords: state.rejectedWords,
        closeWords: state.closeWords,
        personalItems: state.personalItems,
      }),
    });

    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not reach AI.');

    const candidates = Array.isArray(data.candidates) ? data.candidates : [];
    if (candidates.length === 0) {
      state.turns.pop();
      showStage('talk');
      updateTalkStageUI();
      showNotice("Couldn't find a match yet — try adding a clue.", false);
      return;
    }

    state.lastResult = data;
    state.turns.push({ role: 'assistant', words: candidates.map((c) => c.word) });

    renderResultsStage();
    showStage('results');
  } catch (err) {
    // Undo failed turn so retry stays clean
    state.turns.pop();
    showStage('talk');
    updateTalkStageUI();
    showNotice(err.message || 'Something went wrong.', true);
  }
}

function formatSpokenCandidates(candidates) {
  if (!candidates.length) return '';
  if (candidates.length === 1) return `${candidates[0].word}?`;
  if (candidates.length === 2) return `${candidates[0].word}, or ${candidates[1].word}?`;
  return `${candidates[0].word}, ${candidates[1].word}, or ${candidates[2].word}?`;
}

function renderResultsStage() {
  const candidates = state.lastResult?.candidates || [];
  el.wordCardsContainer.innerHTML = '';

  candidates.forEach((cand) => {
    const card = document.createElement('div');
    card.className = 'word-card';

    const topRow = document.createElement('div');
    topRow.className = 'word-card-top';
    topRow.setAttribute('role', 'button');
    topRow.setAttribute('tabindex', '0');
    topRow.setAttribute('aria-label', `Hear ${cand.word}`);

    const emojiBox = document.createElement('div');
    emojiBox.className = 'word-emoji';
    emojiBox.textContent = cand.emoji || '💬';

    const info = document.createElement('div');
    info.className = 'word-info';

    const title = document.createElement('div');
    title.className = 'word-title';
    title.textContent = cand.word;
    info.appendChild(title);

    if (cand.shortMeaning) {
      const meaning = document.createElement('div');
      meaning.className = 'word-meaning';
      meaning.textContent = cand.shortMeaning;
      info.appendChild(meaning);
    }

    const speakerChip = document.createElement('span');
    speakerChip.className = 'word-hear-chip';
    speakerChip.setAttribute('aria-hidden', 'true');
    speakerChip.textContent = '🔊';

    topRow.appendChild(emojiBox);
    topRow.appendChild(info);
    topRow.appendChild(speakerChip);

    const speakThisCard = () => {
      document.querySelectorAll('.word-card.speaking').forEach((c) => c.classList.remove('speaking'));
      card.classList.add('speaking');
      speakText(cand.word, true);
      setTimeout(() => card.classList.remove('speaking'), 1500);
    };

    topRow.addEventListener('click', speakThisCard);

    const actions = document.createElement('div');
    actions.className = 'word-card-actions';

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'card-close-btn';
    closeBtn.textContent = 'Close';
    closeBtn.addEventListener('click', () => markWordClose(cand.word));

    const selectBtn = document.createElement('button');
    selectBtn.type = 'button';
    selectBtn.className = 'card-select-btn';
    selectBtn.textContent = "✓ That's it";
    selectBtn.addEventListener('click', () => selectFoundWord(cand));

    actions.appendChild(closeBtn);
    actions.appendChild(selectBtn);

    card.appendChild(topRow);
    card.appendChild(actions);
    el.wordCardsContainer.appendChild(card);
  });

  // Crisp, natural readout — just the words, no weird extra questions
  const spoken = formatSpokenCandidates(candidates);
  if (spoken) speakText(spoken);
}

function recordShownWordsAsRejected() {
  if (state.lastResult?.candidates?.length) {
    for (const c of state.lastResult.candidates) {
      if (c.word && !state.rejectedWords.includes(c.word)) {
        state.rejectedWords.push(c.word);
      }
    }
  }
}

function markWordClose(word) {
  stopSpeaking();
  recordShownWordsAsRejected();
  if (!state.closeWords.includes(word)) {
    state.closeWords.push(word);
  }
  // Immediately fetch 3 closer words in one tap — zero extra screens!
  submitClue(`"${word}" is very close. Give me 3 closely related everyday words.`);
}

function goAddAnotherClue() {
  stopSpeaking();
  recordShownWordsAsRejected();
  el.clueInput.value = '';
  updateTalkStageUI();
  showStage('talk');
}

function selectFoundWord(candidate) {
  state.selectedCandidate = candidate;
  el.foundEmoji.textContent = candidate.emoji || '✨';
  el.foundWord.textContent = candidate.word;
  showStage('found');

  state.history.unshift({
    word: candidate.word,
    emoji: candidate.emoji || '💬',
    at: new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
  });
  saveHistory();
  renderHistoryList();
  speakText(candidate.word);
}

function resetSession() {
  stopSpeaking();
  showNotice('');
  state.turns = [];
  state.rejectedWords = [];
  state.closeWords = [];
  state.lastResult = null;
  state.selectedCandidate = null;
  el.clueInput.value = '';
  el.typeForm.classList.add('hidden');
  updateTalkStageUI();
  showStage('talk');
}

// ---------- Settings Sheet ----------
function switchSettingsTab(tabName) {
  el.sheetTabs.forEach((btn) => {
    const active = btn.dataset.tab === tabName;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  el.tabVoice.classList.toggle('hidden', tabName !== 'voice');
  el.tabPeople.classList.toggle('hidden', tabName !== 'people');
  el.tabAi.classList.toggle('hidden', tabName !== 'ai');
}

function syncSpeedPills() {
  const current = Number(state.prefs.speechSpeed) || 0.93;
  el.speedPills.forEach((btn) => {
    btn.classList.toggle('active', Math.abs(Number(btn.dataset.speed) - current) < 0.05);
  });
}

async function refreshServerStatus() {
  try {
    const res = await fetch('/api/status');
    const data = await res.json();
    state.serverStatus = data;
    if (el.cornerVersion && data.appVersion) {
      el.cornerVersion.textContent = `v${data.appVersion}`;
    }

    const useLocal = data.provider === 'local' || !data.hasApiKey;

    el.localVoiceBlock.classList.toggle('hidden', !(useLocal && data.localKokoroReady));
    el.openaiVoiceBlock.classList.toggle('hidden', !(!useLocal && data.hasApiKey));
    el.deviceVoiceBlock.classList.toggle('hidden', (useLocal && data.localKokoroReady) || (!useLocal && data.hasApiKey));

    el.localVoiceSelect.value = data.localVoice || 'af_heart';
    el.apiVoiceSelect.value = data.ttsVoice || 'coral';
    el.apiModelSelect.value = data.model || 'gpt-4o-mini';

    if (Array.isArray(data.ollamaModels) && data.ollamaModels.length) {
      el.ollamaModelGroup.classList.remove('hidden');
      el.ollamaModelSelect.innerHTML = '';
      data.ollamaModels.forEach((m) => {
        const opt = document.createElement('option');
        opt.value = m;
        opt.textContent = m;
        if (m === data.ollamaModel) opt.selected = true;
        el.ollamaModelSelect.appendChild(opt);
      });
    } else {
      el.ollamaModelGroup.classList.add('hidden');
    }

    if (useLocal && data.ollamaReady) {
      el.apiStatusPill.textContent = '● Local AI Ready (Free & Private)';
      el.apiStatusPill.classList.add('live');
      el.demoConnectBtn.classList.add('hidden');
      el.localStackSummary.textContent = `Brain: ${data.ollamaModel} • Ears: ${data.localWhisperReady ? 'Local Whisper' : 'Browser'} • Voice: ${data.localKokoroReady ? 'Kokoro Human' : 'Device'}`;
    } else if (!useLocal && data.hasApiKey) {
      el.apiStatusPill.textContent = `● OpenAI Cloud (${data.keyPreview})`;
      el.apiStatusPill.classList.add('live');
      el.demoConnectBtn.classList.add('hidden');
      el.localStackSummary.textContent = `Using cloud model ${data.model}.`;
    } else {
      el.apiStatusPill.textContent = '○ Local AI starting up...';
      el.apiStatusPill.classList.remove('live');
      el.demoConnectBtn.classList.remove('hidden');
      el.localStackSummary.textContent = 'Waiting for Ollama to finish starting.';
    }
  } catch {
    // ignore
  }
}

function renderPersonalList() {
  el.personalList.innerHTML = '';
  state.personalItems.forEach((item) => {
    const li = document.createElement('li');
    li.className = 'personal-item';

    const left = document.createElement('div');
    left.innerHTML = `
      <div class="personal-item-name">${escapeHtml(item.name)}</div>
      <div class="personal-item-clues">${escapeHtml(item.clues || '')}</div>
    `;

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'delete-btn';
    del.textContent = 'Remove';
    del.addEventListener('click', () => {
      state.personalItems = state.personalItems.filter((p) => p.id !== item.id);
      savePersonalItems();
      renderPersonalList();
    });

    li.appendChild(left);
    li.appendChild(del);
    el.personalList.appendChild(li);
  });
}

function renderHistoryList() {
  el.historyBlock.classList.toggle('hidden', state.history.length === 0);
  el.historyList.innerHTML = '';
  state.history.slice(0, 10).forEach((entry) => {
    const li = document.createElement('li');
    li.className = 'history-item';
    li.innerHTML = `
      <div class="personal-item-name">${escapeHtml(entry.emoji || '💬')} ${escapeHtml(entry.word)}</div>
      <div class="personal-item-clues">${escapeHtml(entry.at)}</div>
    `;
    el.historyList.appendChild(li);
  });
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ---------- Event Listeners ----------
const toggleTalk = () => {
  if (state.isListening) stopListening(true);
  else startListening();
};
el.talkBtn.addEventListener('click', toggleTalk);
el.voiceOrb.addEventListener('click', toggleTalk);

el.cancelTalkBtn.addEventListener('click', () => stopListening(false));

el.toggleTypeBtn.addEventListener('click', () => {
  el.typeForm.classList.toggle('hidden');
  if (!el.typeForm.classList.contains('hidden')) el.clueInput.focus();
});

el.typeForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = el.clueInput.value.trim();
  if (!text) return;
  el.clueInput.value = '';
  submitClue(text);
});

el.startFreshFromTalkBtn.addEventListener('click', resetSession);
el.startFreshBtn.addEventListener('click', resetSession);
el.findAnotherBtn.addEventListener('click', resetSession);
el.addMoreClueBtn.addEventListener('click', goAddAnotherClue);

el.replayReplyBtn.addEventListener('click', () => {
  const candidates = state.lastResult?.candidates || [];
  const spoken = formatSpokenCandidates(candidates);
  if (spoken) speakText(spoken, true);
});

el.foundSpeakBtn.addEventListener('click', () => {
  if (state.selectedCandidate?.word) speakText(state.selectedCandidate.word, true);
});

async function loadDiagnosticsLogs() {
  try {
    const res = await fetch('/api/logs');
    const data = await res.json();
    const header = [
      `Version: v${data.appVersion || '?'} (${data.platform}/${data.arch})`,
      `Python: ${data.audio?.pythonExecutable || '(none)'} (${data.audio?.pythonVersion || '?'})`,
      `Whisper: ${data.audio?.whisperAvailable ? 'OK' : 'NOT READY'} ${data.audio?.whisperError || ''}`.trim(),
      `Kokoro: ${data.audio?.kokoroAvailable ? 'OK' : 'NOT READY'} ${data.audio?.kokoroError || ''}`.trim(),
      `Ollama: ${data.ollama?.ready ? data.ollama.activeModel : 'NOT READY'}`,
      `Log file: ${data.logFile || ''}`,
      '----------------------------------------',
      data.logs || '(No logs)',
    ].join('\n');
    el.appVersionLabel.textContent = `Diagnostics & Logs (v${data.appVersion || '?'})`;
    el.logsViewer.textContent = header;
    el.logsViewer.scrollTop = el.logsViewer.scrollHeight;
    if (window.ftwSetup?.openLogsFolder) {
      el.openLogsFolderBtn.classList.remove('hidden');
    }
    return header;
  } catch (err) {
    const fallback = `Could not fetch logs: ${err.message}`;
    el.logsViewer.textContent = fallback;
    return fallback;
  }
}

async function copyDiagnosticsToClipboard(btn) {
  const text = await loadDiagnosticsLogs();
  try {
    if (window.ftwSetup?.copyLogs) {
      await window.ftwSetup.copyLogs();
    } else if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    }
    const prev = btn.textContent;
    btn.textContent = 'Copied!';
    setTimeout(() => { btn.textContent = prev; }, 2000);
  } catch {
    btn.textContent = 'Open Settings → AI';
  }
}

function openSettings(defaultTab = 'voice') {
  loadDeviceVoices();
  el.prefAutoSpeak.checked = state.prefs.autoSpeak;
  syncSpeedPills();
  el.apiSaveMsg.textContent = '';
  el.insecureContextNote.classList.toggle(
    'hidden',
    window.isSecureContext || location.hostname === 'localhost' || location.hostname === '127.0.0.1'
  );
  renderPersonalList();
  renderHistoryList();
  refreshServerStatus();
  loadDiagnosticsLogs();
  switchSettingsTab(defaultTab);
  el.setupModal.classList.remove('hidden');
}

el.openSetupBtn.addEventListener('click', () => openSettings('voice'));
el.demoConnectBtn.addEventListener('click', () => openSettings('ai'));

el.closeSetupBtn.addEventListener('click', () => {
  stopSpeaking();
  el.setupModal.classList.add('hidden');
});

el.setupModal.addEventListener('click', (e) => {
  if (e.target === el.setupModal) {
    stopSpeaking();
    el.setupModal.classList.add('hidden');
  }
});

el.sheetTabs.forEach((btn) => {
  btn.addEventListener('click', () => switchSettingsTab(btn.dataset.tab));
});

el.localVoiceSelect.addEventListener('change', async () => {
  const voice = el.localVoiceSelect.value;
  state.serverStatus.localVoice = voice;
  state.ttsCache.clear();
  await fetch('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ localVoice: voice }),
  }).catch(() => {});
  speakText('Globe, Spoon, or Ladle?', true, voice);
});

el.testLocalVoiceBtn.addEventListener('click', () => {
  speakText('Globe, Spoon, or Ladle?', true, el.localVoiceSelect.value);
});

el.deviceVoiceSelect.addEventListener('change', () => {
  state.prefs.deviceVoiceURI = el.deviceVoiceSelect.value;
  savePrefs();
  speakText('Globe, Spoon, or Ladle?', true);
});

el.testDeviceVoiceBtn.addEventListener('click', () => {
  speakText('Globe, Spoon, or Ladle?', true);
});

el.apiVoiceSelect.addEventListener('change', async () => {
  const voice = el.apiVoiceSelect.value;
  state.serverStatus.ttsVoice = voice;
  state.ttsCache.clear();
  await fetch('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ttsVoice: voice }),
  }).catch(() => {});
  speakText('Globe, Spoon, or Ladle?', true, voice);
});

el.testOpenAIVoiceBtn.addEventListener('click', () => {
  speakText('Globe, Spoon, or Ladle?', true, el.apiVoiceSelect.value);
});

el.speedPills.forEach((btn) => {
  btn.addEventListener('click', () => {
    state.prefs.speechSpeed = Number(btn.dataset.speed) || 0.93;
    state.ttsCache.clear();
    savePrefs();
    syncSpeedPills();
    speakText('Globe, Spoon, or Ladle?', true);
  });
});

el.prefAutoSpeak.addEventListener('change', () => {
  state.prefs.autoSpeak = el.prefAutoSpeak.checked;
  savePrefs();
});

el.ollamaModelSelect.addEventListener('change', async () => {
  await fetch('/api/config', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ provider: 'local', ollamaModel: el.ollamaModelSelect.value }),
  }).catch(() => {});
  refreshServerStatus();
});

el.personalForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const name = el.personalName.value.trim();
  const clues = el.personalClues.value.trim();
  if (!name || !clues) return;

  state.personalItems.unshift({
    id: `p-${Date.now()}`,
    name,
    category: 'Personal',
    clues,
    emoji: '💛',
  });
  savePersonalItems();
  renderPersonalList();
  el.personalName.value = '';
  el.personalClues.value = '';
});

el.apiConfigForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  el.apiSaveMsg.textContent = 'Saving...';
  const payload = {
    provider: 'openai',
    model: el.apiModelSelect.value,
    ttsVoice: el.apiVoiceSelect.value,
  };
  const enteredKey = el.apiKeyInput.value.trim();
  if (enteredKey) payload.apiKey = enteredKey;

  try {
    const res = await fetch('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Could not save');
    el.apiKeyInput.value = '';
    state.ttsCache.clear();
    await refreshServerStatus();
    el.apiSaveMsg.textContent = 'Switched to OpenAI cloud.';
  } catch (err) {
    el.apiSaveMsg.textContent = err.message;
  }
});

el.useLocalBtn.addEventListener('click', async () => {
  try {
    await fetch('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: 'local' }),
    });
    state.ttsCache.clear();
    await refreshServerStatus();
    el.apiSaveMsg.textContent = 'Switched to 100% Free Local AI.';
  } catch {
    el.apiSaveMsg.textContent = 'Could not switch.';
  }
});

el.clearHistoryBtn.addEventListener('click', () => {
  state.history = [];
  saveHistory();
  renderHistoryList();
});

async function openSanitizedBugReport() {
  const fullText = await loadDiagnosticsLogs();
  const repo = state.serverStatus.githubRepo || 'jonahpc/find-that-word';
  const ver = state.serverStatus.appVersion || '1.0.7';
  const lastErr = el.noticeText.textContent || 'Error report';
  // Keep URL length safe and strip any home directory username for privacy
  const sanitized = fullText.replace(/\/Users\/[^/\s]+/g, '/Users/<user>').slice(-2600);
  const title = encodeURIComponent(`[v${ver}] ${lastErr.slice(0, 80)}`);
  const body = encodeURIComponent(
    `### What happened\n(Add a quick note if helpful)\n\n### Automatic Diagnostics\n\`\`\`\n${sanitized}\n\`\`\`\n`
  );
  const issueUrl = `https://github.com/${repo}/issues/new?title=${title}&body=${body}`;
  if (window.ftwSetup?.openExternal) {
    window.ftwSetup.openExternal(issueUrl);
  } else {
    window.open(issueUrl, '_blank', 'noopener');
  }
}

el.refreshLogsBtn.addEventListener('click', loadDiagnosticsLogs);
el.copyLogsUiBtn.addEventListener('click', () => copyDiagnosticsToClipboard(el.copyLogsUiBtn));
el.noticeCopyLogBtn.addEventListener('click', () => copyDiagnosticsToClipboard(el.noticeCopyLogBtn));
el.reportBugUiBtn.addEventListener('click', openSanitizedBugReport);
el.noticeReportBugBtn.addEventListener('click', openSanitizedBugReport);
el.openLogsFolderBtn.addEventListener('click', () => window.ftwSetup?.openLogsFolder?.());

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}

// ---------- Boot ----------
updateTalkStageUI();
showStage('talk');
refreshServerStatus();
