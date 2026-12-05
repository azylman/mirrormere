import { setSharedYtMusicState } from '../widgets/yt-music/ytMusicTypes';

/**
 * Restores the shared YT Music store to its defaults between tests. Primary-instance
 * registrations clear themselves when the setup file's cleanup() unmounts each widget.
 */
export function resetSharedYtMusicState(): void {
  setSharedYtMusicState({
    now_playing: undefined,
    active_speaker: 'this_device',
    active_account: undefined,
    apiBase: '/hearth-api',
  });
}
