const context = new AudioContext();
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.type !== "tone") return;
  const timeout = new Promise(resolve => setTimeout(() => resolve(false), 1500));
  Promise.race([context.resume().then(() => context.state === "running"), timeout]).then(running => {
    if (!running) return reply(false);
    const notes = message.success ? [523, 659, 784, 1047] : [330, 220];
    notes.forEach((frequency, i) => {
      const tone = context.createOscillator();
      const volume = context.createGain();
      const start = context.currentTime + i * 0.18;
      tone.frequency.value = frequency;
      volume.gain.setValueAtTime(0, start);
      volume.gain.linearRampToValueAtTime(0.28, start + 0.012);
      volume.gain.setValueAtTime(0.22, start + 0.1);
      volume.gain.exponentialRampToValueAtTime(0.0001, start + 0.7);
      tone.connect(volume).connect(context.destination);
      tone.start(start);
      tone.stop(start + 0.72);
    });
    reply(true);
  }).catch(() => reply(false));
  return true;
});
