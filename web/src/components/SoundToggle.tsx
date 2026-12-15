import { useSoundMuted } from '../hooks/useSound';
import { playSound, soundBus } from '../sound';
import { SoundOffIcon, SoundOnIcon } from './Icons';

/** Topbar mute switch for the synthesized sound effects (persisted). */
export function SoundToggle() {
  const muted = useSoundMuted();
  return (
    <button
      id="btn-sound"
      className="btn btn-ghost btn-sm sound-toggle"
      type="button"
      title={muted ? 'Sound effects are off. Click to turn them on' : 'Sound effects are on. Click to mute'}
      aria-pressed={!muted}
      onClick={() => {
        soundBus.setMuted(!muted);
        if (muted) playSound('place-x'); // audible confirmation when switching on
      }}
    >
      {muted ? <SoundOffIcon /> : <SoundOnIcon />}
      <span id="sound-label">{muted ? 'Sound off' : 'Sound on'}</span>
    </button>
  );
}
