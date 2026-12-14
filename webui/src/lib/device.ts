export function isMobileInput(): boolean {
  if (typeof window === "undefined" || typeof navigator === "undefined") return false;
  const mobileUA = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
  const coarse = typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
  return mobileUA || coarse;
}
