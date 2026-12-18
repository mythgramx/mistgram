import { memo, useCallback, useEffect, useRef, useState } from "react";
import { AudioLines, Download, Pause, Play } from "lucide-react";
import type { SpeechClip } from "../lib/types.ts";

function clock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/**
 * The generated-voice player shown after an answer.
 *
 * It wraps a hidden `<audio>` so seeking, buffering and playback rate behave natively; the visible
 * row is the play button, a thin seek bar and the clip metadata. `autoPlay` is honoured once per
 * clip, and a browser that blocks it simply leaves the play button waiting.
 */
export const SpeechCard = memo(function SpeechCard({
  clip,
  autoPlay = false,
}: {
  clip: SpeechClip;
  autoPlay?: boolean;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(clip.durationMs > 0 ? clip.durationMs / 1000 : 0);

  useEffect(() => {
    setPlaying(false);
    setCurrent(0);
    setDuration(clip.durationMs > 0 ? clip.durationMs / 1000 : 0);
  }, [clip.id, clip.durationMs]);

  useEffect(() => {
    if (!autoPlay) return;
    const audio = audioRef.current;
    if (!audio) return;
    const attempt = audio.play();
    if (attempt && typeof attempt.catch === "function") {
      attempt.catch(() => {
        // Autoplay can be blocked until the user interacts with the page; the button still works.
      });
    }
  }, [autoPlay, clip.id]);

  const toggle = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      void audio.play().catch(() => undefined);
    } else {
      audio.pause();
    }
  }, []);

  const seek = useCallback((value: number) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = value;
    setCurrent(value);
  }, []);

  const progress = duration > 0 ? Math.min(1, current / duration) : 0;

  return (
    <div className={`speech-card${playing ? " playing" : ""}`} data-speech-id={clip.id}>
      <audio
        ref={audioRef}
        src={clip.url}
        preload="metadata"
        playsInline
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          setCurrent(0);
        }}
        onTimeUpdate={(event) => setCurrent(event.currentTarget.currentTime)}
        onLoadedMetadata={(event) => {
          const value = event.currentTarget.duration;
          if (Number.isFinite(value) && value > 0) setDuration(value);
        }}
      />

      <button
        type="button"
        className="speech-play"
        onClick={toggle}
        aria-label={playing ? "Pause the generated voice" : "Play the generated voice"}
        title={playing ? "Pause" : "Play"}
      >
        {playing ? <Pause size={15} /> : <Play size={15} />}
      </button>

      <div className="speech-body">
        <div className="speech-head">
          <span className="speech-label">
            <AudioLines size={13} aria-hidden="true" />
            {clip.mode === "reply" ? "Spoken answer" : "Generated voice"}
          </span>
          <span className="speech-time">
            {clock(current)} / {clock(duration)}
          </span>
        </div>
        <input
          type="range"
          className="speech-range"
          min={0}
          max={Math.max(duration, 0.1)}
          step={0.05}
          value={Math.min(current, Math.max(duration, 0.1))}
          onChange={(event) => seek(Number(event.target.value))}
          aria-label="Seek in the generated voice"
          style={{ ["--speech-progress" as string]: `${Math.round(progress * 100)}%` }}
        />
        <div className="speech-foot">
          <span className="speech-voice" title={clip.voice}>
            {clip.voice}
          </span>
          {clip.path && (
            <span className="speech-path" title={clip.path}>
              {clip.path.split(/[\\/]/).pop()}
            </span>
          )}
          <a
            className="speech-download"
            href={clip.url}
            download={clip.path?.split(/[\\/]/).pop() ?? "speech.wav"}
            title="Download the audio"
            aria-label="Download the audio"
          >
            <Download size={13} />
          </a>
        </div>
      </div>
    </div>
  );
});
