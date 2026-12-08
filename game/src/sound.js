// Starfruit Derby — synthesised sound effects, no audio files.
// One clear job: every whistle, kick and crowd cue the match makes.
export function createSound() {
  let soundOn = true, audio = null;

  function beep(freq, dur, type = 'sine', gain = 0.08, slide = 0) {
    if (!soundOn) return;
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      const t = audio.currentTime;
      const osc = audio.createOscillator(), g = audio.createGain();
      osc.type = type; osc.frequency.setValueAtTime(freq, t);
      if (slide) osc.frequency.exponentialRampToValueAtTime(Math.max(40, freq + slide), t + dur);
      g.gain.setValueAtTime(gain, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(g).connect(audio.destination);
      osc.start(t); osc.stop(t + dur);
    } catch { /* audio is optional */ }
  }

  return {
    get on() { return soundOn; },
    toggle() { soundOn = !soundOn; return soundOn; },
    kick: () => beep(150, 0.09, 'triangle', 0.12, -80),
    pass: () => beep(220, 0.07, 'triangle', 0.07, -60),
    tackle: () => beep(95, 0.13, 'square', 0.05, -30),
    whistle: (n = 1) => { for (let i = 0; i < n; i++) setTimeout(() => beep(2350, 0.22, 'square', 0.035), i * 280); },
    goal: () => { [523, 659, 784, 1046].forEach((f, i) => setTimeout(() => beep(f, 0.32, 'triangle', 0.11), i * 110)); },
    post: () => beep(880, 0.28, 'sine', 0.1, -120),
    save: () => beep(660, 0.18, 'triangle', 0.09, 240),
  };
}
