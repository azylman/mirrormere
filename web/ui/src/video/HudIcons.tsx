/**
 * Standard HUD icons used across VideoHUD transport and audio controls.
 */
import { Icon, MaskIcon } from '@azylman/aerial-ui/icon';
import pauseUrl from '../assets/icons/pause.svg';
import playUrl from '../assets/icons/play.svg';
import rotateCwUrl from '../assets/icons/rotate-cw.svg';
import skipNextUrl from '../assets/icons/skip-next.svg';
import skipPrevUrl from '../assets/icons/skip-prev.svg';
import volumeMuteUrl from '../assets/icons/volume-mute.svg';
import volumeUrl from '../assets/icons/volume.svg';

export function HudPlayIcon() {
  return <MaskIcon src={playUrl} size={22} />;
}

export function HudPauseIcon() {
  return <MaskIcon src={pauseUrl} size={22} />;
}

export function HudMuteIcon() {
  return <MaskIcon src={volumeMuteUrl} size={22} />;
}

export function HudUnmuteIcon() {
  return <MaskIcon src={volumeUrl} size={22} />;
}

export function HudPrevIcon() {
  return <MaskIcon src={skipPrevUrl} size={20} />;
}

export function HudNextIcon() {
  return <MaskIcon src={skipNextUrl} size={20} />;
}

export function HudBackIcon() {
  return <Icon name="chevron-left" size={20} strokeWidth={2.5} />;
}

export function HudHomeIcon() {
  return <Icon name="home" size={20} />;
}

export function HudRewindIcon() {
  return <Icon name="rotate-ccw" size={16} />;
}

export function HudFastForwardIcon() {
  return <MaskIcon src={rotateCwUrl} size={16} />;
}
