"use client";

/**
 * Counter and kitchen chimes (UX fix list 2026-11-25: a new kitchen ticket and a new QR order are heard, not only seen).
 * Synthesised with the Web Audio API: no sound files to ship or load. On by default, switchable per device (kept in
 * this browser). Browsers refuse sound until the person has tapped or pressed a key, so the first interaction anywhere
 * unlocks it; until then `soundReady()` is false and the toggle offers "Tap to turn on sound".
 */
import { useEffect, useRef, useState } from "react";

export type Chime = "newTicket" | "newOrder" | "lateTicket";
const KEY = "restora.sound";
/**
 * Notes (Hz) of each chime: two rising notes for a ticket, three for a guest's QR order. A ticket that has become late
 * (roadmap G-12) falls instead of rising, lower and twice, on a harder wave, so it is not mistaken for a new ticket.
 */
const NOTES: Record<Chime, number[]> = { newTicket: [880, 1175], newOrder: [660, 880, 1320], lateTicket: [587, 440, 587, 440] };
const WAVE: Record<Chime, OscillatorType> = { newTicket: "sine", newOrder: "sine", lateTicket: "triangle" };

let ctx: AudioContext | null = null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

export function soundOn(): boolean {
  try {
    return localStorage.getItem(KEY) !== "off";
  } catch {
    return true;
  }
}

function context(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const C = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!C) return null;
  try {
    ctx ??= new C();
  } catch {
    return null;
  }
  return ctx;
}

export const soundReady = () => ctx?.state === "running";

/** Resume audio (must run inside a tap or key press the first time). */
export async function unlockSound(): Promise<boolean> {
  const c = context();
  if (c && c.state === "suspended") {
    try {
      await c.resume();
    } catch {
      /* still locked */
    }
  }
  notify();
  return c?.state === "running";
}

export function setSoundOn(on: boolean) {
  try {
    localStorage.setItem(KEY, on ? "on" : "off");
  } catch {
    /* private window: the choice lasts for this page only */
  }
  if (on) void unlockSound();
  notify();
}

/** Play a chime; false when sound is off or still locked. */
export function playChime(kind: Chime): boolean {
  if (!soundOn()) return false;
  const c = context();
  if (!c || c.state !== "running") return false;
  let t = c.currentTime;
  for (const f of NOTES[kind]) {
    const o = c.createOscillator();
    const g = c.createGain();
    o.type = WAVE[kind];
    o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
    o.connect(g).connect(c.destination);
    o.start(t);
    o.stop(t + 0.4);
    t += 0.18;
  }
  return true;
}

/** Unlock audio on the first tap or key press on this page. */
export function useSoundUnlock() {
  useEffect(() => {
    const h = () => { void unlockSound(); };
    window.addEventListener("pointerdown", h, { passive: true });
    window.addEventListener("keydown", h);
    return () => {
      window.removeEventListener("pointerdown", h);
      window.removeEventListener("keydown", h);
    };
  }, []);
}

/** Re-render when the sound switch or the audio lock changes. */
export function useSoundState(): { on: boolean; ready: boolean } {
  const [, tick] = useState(0);
  useEffect(() => {
    const l = () => tick((n) => n + 1);
    listeners.add(l);
    return () => { listeners.delete(l); };
  }, []);
  return { on: soundOn(), ready: soundReady() };
}

/** Chime when `count` goes up (not on the first value, so opening a screen is silent). */
export function useChimeOnIncrease(count: number, kind: Chime) {
  const prev = useRef<number | null>(null);
  useEffect(() => {
    if (prev.current !== null && count > prev.current) playChime(kind);
    prev.current = count;
  }, [count, kind]);
}
