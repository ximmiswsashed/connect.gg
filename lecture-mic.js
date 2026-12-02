class LectureMicrophone extends AudioWorkletProcessor {
  constructor() {
    super();
    this.block = new Int16Array(8000);
    this.used = 0;
    this.done = false;
    this.port.onmessage = () => {
      this.done = true;
      if (this.used) this.port.postMessage(this.block.slice(0, this.used));
      this.port.postMessage('end');
    };
  }
  process(inputs) {
    if (this.done) return false;
    for (const sample of inputs[0]?.[0] || []) {
      this.block[this.used++] = Math.max(-32768, Math.min(32767, Math.round(sample * 32768)));
      if (this.used === this.block.length) {
        this.port.postMessage(this.block, [this.block.buffer]);
        this.block = new Int16Array(8000);
        this.used = 0;
      }
    }
    return true;
  }
}
registerProcessor('lecture-microphone', LectureMicrophone);
