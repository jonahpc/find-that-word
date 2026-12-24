import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = process.env.APP_DATA_DIR ? path.resolve(process.env.APP_DATA_DIR) : __dirname;
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
const ENV_PATH = path.join(DATA_DIR, '.env');
const LOG_FILE = process.env.APP_LOG_FILE || path.join(DATA_DIR, 'logs', 'app.log');
fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });

const APP_VERSION = process.env.APP_VERSION || '1.0.10';
const GITHUB_REPO = process.env.GITHUB_REPO || 'jonahpc/find-that-word';
const logBuffer = [];

function writeLog(level, msg) {
  const line = `[${new Date().toISOString()}] [server:${level}] ${msg}`;
  logBuffer.push(line);
  if (logBuffer.length > 400) logBuffer.shift();
  try {
    fs.appendFileSync(LOG_FILE, `${line}\n`, 'utf8');
  } catch {
    // ignore file write errors
  }
  if (level === 'error') console.error(line);
  else console.log(line);
}

function loadEnvFile() {
  if (!fs.existsSync(ENV_PATH)) return;
  const lines = fs.readFileSync(ENV_PATH, 'utf8').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIndex = line.indexOf('=');
    if (eqIndex === -1) continue;
    const key = line.slice(0, eqIndex).trim();
    let val = line.slice(eqIndex + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (key && !(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadEnvFile();

const runtimeConfig = {
  provider: (process.env.AI_PROVIDER || 'local').trim(), // 'local' | 'openai'
  ollamaUrl: (process.env.OLLAMA_URL || 'http://127.0.0.1:11434').trim(),
  ollamaModel: (process.env.OLLAMA_MODEL || 'gemma3:4b').trim(),
  audioUrl: (process.env.AUDIO_URL || 'http://127.0.0.1:3001').trim(),
  localVoice: (process.env.LOCAL_VOICE || 'af_heart').trim(),
  apiKey: (process.env.OPENAI_API_KEY || '').trim(),
  model: (process.env.OPENAI_MODEL || 'gpt-4o-mini').trim(),
  ttsVoice: (process.env.OPENAI_TTS_VOICE || 'coral').trim(),
  port: Number(process.env.PORT) || 3000,
};

function saveEnvConfig() {
  const lines = [
    '# Saved by Find That Word',
    `AI_PROVIDER=${runtimeConfig.provider}`,
    `OLLAMA_URL=${runtimeConfig.ollamaUrl}`,
    `OLLAMA_MODEL=${runtimeConfig.ollamaModel}`,
    `LOCAL_VOICE=${runtimeConfig.localVoice}`,
    `OPENAI_API_KEY=${runtimeConfig.apiKey}`,
    `OPENAI_MODEL=${runtimeConfig.model}`,
    `OPENAI_TTS_VOICE=${runtimeConfig.ttsVoice}`,
    `PORT=${runtimeConfig.port}`,
    '',
  ];
  fs.writeFileSync(ENV_PATH, lines.join('\n'), { encoding: 'utf8', mode: 0o600 });
}

// ---------- Auto-spawn Local Python Audio Worker (Whisper + Kokoro) ----------
let audioWorkerProc = null;

async function isAudioWorkerAlive() {
  try {
    const res = await fetch(`${runtimeConfig.audioUrl}/health`, { signal: AbortSignal.timeout(800) });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function ensureAudioWorker() {
  const existing = await isAudioWorkerAlive();
  if (existing && existing.whisperAvailable) return existing;

  const scriptPath = path.join(__dirname, 'local_audio.py');
  if (!fs.existsSync(scriptPath)) {
    return null;
  }

  // 1. Prefer exact verified Python handed down from desktop/main.js
  const bundledRoot = path.join(__dirname, 'bundled-python');
  const bundledPython = process.platform === 'win32'
    ? path.join(bundledRoot, 'python', 'python.exe')
    : path.join(bundledRoot, 'python', 'bin', 'python3');
  const bundledSitePackages = path.join(bundledRoot, 'site-packages');

  let pythonBin = null;
  const extraEnv = {};

  if (process.env.VERIFIED_PYTHON_BIN && fs.existsSync(process.env.VERIFIED_PYTHON_BIN)) {
    pythonBin = process.env.VERIFIED_PYTHON_BIN;
    if (process.env.VERIFIED_PYTHON_HOME) extraEnv.PYTHONHOME = process.env.VERIFIED_PYTHON_HOME;
    if (process.env.VERIFIED_PYTHON_PATH) {
      extraEnv.PYTHONPATH = process.env.VERIFIED_PYTHON_PATH;
      extraEnv.PYTHONNOUSERSITE = '1';
      extraEnv.PYTHONDONTWRITEBYTECODE = '1';
    }
    writeLog('info', `Using verified Python from launcher: ${pythonBin}`);
  } else if (fs.existsSync(bundledPython) && fs.existsSync(bundledSitePackages)) {
    pythonBin = bundledPython;
    extraEnv.PYTHONHOME = path.join(bundledRoot, 'python');
    extraEnv.PYTHONPATH = bundledSitePackages;
    extraEnv.PYTHONNOUSERSITE = '1';
    extraEnv.PYTHONDONTWRITEBYTECODE = '1';
    writeLog('info', `Using bundled Python: ${pythonBin}`);
  } else {
    // 2. Fallback to DATA_DIR/.venv or dev .venv
    const venvCandidates = process.platform === 'win32'
      ? [
          path.join(DATA_DIR, '.venv', 'Scripts', 'python.exe'),
          path.join(__dirname, '.venv', 'Scripts', 'python.exe'),
        ]
      : [
          path.join(DATA_DIR, '.venv', 'bin', 'python'),
          path.join(__dirname, '.venv', 'bin', 'python'),
        ];
    pythonBin = venvCandidates.find((p) => fs.existsSync(p)) || null;
    writeLog('info', `Using venv Python: ${pythonBin || '(none found)'}`);
  }

  if (!pythonBin) {
    writeLog('error', 'No Python binary found for local audio worker.');
    return null;
  }

  const modelsDir = fs.existsSync(path.join(DATA_DIR, 'models'))
    ? path.join(DATA_DIR, 'models')
    : path.join(__dirname, 'models');

  audioWorkerProc = spawn(pythonBin, [scriptPath], {
    cwd: __dirname,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      ...extraEnv,
      AUDIO_PORT: String(new URL(runtimeConfig.audioUrl).port || 3001),
      MODELS_DIR: modelsDir,
    },
  });

  audioWorkerProc.stdout?.on('data', (d) => {
    for (const ln of d.toString().split(/\r?\n/).filter(Boolean)) writeLog('audio', ln);
  });
  audioWorkerProc.stderr?.on('data', (d) => {
    for (const ln of d.toString().split(/\r?\n/).filter(Boolean)) writeLog('error', `[audio] ${ln}`);
  });
  audioWorkerProc.on('exit', (code, sig) => {
    writeLog('info', `local_audio.py exited (code=${code}, sig=${sig})`);
    audioWorkerProc = null;
  });

  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    const health = await isAudioWorkerAlive();
    if (health) {
      writeLog('info', `Audio worker healthy: whisper=${health.whisperAvailable} kokoro=${health.kokoroAvailable} py=${health.pythonExecutable}`);
      if (health.whisperError) writeLog('error', `Whisper import error: ${health.whisperError}`);
      if (health.kokoroError) writeLog('error', `Kokoro import error: ${health.kokoroError}`);
      return health;
    }
  }
  writeLog('error', 'Timed out waiting for local_audio.py to respond on /health.');
  return null;
}

function cleanupChildren() {
  if (audioWorkerProc && !audioWorkerProc.killed) {
    audioWorkerProc.kill('SIGTERM');
  }
}
process.on('SIGINT', () => { cleanupChildren(); process.exit(0); });
process.on('SIGTERM', () => { cleanupChildren(); process.exit(0); });
process.on('exit', cleanupChildren);

// ---------- Ollama Detection ----------
async function getOllamaStatus() {
  try {
    const res = await fetch(`${runtimeConfig.ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(1200) });
    if (!res.ok) return { ready: false, models: [], activeModel: runtimeConfig.ollamaModel };
    const data = await res.json();
    const models = (data.models || []).map((m) => m.name).filter(Boolean);
    let activeModel = runtimeConfig.ollamaModel;
    if (models.length && !models.includes(activeModel)) {
      const match = models.find((m) => m.startsWith(activeModel.split(':')[0]));
      activeModel = match || models[0];
    }
    return { ready: models.length > 0, running: true, models, activeModel };
  } catch {
    return { ready: false, running: false, models: [], activeModel: runtimeConfig.ollamaModel };
  }
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readBodyBuffer(req, maxBytes = 30 * 1024 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) throw new Error('Request too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req) {
  const buf = await readBodyBuffer(req, 1024 * 1024);
  if (!buf.length) return {};
  return JSON.parse(buf.toString('utf8'));
}

// ---------- Structured Output Schema & Prompts ----------
const WORD_FINDER_SCHEMA = {
  name: 'word_finder_response',
  strict: true,
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      candidates: {
        type: 'array',
        description: '1 to 3 best word guesses ordered from most likely to least likely.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            word: { type: 'string', description: 'Just the clean target word or name (no emojis or parentheses).' },
            emoji: { type: 'string', description: 'One clear emoji representing this word.' },
            shortMeaning: { type: 'string', description: '3 to 6 plain everyday words explaining what it is.' },
            isPersonal: { type: 'boolean', description: 'True only if matched from the personal names list.' },
          },
          required: ['word', 'emoji', 'shortMeaning', 'isPersonal'],
        },
      },
    },
    required: ['candidates'],
  },
};

function buildWordFinderMessages({ turns = [], clues = [], rejectedWords = [], closeWords = [], personalItems = [] }) {
  const personalContext =
    personalItems.length > 0
      ? personalItems.map((p) => `- ${p.name}: ${p.clues || 'Personal name'}`).join('\n')
      : '(None)';

  const systemPrompt = `You are a sharp, warm word-finding assistant helping someone retrieve a common everyday word or personal name on the tip of their tongue.
The speaker often pauses, repeats themselves, restarts sentences, and uses filler words like "um", "uh", "hmm", "well", "you know", or "the thing". Ignore all filler words, hesitations, and false starts — focus purely on the meaning and clues they are describing.

RULES:
1. ONLY suggest real, common, everyday English words (or names from the Personal Names list). NEVER invent words or suggest obscure/archaic words.
2. Return 3 distinct best guesses ordered from MOST likely to least likely.
3. Put ONLY the clean capitalized word or name in "word" (no emojis, brackets, or extra text).
4. Use the full conversation history! If the user says "getting closer", "warmer", "the first one was close", or marked a word as CLOSE, stay tightly in that neighborhood and suggest closely related everyday words.
5. NEVER repeat any word listed under "Already shown & NOT the exact word".
6. Check the Personal Names list FIRST if the clue describes a person, doctor, pet, or familiar place.

EXAMPLES:
- Clue: "um... uh... like a map, you know, but... uh... spherical" -> Globe (🌍), Atlas (🗺️), World (🌎)
- Clue: "well... the thing in the... um... kitchen for soup" -> Bowl (🥣), Spoon (🥄), Ladle (🍲)

PERSONAL NAMES LIST:
${personalContext}`;

  const messages = [{ role: 'system', content: systemPrompt }];

  // Replay full turn-by-turn history so conversational feedback ("that's closer!", "bigger than the first one") works naturally
  if (Array.isArray(turns) && turns.length > 0) {
    for (const turn of turns) {
      if (turn.role === 'user' && turn.text) {
        messages.push({ role: 'user', content: turn.text });
      } else if (turn.role === 'assistant' && Array.isArray(turn.words) && turn.words.length > 0) {
        messages.push({
          role: 'assistant',
          content: `Previous guesses shown: ${turn.words.map((w, i) => `${i + 1}. ${w}`).join(', ')}`,
        });
      }
    }
  } else if (clues.length > 0) {
    messages.push({
      role: 'user',
      content: clues.map((c, i) => `${i + 1}. "${c}"`).join('\n'),
    });
  }

  // Append structured guidance about close words & ruled-out words to the latest user turn
  const extraGuidance = [];
  if (closeWords.length > 0) {
    extraGuidance.push(`VERY CLOSE / GETTING WARMER (stay close to these concepts, suggest closely related words): ${closeWords.join(', ')}`);
  }
  if (rejectedWords.length > 0) {
    extraGuidance.push(`Already shown & NOT the exact word (DO NOT repeat these): ${rejectedWords.join(', ')}`);
  }

  if (extraGuidance.length > 0) {
    const last = messages[messages.length - 1];
    if (last && last.role === 'user') {
      last.content = `${last.content}\n\n${extraGuidance.join('\n')}`;
    } else {
      messages.push({ role: 'user', content: extraGuidance.join('\n') });
    }
  }

  return messages;
}

function normalizeWordFinderResult(raw, source) {
  const parsed = typeof raw === 'string'
    ? JSON.parse(raw.replace(/^```json\s*/i, '').replace(/```$/i, '').trim())
    : raw;

  const candidates = (Array.isArray(parsed.candidates) ? parsed.candidates : [])
    .filter((c) => c && typeof c.word === 'string' && c.word.trim())
    .slice(0, 3)
    .map((c) => {
      const cleanWord = c.word.replace(/\{[^}]*\}/g, '').replace(/\([^)]*\)/g, '').trim() || c.word.trim();
      const word = cleanWord.charAt(0).toUpperCase() + cleanWord.slice(1);
      return {
        word,
        emoji: (c.emoji || '💬').trim(),
        shortMeaning: (c.shortMeaning || '').replace(/\{[^}]*\}/g, '').trim(),
        isPersonal: Boolean(c.isPersonal),
      };
    });

  return {
    source,
    candidates,
  };
}

// ---------- Local Ollama Word Finder ----------
const OLLAMA_WORD_FINDER_SCHEMA = {
  ...WORD_FINDER_SCHEMA.schema,
  properties: {
    candidates: {
      ...WORD_FINDER_SCHEMA.schema.properties.candidates,
      minItems: 1,
      maxItems: 3,
    },
  },
};

async function callOllamaOnce(messages, activeModel, temperature = 0.15) {
  const response = await fetch(`${runtimeConfig.ollamaUrl}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: activeModel,
      messages,
      stream: false,
      format: OLLAMA_WORD_FINDER_SCHEMA,
      options: {
        temperature,
        num_predict: 360,
      },
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`Ollama error (${response.status}): ${errText.slice(0, 180)}`);
  }

  const data = await response.json();
  const content = data?.message?.content;
  if (!content) throw new Error('Empty response from local Ollama model.');
  return { content, parsed: normalizeWordFinderResult(content, 'local') };
}

async function runOllamaWordFinder(params, activeModel) {
  const messages = buildWordFinderMessages(params);
  let { content, parsed } = await callOllamaOnce(messages, activeModel, 0.15);

  // Safety retry if the model ever returns an empty candidates array
  if (!parsed.candidates.length) {
    writeLog('info', `Ollama returned 0 candidates (raw=${content.slice(0, 180)}). Retrying with stronger prompt...`);
    const retryMessages = [
      ...messages,
      {
        role: 'user',
        content: 'You returned an empty list. Even if the clue is vague, you MUST give 3 best everyday English word guesses.',
      },
    ];
    ({ content, parsed } = await callOllamaOnce(retryMessages, activeModel, 0.35));
  }

  writeLog('info', `Word finder (${activeModel}) -> [${parsed.candidates.map((c) => c.word).join(', ')}]`);
  return parsed;
}

// ---------- Optional OpenAI Cloud Word Finder ----------
async function runOpenAIWordFinder(params) {
  const messages = buildWordFinderMessages(params);
  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${runtimeConfig.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: runtimeConfig.model || 'gpt-4o-mini',
      temperature: 0.3,
      messages,
      response_format: {
        type: 'json_schema',
        json_schema: WORD_FINDER_SCHEMA,
      },
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    let msg = `OpenAI error (${response.status})`;
    try {
      const parsed = JSON.parse(errText);
      if (parsed?.error?.message) msg = parsed.error.message;
    } catch {
      // keep default
    }
    throw new Error(msg);
  }

  const data = await response.json();
  const content = data?.choices?.[0]?.message?.content;
  if (!content) throw new Error('Empty response from OpenAI');
  return normalizeWordFinderResult(content, 'openai');
}

// ---------- Audio Transcription (Local Whisper first, OpenAI optional) ----------
async function handleTranscribe(req, res) {
  const audioBuffer = await readBodyBuffer(req, 30 * 1024 * 1024);
  if (!audioBuffer.length) {
    return sendJson(res, 400, { error: 'No audio received from microphone.' });
  }

  const rawContentType = (req.headers['content-type'] || 'audio/webm').split(';')[0].trim().toLowerCase();
  const namesHeader = String(req.headers['x-personal-names'] || '');

  // 1. Prefer 100% Free Local Whisper
  const localHealth = await isAudioWorkerAlive();
  if (localHealth?.whisperAvailable && (runtimeConfig.provider === 'local' || !runtimeConfig.apiKey)) {
    const localRes = await fetch(`${runtimeConfig.audioUrl}/transcribe`, {
      method: 'POST',
      headers: {
        'Content-Type': rawContentType,
        'X-Personal-Names': namesHeader,
      },
      body: audioBuffer,
    });
    const localData = await localRes.json().catch(() => ({}));
    if (!localRes.ok) {
      return sendJson(res, localRes.status, { error: localData.error || 'Local Whisper failed.' });
    }
    return sendJson(res, 200, { text: (localData.text || '').trim(), source: 'local-whisper' });
  }

  // 2. Fallback to OpenAI Whisper if configured
  if (!runtimeConfig.apiKey) {
    return sendJson(res, 503, { error: 'Local Whisper audio service is not running.' });
  }

  const extMap = {
    'audio/webm': 'webm',
    'video/webm': 'webm',
    'audio/ogg': 'ogg',
    'audio/mp4': 'm4a',
    'audio/x-m4a': 'm4a',
    'audio/mpeg': 'mp3',
    'audio/wav': 'wav',
  };
  const ext = extMap[rawContentType] || 'webm';
  const safeMime = ext === 'm4a' ? 'audio/mp4' : ext === 'ogg' ? 'audio/ogg' : ext === 'wav' ? 'audio/wav' : 'audio/webm';

  let namesHint = '';
  try {
    namesHint = decodeURIComponent(namesHeader).slice(0, 400);
  } catch {
    namesHint = '';
  }

  const form = new FormData();
  form.append('file', new Blob([audioBuffer], { type: safeMime }), `recording.${ext}`);
  form.append('model', 'whisper-1');
  form.append('language', 'en');
  if (namesHint) form.append('prompt', `Names and words that may be mentioned: ${namesHint}`);

  const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${runtimeConfig.apiKey}` },
    body: form,
  });

  if (!response.ok) {
    const errText = await response.text();
    let msg = `Transcription failed (${response.status})`;
    try {
      const parsed = JSON.parse(errText);
      if (parsed?.error?.message) msg = parsed.error.message;
    } catch { /* keep */ }
    return sendJson(res, response.status, { error: msg });
  }

  const data = await response.json();
  return sendJson(res, 200, { text: (data.text || '').trim(), source: 'openai-whisper' });
}

// ---------- Text-to-Speech (Local Kokoro-82M first, OpenAI optional) ----------
async function handleSpeak(req, res) {
  const body = await readJsonBody(req);
  const text = String(body.text || '').trim().slice(0, 400);
  if (!text) return sendJson(res, 400, { error: 'No text provided.' });

  const speed = Math.min(1.25, Math.max(0.7, Number(body.speed) || 0.93));

  // 1. Prefer 100% Free Local Kokoro-82M Human Voice
  const localHealth = await isAudioWorkerAlive();
  if (localHealth?.kokoroAvailable && (runtimeConfig.provider === 'local' || !runtimeConfig.apiKey)) {
    const voice = typeof body.voice === 'string' && body.voice.trim()
      ? body.voice.trim()
      : (runtimeConfig.localVoice || 'af_heart');
    const localRes = await fetch(`${runtimeConfig.audioUrl}/speak`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, voice, speed }),
    });
    if (localRes.ok) {
      const wavBuf = Buffer.from(await localRes.arrayBuffer());
      res.writeHead(200, { 'Content-Type': 'audio/wav', 'Cache-Control': 'no-store' });
      return res.end(wavBuf);
    }
    const errData = await localRes.json().catch(() => ({}));
    return sendJson(res, localRes.status, { error: errData.error || 'Local Kokoro TTS failed.' });
  }

  // 2. Fallback to OpenAI TTS if configured
  if (!runtimeConfig.apiKey) {
    return sendJson(res, 503, { error: 'Local Kokoro voice engine is not ready.' });
  }

  const requestedVoice = typeof body.voice === 'string' && body.voice.trim()
    ? body.voice.trim()
    : (runtimeConfig.ttsVoice || 'coral');

  const response = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${runtimeConfig.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: 'gpt-4o-mini-tts',
      voice: requestedVoice,
      input: text,
      speed,
      instructions: 'Speak warmly, naturally, and clearly like a friendly human companion.',
      response_format: 'mp3',
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    return sendJson(res, response.status, { error: `OpenAI TTS failed: ${errText.slice(0, 180)}` });
  }

  const arrayBuf = await response.arrayBuffer();
  res.writeHead(200, { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store' });
  res.end(Buffer.from(arrayBuf));
}

// ---------- Static File Server ----------
function serveStatic(req, res, pathname) {
  let cleanPath = pathname === '/' ? '/index.html' : pathname;
  try {
    cleanPath = decodeURIComponent(cleanPath);
  } catch {
    res.writeHead(400);
    return res.end('Bad request');
  }
  const resolved = path.normalize(path.join(PUBLIC_DIR, cleanPath));
  if (resolved !== PUBLIC_DIR && !resolved.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  if (!fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    const fallback = path.join(PUBLIC_DIR, 'index.html');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    return fs.createReadStream(fallback).pipe(res);
  }
  const ext = path.extname(resolved).toLowerCase();
  const contentType = MIME_TYPES[ext] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': contentType, 'Cache-Control': 'no-cache' });
  fs.createReadStream(resolved).pipe(res);
}

// ---------- Main HTTP Server ----------
const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = url.pathname;

    if (req.method === 'GET' && pathname === '/api/logs') {
      let fileText = '';
      try {
        if (fs.existsSync(LOG_FILE)) {
          const all = fs.readFileSync(LOG_FILE, 'utf8');
          fileText = all.slice(-30000);
        }
      } catch {
        fileText = logBuffer.join('\n');
      }
      const [ollama, audio] = await Promise.all([getOllamaStatus(), isAudioWorkerAlive()]);
      return sendJson(res, 200, {
        appVersion: APP_VERSION,
        githubRepo: GITHUB_REPO,
        platform: process.platform,
        arch: process.arch,
        nodeVersion: process.version,
        backendDir: __dirname,
        dataDir: DATA_DIR,
        logFile: LOG_FILE,
        ollama,
        audio,
        logs: fileText || logBuffer.join('\n') || '(No logs yet)',
      });
    }

    if (req.method === 'GET' && pathname === '/api/status') {
      const [ollama, audio] = await Promise.all([getOllamaStatus(), isAudioWorkerAlive()]);
      const useLocal = runtimeConfig.provider === 'local' || !runtimeConfig.apiKey;
      const engine = useLocal
        ? (ollama.ready ? 'local' : 'setup')
        : 'openai';

      return sendJson(res, 200, {
        appVersion: APP_VERSION,
        githubRepo: GITHUB_REPO,
        platform: process.platform,
        arch: process.arch,
        provider: runtimeConfig.provider,
        engine,
        ollamaReady: ollama.ready,
        ollamaRunning: ollama.running,
        ollamaModel: ollama.activeModel,
        ollamaModels: ollama.models,
        localWhisperReady: Boolean(audio?.whisperAvailable),
        localWhisperError: audio?.whisperError || '',
        localKokoroReady: Boolean(audio?.kokoroAvailable),
        localKokoroError: audio?.kokoroError || '',
        pythonExecutable: audio?.pythonExecutable || '',
        localVoice: runtimeConfig.localVoice,
        hasApiKey: Boolean(runtimeConfig.apiKey),
        keyPreview: runtimeConfig.apiKey
          ? `${runtimeConfig.apiKey.slice(0, 6)}...${runtimeConfig.apiKey.slice(-4)}`
          : '',
        model: runtimeConfig.model,
        ttsVoice: runtimeConfig.ttsVoice,
      });
    }

    if (req.method === 'POST' && pathname === '/api/config') {
      const body = await readJsonBody(req);
      const clean = (s) => String(s || '').replace(/[\r\n]/g, '').trim();

      if (body.provider === 'local' || body.provider === 'openai') {
        runtimeConfig.provider = body.provider;
      }
      if (typeof body.ollamaModel === 'string' && clean(body.ollamaModel)) {
        runtimeConfig.ollamaModel = clean(body.ollamaModel);
      }
      if (typeof body.localVoice === 'string' && clean(body.localVoice)) {
        runtimeConfig.localVoice = clean(body.localVoice);
      }
      if (typeof body.apiKey === 'string') {
        runtimeConfig.apiKey = clean(body.apiKey);
      }
      if (typeof body.model === 'string' && clean(body.model)) {
        runtimeConfig.model = clean(body.model);
      }
      if (typeof body.ttsVoice === 'string' && clean(body.ttsVoice)) {
        runtimeConfig.ttsVoice = clean(body.ttsVoice);
      }
      saveEnvConfig();

      const [ollama, audio] = await Promise.all([getOllamaStatus(), isAudioWorkerAlive()]);
      return sendJson(res, 200, {
        ok: true,
        provider: runtimeConfig.provider,
        ollamaReady: ollama.ready,
        ollamaModel: ollama.activeModel,
        localWhisperReady: Boolean(audio?.whisperAvailable),
        localKokoroReady: Boolean(audio?.kokoroAvailable),
        localVoice: runtimeConfig.localVoice,
        hasApiKey: Boolean(runtimeConfig.apiKey),
        keyPreview: runtimeConfig.apiKey
          ? `${runtimeConfig.apiKey.slice(0, 6)}...${runtimeConfig.apiKey.slice(-4)}`
          : '',
        model: runtimeConfig.model,
        ttsVoice: runtimeConfig.ttsVoice,
      });
    }

    if (req.method === 'POST' && pathname === '/api/find-word') {
      const body = await readJsonBody(req);
      const turns = Array.isArray(body.turns) ? body.turns : [];
      const clues = Array.isArray(body.clues) ? body.clues.filter((c) => typeof c === 'string' && c.trim()) : [];
      const rejectedWords = Array.isArray(body.rejectedWords) ? body.rejectedWords : [];
      const closeWords = Array.isArray(body.closeWords) ? body.closeWords : [];
      const personalItems = Array.isArray(body.personalItems) ? body.personalItems : [];

      if (turns.length === 0 && clues.length === 0 && closeWords.length === 0) {
        return sendJson(res, 400, { error: 'Please share a small clue first.' });
      }

      const params = { turns, clues, rejectedWords, closeWords, personalItems };

      // 1. Prefer Local Ollama when provider is local
      if (runtimeConfig.provider === 'local' || !runtimeConfig.apiKey) {
        const ollama = await getOllamaStatus();
        if (ollama.ready) {
          const result = await runOllamaWordFinder(params, ollama.activeModel);
          return sendJson(res, 200, result);
        }
        return sendJson(res, 503, {
          error: 'Local AI (Ollama) is not running yet. Start Ollama or check ⚙️ → AI.',
        });
      }

      // 2. OpenAI cloud mode
      const result = await runOpenAIWordFinder(params);
      return sendJson(res, 200, result);
    }

    if (req.method === 'POST' && pathname === '/api/transcribe') {
      return await handleTranscribe(req, res);
    }

    if (req.method === 'POST' && pathname === '/api/speak') {
      return await handleSpeak(req, res);
    }

    if (req.method === 'GET') {
      return serveStatic(req, res, pathname);
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    console.error('[server error]', err);
    sendJson(res, 500, { error: err.message || 'Something went wrong' });
  }
});

// Boot audio worker & HTTP server
ensureAudioWorker().then(async (audio) => {
  const ollama = await getOllamaStatus();
  server.listen(runtimeConfig.port, '0.0.0.0', () => {
    console.log('');
    console.log('====================================================');
    console.log('  Find That Word is running! (100% Local & Private)');
    console.log(`  Open:    http://localhost:${runtimeConfig.port}`);
    console.log(`  Brain:   ${ollama.ready ? `Ollama (${ollama.activeModel})` : 'Waiting for Ollama...'}`);
    console.log(`  Ears:    ${audio?.whisperAvailable ? `Local Whisper (${audio.whisperModel})` : 'Audio worker not ready'}`);
    console.log(`  Voice:   ${audio?.kokoroAvailable ? `Local Kokoro-82M (${runtimeConfig.localVoice})` : 'Device fallback'}`);
    console.log('====================================================');
    console.log('');
  });
});
