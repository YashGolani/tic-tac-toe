import { useSyncExternalStore } from 'react';
import { soundBus } from '../sound';

/** Subscribe a component to the global sound mute preference. */
export function useSoundMuted(): boolean {
  return useSyncExternalStore(soundBus.subscribe, soundBus.isMuted);
}
