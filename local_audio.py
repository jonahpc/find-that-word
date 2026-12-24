#!/usr/bin/env python3
"""
Local offline audio engine for Find That Word:
  - POST /transcribe -> faster-whisper (Whisper base.en, CTranslate2)
  - POST /speak      -> kokoro-onnx (Kokoro-82M warm human TTS)
  - GET  /health     -> readiness status
"""

import importlib.util
import io
import json
import os
import sys
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote

PORT = int(os.environ.get("AUDIO_PORT", "3001"))
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
MODELS_DIR = os.environ.get("MODELS_DIR") or os.path.join(BASE_DIR, "models")
KOKORO_MODEL = os.path.join(MODELS_DIR, "kokoro-v1.0.onnx")
KOKORO_VOICES = os.path.join(MODELS_DIR, "voices-v1.0.bin")
WHISPER_SIZE = os.environ.get("WHISPER_MODEL", "base.en")

_whisper_model = None
_whisper_lock = threading.Lock()

_kokoro_model = None
_kokoro_lock = threading.Lock()


def get_whisper():
    global _whisper_model
    if _whisper_model is None:
        with _whisper_lock:
            if _whisper_model is None:
                from faster_whisper import WhisperModel
                print(f"[local_audio] Loading Whisper ({WHISPER_SIZE})...", flush=True)
                _whisper_model = WhisperModel(WHISPER_SIZE, device="cpu", compute_type="int8")
                print("[local_audio] Whisper ready.", flush=True)
    return _whisper_model


def get_kokoro():
    global _kokoro_model
    if _kokoro_model is None:
        with _kokoro_lock:
            if _kokoro_model is None:
                if not (os.path.exists(KOKORO_MODEL) and os.path.exists(KOKORO_VOICES)):
                    raise FileNotFoundError(
                        "Kokoro model files not found in models/. Expected kokoro-v1.0.onnx and voices-v1.0.bin."
                    )
                from kokoro_onnx import Kokoro
                print("[local_audio] Loading Kokoro-82M voice engine...", flush=True)
                _kokoro_model = Kokoro(KOKORO_MODEL, KOKORO_VOICES)
                print("[local_audio] Kokoro ready.", flush=True)
    return _kokoro_model


def decode_audio_to_16k_mono(file_path):
    """Decode webm/mp4/ogg/wav to a 16kHz mono float32 numpy array using PyAV."""
    import av
    import numpy as np

    chunks = []
    resampler = av.audio.resampler.AudioResampler(format="fltp", layout="mono", rate=16000)
    with av.open(file_path) as container:
        stream = next((s for s in container.streams if s.type == "audio"), None)
        if stream is None:
            raise ValueError("No audio stream found in recording.")
        for frame in container.decode(stream):
            for resampled in resampler.resample(frame):
                arr = resampled.to_ndarray()
                chunks.append(arr.reshape(-1))
        for resampled in resampler.resample(None):
            arr = resampled.to_ndarray()
            chunks.append(arr.reshape(-1))
    if not chunks:
        return np.zeros(0, dtype=np.float32)
    return np.concatenate(chunks).astype(np.float32)


_whisper_check_done = False
_whisper_available = False
_whisper_error = ""
_kokoro_check_done = False
_kokoro_available = False
_kokoro_error = ""


def check_whisper_pkg():
    global _whisper_check_done, _whisper_available, _whisper_error
    if not _whisper_check_done:
        try:
            import faster_whisper  # noqa: F401
            import av  # noqa: F401
            _whisper_available = True
            _whisper_error = ""
        except Exception as exc:
            _whisper_available = False
            _whisper_error = f"{type(exc).__name__}: {exc}"
            print(f"[local_audio] Whisper import check failed: {_whisper_error}", file=sys.stderr, flush=True)
        _whisper_check_done = True
    return _whisper_available


def has_kokoro_files():
    global _kokoro_check_done, _kokoro_available, _kokoro_error
    files_ok = os.path.exists(KOKORO_MODEL) and os.path.exists(KOKORO_VOICES)
    if not _kokoro_check_done:
        try:
            import kokoro_onnx  # noqa: F401
            import soundfile  # noqa: F401
            _kokoro_available = True
            _kokoro_error = ""
        except Exception as exc:
            _kokoro_available = False
            _kokoro_error = f"{type(exc).__name__}: {exc}"
            print(f"[local_audio] Kokoro import check failed: {_kokoro_error}", file=sys.stderr, flush=True)
        _kokoro_check_done = True
    return _kokoro_available and files_ok


class AudioHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        # Keep terminal clean unless error
        pass

    def send_json(self, code, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/health":
            whisper_ok = check_whisper_pkg()
            kokoro_ok = has_kokoro_files()
            self.send_json(200, {
                "ok": True,
                "pythonExecutable": sys.executable,
                "pythonVersion": sys.version.split()[0],
                "sysPath": sys.path[:6],
                "whisperModel": WHISPER_SIZE,
                "whisperAvailable": whisper_ok,
                "whisperError": _whisper_error,
                "whisperLoaded": _whisper_model is not None,
                "kokoroAvailable": kokoro_ok,
                "kokoroError": _kokoro_error,
                "kokoroLoaded": _kokoro_model is not None,
            })
            return
        self.send_json(404, {"error": "Not found"})

    def do_POST(self):
        content_len = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(content_len) if content_len > 0 else b""

        if self.path == "/transcribe":
            self.handle_transcribe(body)
            return

        if self.path == "/speak":
            self.handle_speak(body)
            return

        self.send_json(404, {"error": "Not found"})

    def handle_transcribe(self, audio_bytes):
        if not audio_bytes:
            return self.send_json(400, {"error": "No audio bytes received."})

        ctype = (self.headers.get("Content-Type") or "audio/webm").split(";")[0].strip().lower()
        ext_map = {
            "audio/webm": ".webm",
            "video/webm": ".webm",
            "audio/ogg": ".ogg",
            "audio/mp4": ".m4a",
            "audio/x-m4a": ".m4a",
            "audio/wav": ".wav",
            "audio/mpeg": ".mp3",
        }
        suffix = ext_map.get(ctype, ".webm")
        names_hint = unquote(self.headers.get("X-Personal-Names") or "")[:400]

        tmp_path = None
        try:
            with tempfile.NamedTemporaryFile(delete=False, suffix=suffix) as f:
                f.write(audio_bytes)
                tmp_path = f.name

            model = get_whisper()
            audio_np = decode_audio_to_16k_mono(tmp_path)
            if audio_np.size == 0:
                return self.send_json(200, {"text": ""})

            kwargs = {
                "language": "en",
                "beam_size": 5,
                "condition_on_previous_text": False,
                "vad_filter": True,
                "vad_parameters": {
                    "min_silence_duration_ms": 3000,
                    "speech_pad_ms": 500,
                    "threshold": 0.35,
                },
            }
            if names_hint:
                kwargs["initial_prompt"] = f"Names that may be spoken: {names_hint}"

            segments, _ = model.transcribe(audio_np, **kwargs)
            text = " ".join(seg.text.strip() for seg in segments if seg.text).strip()
            self.send_json(200, {"text": text})
        except Exception as exc:
            print(f"[local_audio] transcribe error: {exc}", file=sys.stderr, flush=True)
            self.send_json(500, {"error": f"Local Whisper error: {exc}"})
        finally:
            if tmp_path and os.path.exists(tmp_path):
                try:
                    os.remove(tmp_path)
                except OSError:
                    pass

    def handle_speak(self, body):
        try:
            data = json.loads(body.decode("utf-8")) if body else {}
            text = str(data.get("text") or "").strip()[:400]
            if not text:
                return self.send_json(400, {"error": "No text provided."})

            voice = str(data.get("voice") or "af_heart").strip()
            speed = float(data.get("speed") or 0.93)
            speed = max(0.65, min(1.3, speed))

            kokoro = get_kokoro()
            lang = "en-gb" if voice.startswith("b") else "en-us"
            samples, sample_rate = kokoro.create(text, voice=voice, speed=speed, lang=lang)

            import soundfile as sf
            buf = io.BytesIO()
            sf.write(buf, samples, sample_rate, format="WAV", subtype="PCM_16")
            wav_bytes = buf.getvalue()

            self.send_response(200)
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Content-Length", str(len(wav_bytes)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(wav_bytes)
        except Exception as exc:
            print(f"[local_audio] speak error: {exc}", file=sys.stderr, flush=True)
            self.send_json(500, {"error": f"Local Kokoro error: {exc}"})


def preload_models():
    """Warm up models in the background so first tap is snappy."""
    try:
        get_whisper()
    except Exception as exc:
        print(f"[local_audio] Whisper preload note: {exc}", file=sys.stderr, flush=True)
    if has_kokoro_files():
        try:
            get_kokoro()
        except Exception as exc:
            print(f"[local_audio] Kokoro preload note: {exc}", file=sys.stderr, flush=True)


if __name__ == "__main__":
    print(f"[local_audio] Python: {sys.executable} ({sys.version.split()[0]})", flush=True)
    print(f"[local_audio] PYTHONPATH: {os.environ.get('PYTHONPATH', '(none)')}", flush=True)
    print(f"[local_audio] MODELS_DIR: {MODELS_DIR}", flush=True)
    check_whisper_pkg()
    has_kokoro_files()
    threading.Thread(target=preload_models, daemon=True).start()
    server = ThreadingHTTPServer(("127.0.0.1", PORT), AudioHandler)
    print(f"[local_audio] Listening on http://127.0.0.1:{PORT}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
