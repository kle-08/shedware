// Short 8-bit sounds. Nothing is asked for while the game is muted.
const blip = (freq, duration, volume, at = 0, wave = "square") => ({ wave, freq, duration, volume, at, attack: 0.002, release: 0.03 });

const SOUNDS = {
  jump: [blip([300, 640], 0.1, 0.16)],
  duck: [blip([240, 150], 0.06, 0.1)],
  point: [blip(880, 0.07, 0.14), blip(1320, 0.14, 0.14, 0.08)],
  start: [blip(440, 0.05, 0.12), blip(660, 0.05, 0.12, 0.06)],
  pause: [blip(330, 0.06, 0.1), blip(220, 0.08, 0.1, 0.07)],
  die: [
    { wave: "noise", duration: 0.18, filter: 1400, volume: 0.3 },
    blip([420, 70], 0.42, 0.18, 0.03),
    blip(98, 0.16, 0.16, 0.48),
  ],
  best: [523, 659, 784, 1047].map((f, i) => blip(f, i === 3 ? 0.2 : 0.07, 0.13, 0.75 + i * 0.08)),
};

export const makeSound = (env, muted) => ({
  muted,
  play(name) {
    if (!this.muted) env.sound.play(SOUNDS[name]);
  },
  toggle() {
    this.muted = !this.muted;
    if (this.muted) env.sound.stop();
    else this.play("start");
    return this.muted;
  },
});
