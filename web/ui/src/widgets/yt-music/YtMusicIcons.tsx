import { MaskIcon } from '@azylman/aerial-ui/icon';
import pauseUrl from '../../assets/icons/pause.svg';
import playUrl from '../../assets/icons/play.svg';
import skipNextUrl from '../../assets/icons/skip-next.svg';
import skipPrevUrl from '../../assets/icons/skip-prev.svg';
import stopUrl from '../../assets/icons/stop.svg';
import volumeUrl from '../../assets/icons/volume.svg';

export function YtMusicSpeakerIcon() {
  return <MaskIcon src={volumeUrl} size={16} className="mr-1 align-middle" />;
}

export function YtMusicPrevIcon() {
  return <MaskIcon src={skipPrevUrl} size={16} />;
}

export function YtMusicPlayIcon() {
  return <MaskIcon src={playUrl} size={18} />;
}

export function YtMusicPauseIcon() {
  return <MaskIcon src={pauseUrl} size={18} />;
}

export function YtMusicNextIcon() {
  return <MaskIcon src={skipNextUrl} size={16} />;
}

export function YtMusicStopIcon() {
  return <MaskIcon src={stopUrl} size={16} />;
}
