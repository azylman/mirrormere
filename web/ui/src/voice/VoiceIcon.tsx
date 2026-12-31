import { Icon } from '@azylman/aerial-ui/icon';

export type VoiceIconKind = 'mic' | 'think' | 'sparkle';

export interface VoiceIconProps {
  kind: VoiceIconKind;
}

export function VoiceIcon({ kind }: VoiceIconProps) {
  switch (kind) {
    case 'mic':
      return <Icon name="mic" size={22} className="mm-voice-icon-svg" />;
    case 'think':
      return <Icon name="chat" size={22} className="mm-voice-icon-svg" />;
    case 'sparkle':
      return <Icon name="sparkle" size={22} className="mm-voice-icon-svg" />;
  }
}
