"use client";

import { setSoundOn, unlockSound, useSoundState, useSoundUnlock } from "@/lib/sound";
import { Icon } from "@/components/ui/Icon";

/**
 * The chime switch for this device. While the browser still blocks audio (nothing tapped yet) it reads
 * "Tap to turn on sound", and tapping it unlocks audio.
 */
export function SoundToggle({ className = "" }: { className?: string }) {
  useSoundUnlock();
  const { on, ready } = useSoundState();
  const label = !on ? "Sound off" : ready ? "Sound on" : "Tap to turn on sound";
  return (
    <button
      type="button"
      aria-pressed={on}
      title={on ? "Chimes for new orders are on for this device" : "Chimes for new orders are off for this device"}
      onClick={() => (on && !ready ? void unlockSound() : setSoundOn(!on))}
      className={`inline-flex min-h-10 items-center gap-1.5 rounded-lg border px-2.5 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 ${on && ready ? "border-ok-500 text-ok-700" : on ? "border-warn-500 text-warn-700" : "border-ink-200 text-ink-600"} ${className}`}
    >
      <Icon name="bell" className={on ? "h-4 w-4" : "h-4 w-4 opacity-50"} />
      {label}
    </button>
  );
}
