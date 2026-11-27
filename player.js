import { AUDIO } from './content.js';

export function createPlayer(onChange = () => {}) {
  const audio = new Audio();
  audio.preload = 'none';
  let kind = '';
  let isAdhan = false;
  let request = 0;
  function stop() {
    request++;
    audio.pause();
    if (audio.readyState) audio.currentTime = 0;
    kind = '';
    isAdhan = false;
    onChange('');
  }
  audio.addEventListener('ended', stop);
  return {
    async play(sound, volume, automatic = false) {
      if (!Object.hasOwn(AUDIO, sound)) return false;
      const nextIsAdhan = sound === 'adhan' || sound === 'fajr';
      if (automatic && isAdhan && !nextIsAdhan) return false;
      stop();
      const current = request;
      kind = sound;
      isAdhan = nextIsAdhan;
      audio.src = new URL(AUDIO[sound], import.meta.url).href;
      audio.volume = volume;
      try {
        await audio.play();
        if (request !== current) return false;
        onChange(kind);
        return true;
      } catch (error) {
        if (request !== current) return false;
        stop();
        throw error;
      }
    },
    stop,
    setVolume(volume) { audio.volume = volume; },
  };
}
