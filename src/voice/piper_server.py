#!/usr/bin/env python3
"""Mistgram's local Piper TTS server.

A small HTTP API in front of Piper (https://github.com/OHF-Voice/piper1-gpl). Mistgram copies
this file into ``<datadir>/voice/piper_server.py`` and runs it with the Python environment that
has ``piper-tts`` installed, but it also works on its own:

    python3 piper_server.py --voices-dir ./voices --port 5180

Endpoints
---------
GET  /health      -> {"status": "healthy", "piper": "<version>", "voices": <n>}
GET  /voices      -> {"voices": [{id, sampleRate, numSpeakers, speakers, language, sizeBytes}]}
POST /synthesize  -> audio/wav, body {"text": str, "voice"?: str, "speaker_id"?: int,
                                      "length_scale"?: float, "noise_scale"?: float,
                                      "noise_w_scale"?: float, "volume"?: float,
                                      "sentence_silence"?: float}
POST /download    -> {"started": true}, body {"voice": str}   (fetches from Hugging Face)
POST /delete      -> {"deleted": bool}, body {"voice": str}

Only the standard library and ``piper-tts`` are required.
"""

from __future__ import annotations

import argparse
import io
import json
import re
import sys
import threading
import traceback
import urllib.request
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.error import HTTPError

SERVER_VERSION = "1"
MAX_BODY_BYTES = 1_000_000
MAX_TEXT_CHARS = 20_000
MAX_LOADED_VOICES = 2

VOICES_JSON = "https://huggingface.co/rhasspy/piper-voices/resolve/main/voices.json?download=true"
VOICE_BASE_URL = "https://huggingface.co/rhasspy/piper-voices/resolve/main/"
VOICE_ID_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,120}$")


def log(message: str) -> None:
    """Log to stderr; Mistgram captures it for the Voice settings log."""
    print(f"[piper] {message}", file=sys.stderr, flush=True)


def piper_version() -> str:
    try:
        from importlib.metadata import version

        return version("piper-tts")
    except Exception:  # noqa: BLE001 - metadata is informational only
        return "unknown"


class VoiceStore:
    """Downloaded voices on disk, with a small LRU of loaded ONNX sessions."""

    def __init__(self, voices_dir: Path) -> None:
        self.dir = voices_dir
        self.dir.mkdir(parents=True, exist_ok=True)
        self._loaded: Dict[str, Any] = {}
        self._order: List[str] = []
        self._lock = threading.Lock()
        # Piper's espeak phonemizer keeps process-wide state, so synthesize one request at a time.
        self.synth_lock = threading.Lock()

    # -- discovery ---------------------------------------------------------

    def ids(self) -> List[str]:
        found = sorted(path.name[: -len(".onnx.json")] for path in self.dir.glob("*.onnx.json"))
        return [name for name in found if VOICE_ID_PATTERN.match(name)]

    def config_path(self, voice_id: str) -> Path:
        return self.dir / f"{voice_id}.onnx.json"

    def model_path(self, voice_id: str) -> Path:
        return self.dir / f"{voice_id}.onnx"

    def exists(self, voice_id: str) -> bool:
        return self.model_path(voice_id).is_file() and self.config_path(voice_id).is_file()

    def describe(self, voice_id: str) -> Dict[str, Any]:
        try:
            with open(self.config_path(voice_id), "r", encoding="utf-8") as handle:
                config: Dict[str, Any] = json.load(handle)
        except Exception:  # noqa: BLE001 - a broken voice is still listed, with defaults
            config = {}
        audio = config.get("audio") or {}
        language = config.get("language") or {}
        speaker_map = config.get("speaker_id_map") or {}
        num_speakers = int(config.get("num_speakers") or 1)
        by_id = {int(value): str(name) for name, value in speaker_map.items()}
        speakers = [
            {"id": index, "name": by_id.get(index, f"Speaker {index}")}
            for index in range(max(1, num_speakers))
        ]
        size = 0
        for path in (self.model_path(voice_id), self.config_path(voice_id)):
            try:
                size += path.stat().st_size
            except OSError:
                pass
        return {
            "id": voice_id,
            "sampleRate": int(audio.get("sample_rate") or 0),
            "numSpeakers": max(1, num_speakers),
            "speakers": speakers,
            "language": {
                "code": str(language.get("code") or ""),
                "nameEnglish": str(language.get("name_english") or ""),
                "nameNative": str(language.get("name_native") or ""),
            },
            "sizeBytes": size,
        }

    def list(self) -> List[Dict[str, Any]]:
        return [self.describe(voice_id) for voice_id in self.ids()]

    # -- loading -----------------------------------------------------------

    def load(self, voice_id: str) -> Any:
        if not VOICE_ID_PATTERN.match(voice_id):
            raise ValueError("Invalid voice id.")
        if not self.exists(voice_id):
            raise ValueError(f"Voice {voice_id} is not downloaded. Download it in Settings → Voice.")
        with self._lock:
            voice = self._loaded.get(voice_id)
            if voice is not None:
                self._order.remove(voice_id)
                self._order.append(voice_id)
                return voice
            from piper_tts import PiperVoice

            log(f"loading voice {voice_id}")
            voice = PiperVoice.load(self.model_path(voice_id), download_dir=self.dir)
            self._loaded[voice_id] = voice
            self._order.append(voice_id)
            while len(self._order) > MAX_LOADED_VOICES:
                evicted = self._order.pop(0)
                self._loaded.pop(evicted, None)
                log(f"unloaded voice {evicted}")
            return voice

    def unload(self, voice_id: str) -> None:
        with self._lock:
            self._loaded.pop(voice_id, None)
            if voice_id in self._order:
                self._order.remove(voice_id)

    def delete(self, voice_id: str) -> bool:
        if not VOICE_ID_PATTERN.match(voice_id):
            raise ValueError("Invalid voice id.")
        self.unload(voice_id)
        deleted = False
        for path in (
            self.model_path(voice_id),
            self.config_path(voice_id),
            self.dir / f"{voice_id}.MODEL_CARD",
        ):
            try:
                path.unlink()
                deleted = True
            except FileNotFoundError:
                pass
        return deleted

    # -- synthesis ---------------------------------------------------------

    def synthesize(self, payload: Dict[str, Any], default_voice: Optional[str]) -> bytes:
        text = str(payload.get("text") or "").strip()
        if not text:
            raise ValueError("No text provided.")
        if len(text) > MAX_TEXT_CHARS:
            raise ValueError(f"Text is too long ({len(text)} characters, limit {MAX_TEXT_CHARS}).")

        voice_id = str(payload.get("voice") or default_voice or "").strip()
        if not voice_id:
            available = self.ids()
            if not available:
                raise ValueError("No voice is downloaded yet. Download one in Settings → Voice.")
            voice_id = available[0]

        voice = self.load(voice_id)
        from piper_tts import SynthesisConfig

        speaker_id = payload.get("speaker_id")
        if speaker_id is None and payload.get("speaker") is not None:
            speaker_map = voice.config.speaker_id_map or {}
            speaker_id = speaker_map.get(str(payload.get("speaker")))
        if speaker_id is not None:
            try:
                speaker_id = int(speaker_id)
            except (TypeError, ValueError):
                speaker_id = None
            if speaker_id is not None and not 0 <= speaker_id < max(1, voice.config.num_speakers):
                speaker_id = None

        config = SynthesisConfig(
            speaker_id=speaker_id,
            length_scale=_optional_float(payload.get("length_scale")),
            noise_scale=_optional_float(payload.get("noise_scale")),
            noise_w_scale=_optional_float(payload.get("noise_w_scale")),
            volume=_clamp(_optional_float(payload.get("volume")), 0.0, 2.0, 1.0),
            sentence_silence=_clamp(_optional_float(payload.get("sentence_silence")), 0.0, 5.0, 0.0),
        )

        buffer = io.BytesIO()
        with self.synth_lock:
            with wave.open(buffer, "wb") as wav_file:
                voice.synthesize_wav(text, wav_file, syn_config=config)
        return buffer.getvalue()


def _optional_float(value: Any) -> Optional[float]:
    if value is None or value == "":
        return None
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _clamp(value: Optional[float], low: float, high: float, fallback: float) -> float:
    if value is None:
        return fallback
    return min(high, max(low, value))


class Downloader:
    """One download at a time, with progress the caller can poll through /health."""

    def __init__(self, store: VoiceStore) -> None:
        self.store = store
        self._lock = threading.Lock()
        self.state: Dict[str, Any] = {"voice": None, "status": "idle", "received": 0, "total": 0, "error": None}

    def snapshot(self) -> Dict[str, Any]:
        with self._lock:
            return dict(self.state)

    def start(self, voice_id: str) -> None:
        with self._lock:
            if self.state.get("status") == "running":
                raise ValueError(f"A download is already running ({self.state.get('voice')}).")
            self.state = {"voice": voice_id, "status": "running", "received": 0, "total": 0, "error": None}
        threading.Thread(target=self._run, args=(voice_id,), daemon=True).start()

    def _set(self, **values: Any) -> None:
        with self._lock:
            self.state.update(values)

    def _run(self, voice_id: str) -> None:
        try:
            with urllib.request.urlopen(VOICES_JSON, timeout=60) as response:
                catalog = json.load(response)
            entry = catalog.get(voice_id)
            if not entry:
                raise ValueError(f"Unknown voice: {voice_id}")
            files = {
                path: info
                for path, info in (entry.get("files") or {}).items()
                if path.endswith(".onnx") or path.endswith(".onnx.json")
            }
            self._set(total=sum(int(info.get("size_bytes") or 0) for info in files.values()))
            received = 0
            for path in files:
                target = self.store.dir / Path(path).name
                with urllib.request.urlopen(VOICE_BASE_URL + path + "?download=true", timeout=300) as response:
                    with open(target, "wb") as handle:
                        while True:
                            chunk = response.read(1 << 16)
                            if not chunk:
                                break
                            handle.write(chunk)
                            received += len(chunk)
                            self._set(received=received)
            self.store.unload(voice_id)
            self._set(status="done", voice=voice_id)
            log(f"downloaded voice {voice_id}")
        except (HTTPError, OSError, ValueError, KeyError) as error:
            self._set(status="error", error=str(error))
            log(f"download failed for {voice_id}: {error}")
        except Exception as error:  # noqa: BLE001 - a background thread must not die silently
            self._set(status="error", error=str(error))
            log(f"download failed for {voice_id}: {error}\n{traceback.format_exc()}")


class Handler(BaseHTTPRequestHandler):
    server_version = f"MistgramPiper/{SERVER_VERSION}"
    protocol_version = "HTTP/1.1"

    store: VoiceStore
    downloader: Downloader
    default_voice: Optional[str]

    def log_message(self, fmt: str, *args: Any) -> None:  # noqa: A003 - base class name
        log(fmt % args)

    # -- helpers -----------------------------------------------------------

    def _send(self, status: int, body: bytes, content_type: str) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _json(self, status: int, payload: Dict[str, Any]) -> None:
        self._send(status, json.dumps(payload).encode("utf-8"), "application/json")

    def _body(self) -> Dict[str, Any]:
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return {}
        if length > MAX_BODY_BYTES:
            raise ValueError("Request body is too large.")
        raw = self.rfile.read(length)
        try:
            parsed = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as error:
            raise ValueError(f"Invalid JSON body: {error}") from error
        if not isinstance(parsed, dict):
            raise ValueError("The request body must be a JSON object.")
        return parsed

    # -- routes ------------------------------------------------------------

    def do_GET(self) -> None:  # noqa: N802 - http.server API
        path = self.path.split("?", 1)[0].rstrip("/") or "/"
        try:
            if path == "/health":
                self._json(
                    200,
                    {
                        "status": "healthy",
                        "version": SERVER_VERSION,
                        "piper": piper_version(),
                        "voices": len(self.store.ids()),
                        "defaultVoice": self.default_voice,
                        "download": self.downloader.snapshot(),
                    },
                )
                return
            if path in ("/voices", "/info"):
                self._json(
                    200,
                    {"server": SERVER_VERSION, "piper": piper_version(), "voices": self.store.list()},
                )
                return
            self._json(404, {"error": f"Unknown endpoint: {path}"})
        except Exception as error:  # noqa: BLE001 - report instead of dropping the connection
            log(f"GET {path} failed: {error}\n{traceback.format_exc()}")
            self._json(500, {"error": str(error)})

    def do_POST(self) -> None:  # noqa: N802 - http.server API
        path = self.path.split("?", 1)[0].rstrip("/") or "/"
        try:
            payload = self._body()
            if path == "/synthesize":
                audio = self.store.synthesize(payload, self.default_voice)
                self._send(200, audio, "audio/wav")
                return
            if path == "/delete":
                voice_id = str(payload.get("voice") or "")
                if not voice_id:
                    raise ValueError("voice is required.")
                self._json(200, {"deleted": self.store.delete(voice_id)})
                return
            if path == "/download":
                voice_id = str(payload.get("voice") or "")
                if not voice_id:
                    raise ValueError("voice is required.")
                self.downloader.start(voice_id)
                self._json(202, {"started": True, "voice": voice_id})
                return
            self._json(404, {"error": f"Unknown endpoint: {path}"})
        except ValueError as error:
            self._json(400, {"error": str(error)})
        except Exception as error:  # noqa: BLE001 - a failed synthesis is a normal outcome
            log(f"POST {path} failed: {error}\n{traceback.format_exc()}")
            self._json(500, {"error": str(error)})


def main() -> None:
    parser = argparse.ArgumentParser(description="Mistgram Piper TTS server")
    parser.add_argument("--host", default="127.0.0.1", help="bind address (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=5180, help="port (default: 5180)")
    parser.add_argument("--voices-dir", default="voices", help="directory holding the .onnx voices")
    parser.add_argument("--default-voice", default=None, help="voice id used when a request omits one")
    args = parser.parse_args()

    voices_dir = Path(args.voices_dir).expanduser().resolve()
    store = VoiceStore(voices_dir)

    Handler.store = store
    Handler.downloader = Downloader(store)
    Handler.default_voice = args.default_voice or (store.ids()[0] if store.ids() else None)

    server = ThreadingHTTPServer((args.host, args.port), Handler)
    server.daemon_threads = True
    log(
        f"listening on http://{args.host}:{args.port} · voices={len(store.ids())} in {voices_dir} · "
        f"piper={piper_version()}"
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        log("stopped")


if __name__ == "__main__":
    main()
