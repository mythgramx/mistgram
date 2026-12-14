import { useId } from "react";
import { LOGO_BODY } from "./Logo.tsx";

export function StopPebble() {
  const uid = useId().replace(/:/g, "");
  const clip = `stop-pebble-clip-${uid}`;
  const pink = `stop-pebble-pink-${uid}`;
  const lavender = `stop-pebble-lavender-${uid}`;
  const blush = `stop-pebble-blush-${uid}`;
  const cream = `stop-pebble-cream-${uid}`;
  const peach = `stop-pebble-peach-${uid}`;
  const vignette = `stop-pebble-vignette-${uid}`;
  const blur = `stop-pebble-blur-${uid}`;

  return (
    <span className="stop-pebble-turn">
      <svg
        className="stop-pebble"
        viewBox="-108 -94 216 192"
        aria-hidden="true"
        focusable="false"
        xmlns="http://www.w3.org/2000/svg"
      >
        <defs>
          <clipPath id={clip}>
            <path className="stop-pebble-shape" d={LOGO_BODY} />
          </clipPath>
          <radialGradient id={pink} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#ffe0e8" />
            <stop offset="38%" stopColor="#f7b8c8" />
            <stop offset="74%" stopColor="#e89aad" stopOpacity="0.55" />
            <stop offset="100%" stopColor="#e89aad" stopOpacity="0" />
          </radialGradient>
          <radialGradient id={lavender} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#f1eeff" />
            <stop offset="36%" stopColor="#b9b4f2" />
            <stop offset="72%" stopColor="#8f8ad6" stopOpacity="0.55" />
            <stop offset="100%" stopColor="#8f8ad6" stopOpacity="0" />
          </radialGradient>
          <radialGradient id={blush} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#fff0f4" />
            <stop offset="40%" stopColor="#f6c2d2" />
            <stop offset="76%" stopColor="#e5a4b8" stopOpacity="0.5" />
            <stop offset="100%" stopColor="#e5a4b8" stopOpacity="0" />
          </radialGradient>
          <radialGradient id={cream} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#ffffff" />
            <stop offset="42%" stopColor="#fff1dd" />
            <stop offset="78%" stopColor="#f7dfc4" stopOpacity="0.55" />
            <stop offset="100%" stopColor="#f7dfc4" stopOpacity="0" />
          </radialGradient>
          <radialGradient id={peach} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#ffe6cf" />
            <stop offset="40%" stopColor="#f9a875" />
            <stop offset="76%" stopColor="#e9875a" stopOpacity="0.55" />
            <stop offset="100%" stopColor="#e9875a" stopOpacity="0" />
          </radialGradient>
          <radialGradient id={vignette} cx="50%" cy="45%" r="58%">
            <stop offset="55%" stopColor="#b56a4f" stopOpacity="0" />
            <stop offset="100%" stopColor="#b56a4f" stopOpacity="0.14" />
          </radialGradient>
          <filter id={blur} x="-45%" y="-45%" width="190%" height="190%" colorInterpolationFilters="sRGB">
            <feGaussianBlur stdDeviation="5" />
          </filter>
        </defs>

        <g clipPath={`url(#${clip})`}>
          <rect x="-108" y="-94" width="216" height="192" fill="#f7d2c0" />
          <g className="stop-pebble-mesh" filter={`url(#${blur})`}>
            <ellipse className="stop-blob stop-blob-a" cx="8" cy="28" rx="120" ry="98" fill={`url(#${pink})`} />
            <ellipse className="stop-blob stop-blob-b" cx="58" cy="-28" rx="96" ry="80" fill={`url(#${lavender})`} />
            <ellipse className="stop-blob stop-blob-c" cx="-46" cy="62" rx="100" ry="82" fill={`url(#${blush})`} />
            <ellipse className="stop-blob stop-blob-d" cx="-46" cy="-52" rx="76" ry="60" fill={`url(#${cream})`} />
            <ellipse className="stop-blob stop-blob-e" cx="44" cy="54" rx="62" ry="50" fill={`url(#${peach})`} opacity="0.85" />
          </g>
          <rect x="-108" y="-94" width="216" height="192" fill={`url(#${vignette})`} />
        </g>

        <path className="stop-pebble-shape" d={LOGO_BODY} fill="none" stroke="rgba(255,255,255,0.55)" strokeWidth="3" />
      </svg>
    </span>
  );
}
