import { Icon, MaskIcon } from '@azylman/aerial-ui/icon';
import stopUrl from '../../assets/icons/stop.svg';

export function YtMusicSpeakerIcon() {
  return <Icon name="volume-2" size={16} className="mr-1 align-middle" />;
}

export function YtMusicPrevIcon() {
  return <Icon name="skip-back" size={16} />;
}

export function YtMusicPlayIcon() {
  return <Icon name="play" size={18} />;
}

export function YtMusicPauseIcon() {
  return <Icon name="pause" size={18} />;
}

export function YtMusicNextIcon() {
  return <Icon name="skip-forward" size={16} />;
}

export function YtMusicStopIcon() {
  return <MaskIcon src={stopUrl} size={16} />;
}
