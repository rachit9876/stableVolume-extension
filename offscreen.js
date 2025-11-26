let audioContext = null;
let isProcessing = false;
let currentStream = null;

class KWeightFilter {
  constructor(audioContext) {
    this.highShelf = audioContext.createBiquadFilter();
    this.highShelf.type = 'highshelf';
    this.highShelf.frequency.value = 1681.97;
    this.highShelf.gain.value = 3.99;
    this.highShelf.Q.value = 0.7071;
    
    this.highPass = audioContext.createBiquadFilter();
    this.highPass.type = 'highpass';
    this.highPass.frequency.value = 38.13;
    this.highPass.Q.value = 0.5;
  }
  
  connect(destination) {
    this.highShelf.connect(this.highPass);
    this.highPass.connect(destination);
    return this.highShelf;
  }
}

class LUFSMeter {
  constructor(audioContext) {
    this.kFilter = new KWeightFilter(audioContext);
    this.analyser = audioContext.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0;
    this.kFilter.connect(this.analyser);
    this.buffer = new Float32Array(this.analyser.fftSize);
  }
  
  getInput() {
    return this.kFilter.highShelf;
  }
  
  getMomentaryLUFS() {
    this.analyser.getFloatTimeDomainData(this.buffer);
    let sum = 0;
    for (let i = 0; i < this.buffer.length; i++) {
      sum += this.buffer[i] * this.buffer[i];
    }
    const meanSquare = sum / this.buffer.length;
    if (meanSquare < 1e-10) return -70;
    return -0.691 + 10 * Math.log10(meanSquare);
  }
}

function startProcessing(stream) {
  if (isProcessing) return;
  if (!stream) return;
  
  currentStream = stream;
  audioContext = new AudioContext();
  
  const source = audioContext.createMediaStreamSource(stream);
  const gain = audioContext.createGain();
  const compressor = audioContext.createDynamicsCompressor();
  
  compressor.threshold.value = -6;
  compressor.knee.value = 0;
  compressor.ratio.value = 20;
  compressor.attack.value = 0.003;
  compressor.release.value = 0.25;
  
  const lufsMeter = new LUFSMeter(audioContext);
  const splitter = audioContext.createChannelSplitter(2);
  const merger = audioContext.createChannelMerger(2);
  
  source.connect(splitter);
  splitter.connect(lufsMeter.getInput(), 0);
  splitter.connect(merger, 0, 0);
  splitter.connect(merger, 1, 1);
  merger.connect(gain);
  gain.connect(compressor);
  compressor.connect(audioContext.destination);
  
  isProcessing = true;
  
  const targetLUFS = -23;
  let currentGain = 1.0;
  
  function updateGain() {
    if (!isProcessing) return;
    
    const measuredLUFS = lufsMeter.getMomentaryLUFS();
    if (measuredLUFS > -70) {
      const delta = targetLUFS - measuredLUFS;
      const targetGain = Math.pow(10, delta / 20);
      const clampedGain = Math.max(0.1, Math.min(10, targetGain));
      currentGain += (clampedGain - currentGain) * 0.1;
      gain.gain.setTargetAtTime(currentGain, audioContext.currentTime, 0.1);
    }
    requestAnimationFrame(updateGain);
  }
  
  updateGain();
}

function stopProcessing() {
  isProcessing = false;
  if (currentStream) {
    currentStream.getTracks().forEach(track => track.stop());
    currentStream = null;
  }
  if (audioContext) {
    audioContext.close();
    audioContext = null;
  }
}

chrome.runtime.onMessage.addListener((message) => {
  if (message.action === 'startProcessing') {
    startProcessing(message.stream);
  } else if (message.action === 'stopProcessing') {
    stopProcessing();
  }
});
