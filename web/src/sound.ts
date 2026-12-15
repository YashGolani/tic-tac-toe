/**
 * Tiny synthesized sound effects (Web Audio API, no assets, no network).
 *
 * Everything is generated on the fly so the app stays dependency-free and
 * offline capable. The AudioContext is created lazily on the first sound,
 * which is always the result of a user gesture (a click), so autoplay
 * policies are satisfied. The mute preference is persisted in localStorage.
 */
export type SoundName = 'place-x' | 'place-o' | 'win' | 'lose' | 'draw' | 'reset' | 'invalid';

const STORE_KEY = 'ttt.sound.v1';

type Listener = () => void;
const listeners = new Set<Listener>();

function readMuted(): boolean {
  try { return localStorage.getItem(STORE_KEY) === 'off'; } catch { return false; }
}

let muted = readMuted();

function emit(): void {
  for (const l of listeners) l();
}

export const soundBus = {
  isMuted: (): boolean => muted,
  subscribe(listener: Listener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  setMuted(next: boolean): void {
    muted = next;
    try { localStorage.setItem(STORE_KEY, next ? 'off' : 'on'); } catch { /* private mode */ }
    emit();
  },
};

let ctx: AudioContext | null = null;

function audio(): AudioContext | null {
  try {
    if (!ctx) {
      const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;
      ctx = new Ctor();
    }
    if (ctx.state === 'suspended') void ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

interface ToneOptions {
  freq: number;
  start: number;
  duration: number;
  type?: OscillatorType;
  gain?: number;
  slideTo?: number;
}

/** Schedule one enveloped oscillator note. */
function tone(ac: AudioContext, { freq, start, duration, type = 'sine', gain = 0.08, slideTo }: ToneOptions): void {
  const osc = ac.createOscillator();
  const amp = ac.createGain();
  const t0 = ac.currentTime + start;
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (slideTo !== undefined) osc.frequency.exponentialRampToValueAtTime(slideTo, t0 + duration);
  amp.gain.setValueAtTime(0.0001, t0);
  amp.gain.exponentialRampToValueAtTime(gain, t0 + 0.012);
  amp.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);
  osc.connect(amp).connect(ac.destination);
  osc.start(t0);
  osc.stop(t0 + duration + 0.02);
}

/** Short filtered noise burst, used for the piece placement "tap". */
function tap(ac: AudioContext, when: number, freq: number, length = 0.05): void {
  const bufferSize = Math.floor(ac.sampleRate * length);
  const buffer = ac.createBuffer(1, bufferSize, ac.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < bufferSize; i++) {
    data[i] = (Math.random() * 2 - 1) * (1 - i / bufferSize) ** 2;
  }
  const src = ac.createBufferSource();
  src.buffer = buffer;
  const filter = ac.createBiquadFilter();
  filter.type = 'bandpass';
  filter.frequency.value = freq;
  filter.Q.value = 1.4;
  const amp = ac.createGain();
  amp.gain.value = 0.18;
  src.connect(filter).connect(amp).connect(ac.destination);
  src.start(ac.currentTime + when);
}

/** Play a named effect. Silent (and free) while muted or if audio is unavailable. */
export function playSound(name: SoundName): void {
  if (muted) return;
  const ac = audio();
  if (!ac) return;
  try {
    switch (name) {
      case 'place-x':
        tap(ac, 0, 1900);
        tone(ac, { freq: 620, start: 0, duration: 0.08, type: 'triangle', gain: 0.07 });
        break;
      case 'place-o':
        tap(ac, 0, 1300);
        tone(ac, { freq: 430, start: 0, duration: 0.09, type: 'triangle', gain: 0.07 });
        break;
      case 'win':
        // rising C major arpeggio, two octaves up
        [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => {
          tone(ac, { freq: f, start: i * 0.09, duration: 0.28, type: 'triangle', gain: 0.09 });
        });
        break;
      case 'lose':
        // gentle falling minor third: the game ended, but no hard negative cue
        tone(ac, { freq: 392, start: 0, duration: 0.22, type: 'sine', gain: 0.07 });
        tone(ac, { freq: 311, start: 0.16, duration: 0.3, type: 'sine', gain: 0.06 });
        break;
      case 'draw':
        tone(ac, { freq: 440, start: 0, duration: 0.16, type: 'sine', gain: 0.07 });
        tone(ac, { freq: 440, start: 0.18, duration: 0.22, type: 'sine', gain: 0.06 });
        break;
      case 'reset':
        // quick downward sweep: the board is wiped
        tone(ac, { freq: 760, start: 0, duration: 0.16, type: 'sine', gain: 0.06, slideTo: 260 });
        break;
      case 'invalid':
        // low double buzz for a server-rejected action
        tone(ac, { freq: 155, start: 0, duration: 0.1, type: 'square', gain: 0.045 });
        tone(ac, { freq: 148, start: 0.13, duration: 0.12, type: 'square', gain: 0.045 });
        break;
    }
  } catch { /* audio failure must never break the game */ }
}
