let audioContext = null;
let sourceNode = null;
let gainNode = null;
let compressorNode = null;
let analyserNode = null;
let isNormalizing = false;
let currentStream = null;

// K-weighting filter coefficients for ITU BS.1770
class KWeightFilter {
  constructor(audioContext) {
    this.ctx = audioContext;
    const sr = audioContext.sampleRate;
    
    // Stage 1: High-shelf filter
    this.highShelf = audioContext.createBiquadFilter();
    this.highShelf.type = 'highshelf';
    this.highShelf.frequency.value = 1681.97;
    this.highShelf.gain.value = 3.99;
    this.highShelf.Q.value = 0.7071;
    
    // Stage 2: High-pass filter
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

// LUFS calculator
class LUFSMeter {
  constructor(audioContext) {
    this.ctx = audioContext;
    this.kFilter = new KWeightFilter(audioContext);
    this.analyser = audioContext.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0;
    
    this.kFilter.connect(this.analyser);
    this.buffer = new Float32Array(this.analyser.fftSize);
    this.sumSquares = 0;
    this.sampleCount = 0;
    this.gateThreshold = -70; // Absolute gate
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
    
    const lufs = -0.691 + 10 * Math.log10(meanSquare);
    return lufs;
  }
}

function startNormalization(stream) {
  if (isNormalizing) return;
  
  audioContext = new AudioContext();
  currentStream = stream;
  
  sourceNode = audioContext.createMediaStreamSource(stream);
  gainNode = audioContext.createGain();
  compressorNode = audioContext.createDynamicsCompressor();
  
  // Compressor settings for limiting
  compressorNode.threshold.value = -6;
  compressorNode.knee.value = 0;
  compressorNode.ratio.value = 20;
  compressorNode.attack.value = 0.003;
  compressorNode.release.value = 0.25;
  
  const lufsMeter = new LUFSMeter(audioContext);
  const splitter = audioContext.createChannelSplitter(2);
  const merger = audioContext.createChannelMerger(2);
  
  // Signal chain
  sourceNode.connect(splitter);
  splitter.connect(lufsMeter.getInput(), 0);
  splitter.connect(merger, 0, 0);
  splitter.connect(merger, 1, 1);
  
  merger.connect(gainNode);
  gainNode.connect(compressorNode);
  compressorNode.connect(audioContext.destination);
  
  isNormalizing = true;
  
  const targetLUFS = -23;
  const smoothingFactor = 0.1;
  let currentGain = 1.0;
  
  function updateGain() {
    if (!isNormalizing) return;
    
    const measuredLUFS = lufsMeter.getMomentaryLUFS();
    
    if (measuredLUFS > -70) {
      const delta = targetLUFS - measuredLUFS;
      const targetGain = Math.pow(10, delta / 20);
      const clampedGain = Math.max(0.1, Math.min(10, targetGain));
      
      currentGain += (clampedGain - currentGain) * smoothingFactor;
      gainNode.gain.setTargetAtTime(currentGain, audioContext.currentTime, 0.1);
    }
    
    requestAnimationFrame(updateGain);
  }
  
  updateGain();
}

function stopNormalization() {
  isNormalizing = false;
  
  if (currentStream) {
    currentStream.getTracks().forEach(track => track.stop());
    currentStream = null;
  }
  
  if (sourceNode) {
    sourceNode.disconnect();
    sourceNode = null;
  }
  if (gainNode) {
    gainNode.disconnect();
    gainNode = null;
  }
  if (compressorNode) {
    compressorNode.disconnect();
    compressorNode = null;
  }
  if (audioContext) {
    audioContext.close();
    audioContext = null;
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'startNormalization') {
    startNormalization(message.stream);
    sendResponse({ success: true });
  } else if (message.action === 'stopNormalization') {
    stopNormalization();
    sendResponse({ success: true });
  } else if (message.action === 'getStatus') {
    sendResponse({ isActive: isNormalizing });
  }
});
