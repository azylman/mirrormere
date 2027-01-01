/**
 * Standard HUD icons used across VideoHUD transport and audio controls.
 */
import { Icon, MaskIcon } from '@azylman/aerial-ui/icon';
import rotateCwUrl from '../assets/icons/rotate-cw.svg';
import volumeMuteUrl from '../assets/icons/volume-mute.svg';

export function HudPlayIcon() {
  return <Icon name="play" size={22} />;
}

export function HudPauseIcon() {
  return <Icon name="pause" size={22} />;
}

export function HudMuteIcon() {
  return <MaskIcon src={volumeMuteUrl} size={22} />;
}

export function HudUnmuteIcon() {
  return <Icon name="volume-2" size={22} />;
}

export function HudPrevIcon() {
  return <Icon name="skip-back" size={20} />;
}

export function HudNextIcon() {
  return <Icon name="skip-forward" size={20} />;
}

export function HudBackIcon() {
  return <Icon name="chevron-left" size={20} />;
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
