import {AUDIO, audioViews} from './audio-ring.mjs';

class GameAudio extends AudioWorkletProcessor {
  constructor(options) { super(); Object.assign(this, audioViews(options.processorOptions.buffer)); this.started = false; }
  process(inputs, outputs) {
    const out = outputs[0], {control, samples} = this;
    if (!out?.length) return true;
    const n = out[0].length;
    for (const channel of out) channel.fill(0);
    const written = Atomics.load(control, AUDIO.WRITE) >>> 0;
    let read = Atomics.load(control, AUDIO.READ) >>> 0;
    if (!Atomics.load(control, AUDIO.ENABLED)) { Atomics.store(control, AUDIO.READ, written | 0); this.started = false; return true; }
    const available = (written - read) >>> 0;
    if (!this.started && available < sampleRate * 0.04) return true;
    this.started = true;
    const count = Math.min(n, available);
    let nonzero = 0;
    for (let i = 0; i < count; i++) {
      const at = ((read + i) % AUDIO.CAPACITY) * 2;
      out[0][i] = samples[at]; if (out[1]) out[1][i] = samples[at + 1];
      if (Math.abs(samples[at]) + Math.abs(samples[at + 1]) > 1e-5) nonzero++;
    }
    Atomics.store(control, AUDIO.READ, (read + count) | 0);
    Atomics.add(control, AUDIO.PLAYED, count); Atomics.add(control, AUDIO.NONZERO, nonzero);
    if (count < n) { Atomics.add(control, AUDIO.UNDERRUNS, 1); this.started = false; }
    return true;
  }
}
registerProcessor('sa-audio', GameAudio);
