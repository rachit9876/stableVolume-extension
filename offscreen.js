// Offscreen document for audio processing - runs in background

let audioContext = null;
let currentStream = null;
let isActive = false;
let inputHistory = [];
let outputHistory = [];
const maxHistory = 100;

// LUFS measurement update interval
let updateInterval = null;

class KWeightFilter {
  constructor(ctx) {
    // High shelf filter for K-weighting
    this.highShelf = ctx.createBiquadFilter();
    this.highShelf.type = 'highshelf';
    this.highShelf.frequency.value = 1681.97;
    this.highShelf.gain.value = 3.99;
    // Note: Q is not used for shelf filters, but we set it for compatibility
    
    // High pass filter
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

  disconnect() {
    try {
      this.highShelf.disconnect();
      this.highPass.disconnect();
    } catch (e) {
      // Already disconnected
    }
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

  getInput() {
    return this.kFilter.highShelf;
  }

  getMomentaryLUFS() {
    this.analyser.getFloatTimeDomainData(this.buffer);
    let sum = 0;
    for (let i = 0; i < this.buffer.length; i++) {
      sum += this.buffer[i] * this.buffer[i];
    }
    const ms = sum / this.buffer.length;
    // ITU-R BS.1770 formula: -0.691 + 10 * log10(mean square)
    return ms < 1e-10 ? -70 : -0.691 + 10 * Math.log10(ms);
  }

  disconnect() {
    try {
      this.kFilter.disconnect();
      this.analyser.disconnect();
    } catch (e) {
      // Already disconnected
    }
  }
}

// Store audio nodes for cleanup
let audioNodes = {
  source: null,
  gain: null,
  compressor: null,
  inputMeter: null,
  outputMeter: null,
  splitter: null,
  merger: null
};

let currentGain = 1.0;

function startProcessing(streamId) {
  return new Promise(async (resolve, reject) => {
    try {
      // Get the media stream from the stream ID
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          mandatory: {
            chromeMediaSource: 'tab',
            chromeMediaSourceId: streamId
          }
        }
      });

      currentStream = stream;
      audioContext = new AudioContext();

      // Create audio nodes
      audioNodes.source = audioContext.createMediaStreamSource(stream);
      audioNodes.gain = audioContext.createGain();
      
      // Compressor for limiting
      audioNodes.compressor = audioContext.createDynamicsCompressor();
      audioNodes.compressor.threshold.value = -6;
      audioNodes.compressor.knee.value = 0;
      audioNodes.compressor.ratio.value = 20;
      audioNodes.compressor.attack.value = 0.003;
      audioNodes.compressor.release.value = 0.25;

      // LUFS meters (for measurement only, not in audio chain)
      audioNodes.inputMeter = new LUFSMeter(audioContext);
      audioNodes.outputMeter = new LUFSMeter(audioContext);

      // For stereo handling
      audioNodes.splitter = audioContext.createChannelSplitter(2);
      audioNodes.merger = audioContext.createChannelMerger(2);

      // Audio chain:
      // source -> splitter -> merger -> gain -> compressor -> destination
      //                  \-> inputMeter (measurement only)
      //                              gain -> outputMeter (measurement only)

      audioNodes.source.connect(audioNodes.splitter);
      audioNodes.splitter.connect(audioNodes.inputMeter.getInput(), 0);
      audioNodes.splitter.connect(audioNodes.merger, 0, 0);
      audioNodes.splitter.connect(audioNodes.merger, 1, 1);
      audioNodes.merger.connect(audioNodes.gain);
      
      // FIXED: Output meter is now only for measurement, not in audio chain
      audioNodes.gain.connect(audioNodes.outputMeter.getInput());
      audioNodes.gain.connect(audioNodes.compressor);
      audioNodes.compressor.connect(audioContext.destination);

      isActive = true;
      currentGain = 1.0;
      inputHistory = [];
      outputHistory = [];

      // Start the update loop using setInterval (works in offscreen)
      updateInterval = setInterval(updateAudio, 50); // ~20 FPS

      resolve({ success: true });
    } catch (error) {
      console.error('Error starting audio processing:', error);
      reject({ success: false, error: error.message });
    }
  });
}

function updateAudio() {
  if (!isActive || !audioNodes.inputMeter || !audioNodes.outputMeter) return;

  try {
    const inLUFS = audioNodes.inputMeter.getMomentaryLUFS();
    const outLUFS = audioNodes.outputMeter.getMomentaryLUFS();

    if (inLUFS > -70) {
      // Calculate target gain to reach -23 LUFS
      const targetGain = Math.pow(10, (-23 - inLUFS) / 20);
      const clamped = Math.max(0.1, Math.min(10, targetGain));
      
      // Smooth gain transition
      currentGain += (clamped - currentGain) * 0.1;
      audioNodes.gain.gain.setTargetAtTime(currentGain, audioContext.currentTime, 0.1);

      inputHistory.push(inLUFS);
      outputHistory.push(outLUFS);
      if (inputHistory.length > maxHistory) {
        inputHistory.shift();
        outputHistory.shift();
      }

      // Send current values to background script for storage
      chrome.runtime.sendMessage({
        target: 'background',
        action: 'updateMetrics',
        data: {
          currentInputLUFS: inLUFS,
          currentOutputLUFS: outLUFS,
          inputHistory: inputHistory.slice(-maxHistory),
          outputHistory: outputHistory.slice(-maxHistory)
        }
      }).catch(() => {}); // Ignore errors if no listener
    }
  } catch (error) {
    console.error('Error in audio update:', error);
  }
}

async function stopProcessing() {
  isActive = false;

  if (updateInterval) {
    clearInterval(updateInterval);
    updateInterval = null;
  }

  // Disconnect and cleanup audio nodes
  if (audioNodes.inputMeter) audioNodes.inputMeter.disconnect();
  if (audioNodes.outputMeter) audioNodes.outputMeter.disconnect();
  
  try {
    if (audioNodes.source) audioNodes.source.disconnect();
    if (audioNodes.gain) audioNodes.gain.disconnect();
    if (audioNodes.compressor) audioNodes.compressor.disconnect();
    if (audioNodes.splitter) audioNodes.splitter.disconnect();
    if (audioNodes.merger) audioNodes.merger.disconnect();
  } catch (e) {
    // Already disconnected
  }

  audioNodes = {
    source: null,
    gain: null,
    compressor: null,
    inputMeter: null,
    outputMeter: null,
    splitter: null,
    merger: null
  };

  if (currentStream) {
    currentStream.getTracks().forEach(t => t.stop());
    currentStream = null;
  }

  if (audioContext) {
    await audioContext.close();
    audioContext = null;
  }

  inputHistory = [];
  outputHistory = [];
  currentGain = 1.0;

  return { success: true };
}

function getStatus() {
  return {
    isActive,
    inputHistory: inputHistory.slice(-maxHistory),
    outputHistory: outputHistory.slice(-maxHistory)
  };
}

// Listen for messages from background script
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.target !== 'offscreen') return;

  switch (message.action) {
    case 'start':
      startProcessing(message.streamId)
        .then(result => sendResponse(result))
        .catch(error => sendResponse({ success: false, error: error.message }));
      return true; // Keep channel open for async response

    case 'stop':
      stopProcessing()
        .then(result => sendResponse(result))
        .catch(error => sendResponse({ success: false, error: error.message }));
      return true;

    case 'getStatus':
      sendResponse(getStatus());
      return false;

    default:
      sendResponse({ error: 'Unknown action' });
      return false;
  }
});

console.log('Offscreen document loaded');
