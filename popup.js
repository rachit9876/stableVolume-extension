const startBtn = document.getElementById('startBtn');
const stopBtn = document.getElementById('stopBtn');
const status = document.getElementById('status');
const canvas = document.getElementById('graph');
const ctx = canvas.getContext('2d');
const inputLUFS = document.getElementById('inputLUFS');
const outputLUFS = document.getElementById('outputLUFS');

let audioContext = null;
let currentStream = null;
let isActive = false;
let inputHistory = [];
let outputHistory = [];
const maxHistory = 100;

let keepAlivePort = null;

class KWeightFilter {
  constructor(ctx) {
    this.highShelf = ctx.createBiquadFilter();
    this.highShelf.type = 'highshelf';
    this.highShelf.frequency.value = 1681.97;
    this.highShelf.gain.value = 3.99;
    this.highShelf.Q.value = 0.7071;
    this.highPass = ctx.createBiquadFilter();
    this.highPass.type = 'highpass';
    this.highPass.frequency.value = 38.13;
    this.highPass.Q.value = 0.5;
  }
  connect(dest) {
    this.highShelf.connect(this.highPass);
    this.highPass.connect(dest);
    return this.highShelf;
  }
}

class LUFSMeter {
  constructor(ctx) {
    this.kFilter = new KWeightFilter(ctx);
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.analyser.smoothingTimeConstant = 0;
    this.kFilter.connect(this.analyser);
    this.buffer = new Float32Array(this.analyser.fftSize);
  }
  getInput() { return this.kFilter.highShelf; }
  getMomentaryLUFS() {
    this.analyser.getFloatTimeDomainData(this.buffer);
    let sum = 0;
    for (let i = 0; i < this.buffer.length; i++) sum += this.buffer[i] * this.buffer[i];
    const ms = sum / this.buffer.length;
    return ms < 1e-10 ? -70 : -0.691 + 10 * Math.log10(ms);
  }
}

function updateStatus() {
  status.textContent = isActive ? 'Active - Normalizing to -23 LUFS' : 'Inactive';
  status.className = isActive ? 'active' : 'inactive';
}

function drawGraph() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  
  ctx.fillStyle = '#f0f0f0';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  
  ctx.strokeStyle = '#ddd';
  ctx.lineWidth = 1;
  for (let i = -70; i <= 0; i += 10) {
    const y = ((i + 70) / 70) * canvas.height;
    ctx.beginPath();
    ctx.moveTo(0, canvas.height - y);
    ctx.lineTo(canvas.width, canvas.height - y);
    ctx.stroke();
  }
  
  const targetY = ((-23 + 70) / 70) * canvas.height;
  ctx.strokeStyle = '#4CAF50';
  ctx.lineWidth = 2;
  ctx.setLineDash([5, 5]);
  ctx.beginPath();
  ctx.moveTo(0, canvas.height - targetY);
  ctx.lineTo(canvas.width, canvas.height - targetY);
  ctx.stroke();
  ctx.setLineDash([]);
  
  if (inputHistory.length > 1) {
    ctx.strokeStyle = '#ff5722';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i < inputHistory.length; i++) {
      const x = (i / maxHistory) * canvas.width;
      const y = ((inputHistory[i] + 70) / 70) * canvas.height;
      if (i === 0) ctx.moveTo(x, canvas.height - y);
      else ctx.lineTo(x, canvas.height - y);
    }
    ctx.stroke();
  }
  
  if (outputHistory.length > 1) {
    ctx.strokeStyle = '#2196F3';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (let i = 0; i < outputHistory.length; i++) {
      const x = (i / maxHistory) * canvas.width;
      const y = ((outputHistory[i] + 70) / 70) * canvas.height;
      if (i === 0) ctx.moveTo(x, canvas.height - y);
      else ctx.lineTo(x, canvas.height - y);
    }
    ctx.stroke();
  }
  
  ctx.fillStyle = '#666';
  ctx.font = '10px Arial';
  ctx.fillText('0 LUFS', 5, 15);
  ctx.fillText('-23 LUFS (Target)', 5, canvas.height - targetY - 5);
  ctx.fillText('-70 LUFS', 5, canvas.height - 5);
}

startBtn.addEventListener('click', () => {
  if (isActive) return;
  
  keepAlivePort = chrome.runtime.connect({ name: 'keepAlive' });
  
  chrome.tabCapture.capture({ audio: true }, (stream) => {
    if (chrome.runtime.lastError) {
      alert('Error: ' + chrome.runtime.lastError.message);
      return;
    }
    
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
    
    const inputMeter = new LUFSMeter(audioContext);
    const outputMeter = new LUFSMeter(audioContext);
    const splitter = audioContext.createChannelSplitter(2);
    const merger = audioContext.createChannelMerger(2);
    
    source.connect(splitter);
    splitter.connect(inputMeter.getInput(), 0);
    splitter.connect(merger, 0, 0);
    splitter.connect(merger, 1, 1);
    merger.connect(gain);
    gain.connect(outputMeter.getInput());
    outputMeter.kFilter.connect(compressor);
    compressor.connect(audioContext.destination);
    
    isActive = true;
    updateStatus();
    
    let currentGain = 1.0;
    function update() {
      if (!isActive) return;
      
      const inLUFS = inputMeter.getMomentaryLUFS();
      const outLUFS = outputMeter.getMomentaryLUFS();
      
      if (inLUFS > -70) {
        const targetGain = Math.pow(10, (-23 - inLUFS) / 20);
        const clamped = Math.max(0.1, Math.min(10, targetGain));
        currentGain += (clamped - currentGain) * 0.1;
        gain.gain.setTargetAtTime(currentGain, audioContext.currentTime, 0.1);
        
        inputHistory.push(inLUFS);
        outputHistory.push(outLUFS);
        if (inputHistory.length > maxHistory) {
          inputHistory.shift();
          outputHistory.shift();
        }
        
        inputLUFS.textContent = inLUFS.toFixed(1);
        outputLUFS.textContent = outLUFS.toFixed(1);
        drawGraph();
      }
      
      requestAnimationFrame(update);
    }
    update();
  });
});

stopBtn.addEventListener('click', () => {
  isActive = false;
  if (currentStream) {
    currentStream.getTracks().forEach(t => t.stop());
    currentStream = null;
  }
  if (audioContext) {
    audioContext.close();
    audioContext = null;
  }
  if (keepAlivePort) {
    keepAlivePort.disconnect();
    keepAlivePort = null;
  }
  inputHistory = [];
  outputHistory = [];
  inputLUFS.textContent = '--';
  outputLUFS.textContent = '--';
  drawGraph();
  updateStatus();
});

updateStatus();
drawGraph();
