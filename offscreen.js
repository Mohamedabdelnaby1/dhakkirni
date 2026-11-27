import { createPlayer } from './player.js';

const player = createPlayer();
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.target !== 'player' || sender.id !== chrome.runtime.id) return false;
  if (message.type === 'stop') {
    player.stop();
    respond({ ok: true });
    return false;
  }
  if (message.type === 'play') {
    player.play(message.sound, message.volume, message.automatic)
      .then(played => respond({ ok: true, played }), () => respond({ ok: false }));
    return true;
  }
  return false;
});
