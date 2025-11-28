// Loudness Normalizer Pro v2.0 - Offscreen Audio Processing
// Supports multiple simultaneous tab captures with advanced LUFS metering
// Optimized for high-performance CPUs

// Store all active tab processors
const tabProcessors = new Map();

// Shared audio context for all tabs
let sharedAudioContext = null;

// Update interval for metrics (faster = more responsive)
let globalUpdateInterval = null;
const UPDATE_INTERVAL_MS = 16; // ~60 FPS for smooth updates
const SAMPLE_RATE = 96000; // High sample rate for better quality

// Enhanced K-Weight Filter for ITU-R BS.1770-4 compliance
class KWeightFilter {
  constructor(ctx) {
    // Stage 1: Pre-filter (high shelf boost at ~1.5kHz)
    this.highShelf = ctx.createBiquadFilter();
    this.highShelf.type = 'highshelf';
    this.highShelf.frequency.value = 1681.97;
    this.highShelf.gain.value = 3.99;
    
    // Stage 2: High-pass filter (removes DC and subsonic content)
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

  getInput() {
    return this.highShelf;
  }

  disconnect() {
    try {
      this.highShelf.disconnect();
      this.highPass.disconnect();
    } catch (e) {}
  }
}

// Enhanced LUFS Meter with short-term and integrated measurements
// Optimized for high-performance processing
class LUFSMeter {
  constructor(ctx, sampleRate = 96000) {
    this.ctx = ctx;
    this.sampleRate = sampleRate;
    this.kFilter = new KWeightFilter(ctx);
    
    // Larger FFT for better accuracy at high sample rates
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 8192; // Maximum for best accuracy
    this.analyser.smoothingTimeConstant = 0;
    
    this.kFilter.connect(this.analyser);
    this.buffer = new Float32Array(this.analyser.fftSize);
    
    // For integrated LUFS calculation - larger history for better accuracy
    this.blockHistory = [];
    this.maxBlocks = 600; // ~60 seconds at faster update rate
    
    // Short-term buffer (3 second window)
    this.shortTermBuffer = [];
    this.shortTermMaxBlocks = 180; // 3 seconds at ~60 FPS
  }

  getInput() {
    return this.kFilter.getInput();
  }

  // Get momentary LUFS (400ms window approximation)
  getMomentaryLUFS() {
    this.analyser.getFloatTimeDomainData(this.buffer);
    
    let sum = 0;
    for (let i = 0; i < this.buffer.length; i++) {
      sum += this.buffer[i] * this.buffer[i];
    }
    
    const ms = sum / this.buffer.length;
    
    // Store for integrated calculation
    if (ms > 1e-10) {
      this.blockHistory.push(ms);
      if (this.blockHistory.length > this.maxBlocks) {
        this.blockHistory.shift();
      }
      
      this.shortTermBuffer.push(ms);
      if (this.shortTermBuffer.length > this.shortTermMaxBlocks) {
        this.shortTermBuffer.shift();
      }
    }
    
    // ITU-R BS.1770 formula
    return ms < 1e-10 ? -70 : -0.691 + 10 * Math.log10(ms);
  }

  // Get short-term LUFS (3 second window)
  getShortTermLUFS() {
    if (this.shortTermBuffer.length === 0) return -70;
    
    const avgMs = this.shortTermBuffer.reduce((a, b) => a + b, 0) / this.shortTermBuffer.length;
    return avgMs < 1e-10 ? -70 : -0.691 + 10 * Math.log10(avgMs);
  }

  // Get integrated LUFS (gated, long-term average)
  getIntegratedLUFS() {
    if (this.blockHistory.length === 0) return -70;
    
    // Simple gating at -70 LUFS (absolute gate)
    const gatedBlocks = this.blockHistory.filter(ms => {
      const lufs = -0.691 + 10 * Math.log10(ms);
      return lufs > -70;
    });
    
    if (gatedBlocks.length === 0) return -70;
    
    // Relative gate at -10 LU below ungated average
    const ungatedAvg = gatedBlocks.reduce((a, b) => a + b, 0) / gatedBlocks.length;
    const ungatedLUFS = -0.691 + 10 * Math.log10(ungatedAvg);
    const relativeThreshold = ungatedLUFS - 10;
    
    const finalBlocks = gatedBlocks.filter(ms => {
      const lufs = -0.691 + 10 * Math.log10(ms);
      return lufs > relativeThreshold;
    });
    
    if (finalBlocks.length === 0) return -70;
    
    const finalAvg = finalBlocks.reduce((a, b) => a + b, 0) / finalBlocks.length;
    return -0.691 + 10 * Math.log10(finalAvg);
  }

  // Get loudness range (LRA)
  getLoudnessRange() {
    if (this.blockHistory.length < 10) return 0;
    
    const lufsValues = this.blockHistory
      .map(ms => -0.691 + 10 * Math.log10(ms))
      .filter(l => l > -70)
      .sort((a, b) => a - b);
    
    if (lufsValues.length < 10) return 0;
    
    const low = lufsValues[Math.floor(lufsValues.length * 0.1)];
    const high = lufsValues[Math.floor(lufsValues.length * 0.95)];
    
    return Math.max(0, high - low);
  }

  reset() {
    this.blockHistory = [];
    this.shortTermBuffer = [];
  }

  disconnect() {
    try {
      this.kFilter.disconnect();
      this.analyser.disconnect();
    } catch (e) {}
  }
}

// Advanced gain controller with ultra-fast smooth transitions
class GainController {
  constructor(gainNode, settings) {
    this.gainNode = gainNode;
    this.currentGain = 1.0;
    this.targetGain = 1.0;
    this.settings = settings;
    
    // Faster smoothing for responsive control
    this.smoothingFactor = 0.15; // Increased for faster response
    this.updateCoefficients();
  }

  updateCoefficients() {
    // Faster coefficients at 60 FPS update rate
    this.attackCoeff = Math.exp(-1 / (this.settings.attackTime * 60));
    this.releaseCoeff = Math.exp(-1 / (this.settings.releaseTime * 60));
  }

  updateSettings(settings) {
    this.settings = { ...this.settings, ...settings };
    this.updateCoefficients();
  }

  update(inputLUFS, audioContext) {
    if (inputLUFS <= -70) return this.currentGain;

    // Calculate required gain to reach target LUFS
    const targetLUFS = this.settings.targetLUFS;
    const requiredGainDB = targetLUFS - inputLUFS;
    
    // Clamp to min/max gain
    const clampedGainDB = Math.max(
      this.settings.minGain,
      Math.min(this.settings.maxGain, requiredGainDB)
    );
    
    this.targetGain = Math.pow(10, clampedGainDB / 20);

    // Apply attack/release smoothing
    const coeff = this.targetGain < this.currentGain ? this.attackCoeff : this.releaseCoeff;
    this.currentGain = coeff * this.currentGain + (1 - coeff) * this.targetGain;

    // Ultra-fast gain application with minimal latency
    this.gainNode.gain.setTargetAtTime(this.currentGain, audioContext.currentTime, 0.01);

    return this.currentGain;
  }

  reset() {
    this.currentGain = 1.0;
    this.targetGain = 1.0;
  }

  getGainDB() {
    return 20 * Math.log10(this.currentGain);
  }
}

// Tab Audio Processor - handles a single tab's audio
// Optimized for high-performance processing
class TabAudioProcessor {
  constructor(tabId, stream, tabInfo, settings, audioContext) {
    this.tabId = tabId;
    this.stream = stream;
    this.tabInfo = tabInfo;
    this.settings = settings;
    this.audioContext = audioContext;
    this.isActive = false;
    
    // Larger history for smoother graphs at 60 FPS
    this.inputHistory = [];
    this.outputHistory = [];
    this.gainHistory = [];
    this.maxHistory = 600; // 10 seconds at 60 FPS
    
    // Audio nodes
    this.nodes = {};
    
    // Meters
    this.inputMeter = null;
    this.outputMeter = null;
    
    // Gain controller
    this.gainController = null;
  }

  async start() {
    try {
      // Create source
      this.nodes.source = this.audioContext.createMediaStreamSource(this.stream);
      
      // Main gain node
      this.nodes.gain = this.audioContext.createGain();
      this.nodes.gain.gain.value = 1.0;
      
      // Limiter/Compressor
      this.nodes.compressor = this.audioContext.createDynamicsCompressor();
      this.nodes.compressor.threshold.value = -3;
      this.nodes.compressor.knee.value = 3;
      this.nodes.compressor.ratio.value = 20;
      this.nodes.compressor.attack.value = 0.001;
      this.nodes.compressor.release.value = 0.1;
      
      // Makeup gain after limiter
      this.nodes.makeupGain = this.audioContext.createGain();
      this.nodes.makeupGain.gain.value = 1.0;
      
      // Create LUFS meters
      this.inputMeter = new LUFSMeter(this.audioContext, this.audioContext.sampleRate);
      this.outputMeter = new LUFSMeter(this.audioContext, this.audioContext.sampleRate);
      
      // Create gain controller
      this.gainController = new GainController(this.nodes.gain, this.settings);
      
      // Connect audio chain
      // Source -> InputMeter (measurement)
      //        -> Gain -> Compressor -> MakeupGain -> OutputMeter (measurement)
      //                                            -> Destination
      
      this.nodes.source.connect(this.inputMeter.getInput());
      this.nodes.source.connect(this.nodes.gain);
      this.nodes.gain.connect(this.nodes.compressor);
      
      if (this.settings.enableLimiter) {
        this.nodes.compressor.connect(this.nodes.makeupGain);
      } else {
        this.nodes.gain.connect(this.nodes.makeupGain);
      }
      
      this.nodes.makeupGain.connect(this.outputMeter.getInput());
      this.nodes.makeupGain.connect(this.audioContext.destination);
      
      this.isActive = true;
      
      return { success: true };
    } catch (error) {
      console.error(`Error starting processor for tab ${this.tabId}:`, error);
      return { success: false, error: error.message };
    }
  }

  update() {
    if (!this.isActive || !this.inputMeter || !this.outputMeter) return null;

    try {
      const inputLUFS = this.inputMeter.getMomentaryLUFS();
      const outputLUFS = this.outputMeter.getMomentaryLUFS();
      
      // Update gain
      this.gainController.update(inputLUFS, this.audioContext);
      
      // Update history
      if (inputLUFS > -70) {
        this.inputHistory.push(inputLUFS);
        this.outputHistory.push(outputLUFS);
        this.gainHistory.push(this.gainController.getGainDB());
        
        if (this.inputHistory.length > this.maxHistory) {
          this.inputHistory.shift();
          this.outputHistory.shift();
          this.gainHistory.shift();
        }
      }
      
      return {
        momentaryInput: inputLUFS,
        momentaryOutput: outputLUFS,
        shortTermInput: this.inputMeter.getShortTermLUFS(),
        shortTermOutput: this.outputMeter.getShortTermLUFS(),
        integratedInput: this.inputMeter.getIntegratedLUFS(),
        integratedOutput: this.outputMeter.getIntegratedLUFS(),
        loudnessRange: this.inputMeter.getLoudnessRange(),
        currentGainDB: this.gainController.getGainDB(),
        inputHistory: this.inputHistory.slice(-this.maxHistory),
        outputHistory: this.outputHistory.slice(-this.maxHistory),
        gainHistory: this.gainHistory.slice(-this.maxHistory)
      };
    } catch (error) {
      console.error(`Error updating processor for tab ${this.tabId}:`, error);
      return null;
    }
  }

  updateSettings(settings) {
    this.settings = { ...this.settings, ...settings };
    if (this.gainController) {
      this.gainController.updateSettings(settings);
    }
    
    // Update limiter connection
    if (this.nodes.compressor && this.nodes.gain && this.nodes.makeupGain) {
      try {
        this.nodes.gain.disconnect();
        if (settings.enableLimiter) {
          this.nodes.gain.connect(this.nodes.compressor);
          this.nodes.compressor.connect(this.nodes.makeupGain);
        } else {
          this.nodes.gain.connect(this.nodes.makeupGain);
        }
      } catch (e) {}
    }
  }

  async stop() {
    this.isActive = false;
    
    // Disconnect all nodes
    try {
      if (this.inputMeter) this.inputMeter.disconnect();
      if (this.outputMeter) this.outputMeter.disconnect();
      if (this.nodes.source) this.nodes.source.disconnect();
      if (this.nodes.gain) this.nodes.gain.disconnect();
      if (this.nodes.compressor) this.nodes.compressor.disconnect();
      if (this.nodes.makeupGain) this.nodes.makeupGain.disconnect();
    } catch (e) {}
    
    // Stop stream tracks
    if (this.stream) {
      this.stream.getTracks().forEach(t => t.stop());
    }
    
    this.nodes = {};
    this.inputMeter = null;
    this.outputMeter = null;
    this.gainController = null;
    this.inputHistory = [];
    this.outputHistory = [];
    this.gainHistory = [];
    
    return { success: true };
  }

  getStatus() {
    return {
      tabId: this.tabId,
      tabInfo: this.tabInfo,
      isActive: this.isActive,
      settings: this.settings
    };
  }
}

// Global functions

async function getOrCreateAudioContext() {
  if (!sharedAudioContext || sharedAudioContext.state === 'closed') {
    // Use high sample rate for better quality on powerful CPUs
    sharedAudioContext = new AudioContext({ 
      sampleRate: SAMPLE_RATE,
      latencyHint: 'interactive' // Lowest latency
    });
  }
  
  if (sharedAudioContext.state === 'suspended') {
    await sharedAudioContext.resume();
  }
  
  return sharedAudioContext;
}

async function startTabProcessing(tabId, streamId, tabInfo, settings) {
  try {
    // Check if already processing this tab
    if (tabProcessors.has(tabId)) {
      return { success: false, error: 'Tab is already being processed' };
    }
    
    // Get media stream
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        mandatory: {
          chromeMediaSource: 'tab',
          chromeMediaSourceId: streamId
        }
      }
    });
    
    // Get or create audio context
    const audioContext = await getOrCreateAudioContext();
    
    // Create processor
    const processor = new TabAudioProcessor(tabId, stream, tabInfo, settings, audioContext);
    const result = await processor.start();
    
    if (result.success) {
      tabProcessors.set(tabId, processor);
      
      // Start global update interval if not running (60 FPS for smooth updates)
      if (!globalUpdateInterval) {
        globalUpdateInterval = setInterval(updateAllProcessors, UPDATE_INTERVAL_MS);
      }
    }
    
    return result;
  } catch (error) {
    console.error(`Error starting tab processing for ${tabId}:`, error);
    return { success: false, error: error.message };
  }
}

async function stopTabProcessing(tabId) {
  const processor = tabProcessors.get(tabId);
  if (!processor) {
    return { success: true };
  }
  
  await processor.stop();
  tabProcessors.delete(tabId);
  
  // Stop global update interval if no more processors
  if (tabProcessors.size === 0 && globalUpdateInterval) {
    clearInterval(globalUpdateInterval);
    globalUpdateInterval = null;
    
    // Close audio context
    if (sharedAudioContext) {
      await sharedAudioContext.close();
      sharedAudioContext = null;
    }
  }
  
  return { success: true };
}

async function stopAllProcessing() {
  for (const [tabId, processor] of tabProcessors) {
    await processor.stop();
  }
  tabProcessors.clear();
  
  if (globalUpdateInterval) {
    clearInterval(globalUpdateInterval);
    globalUpdateInterval = null;
  }
  
  if (sharedAudioContext) {
    await sharedAudioContext.close();
    sharedAudioContext = null;
  }
  
  return { success: true };
}

function updateAllProcessors() {
  for (const [tabId, processor] of tabProcessors) {
    const metrics = processor.update();
    if (metrics) {
      // Send metrics to background for storage
      chrome.runtime.sendMessage({
        target: 'background',
        action: 'updateMetrics',
        tabId: tabId,
        metrics: metrics
      }).catch(() => {});
    }
  }
}

function getGlobalStatus() {
  const activeTabs = {};
  
  for (const [tabId, processor] of tabProcessors) {
    activeTabs[tabId] = processor.getStatus();
  }
  
  return {
    isActive: tabProcessors.size > 0,
    activeTabs: activeTabs,
    tabCount: tabProcessors.size
  };
}

function updateTabSettings(tabId, settings) {
  const processor = tabProcessors.get(tabId);
  if (processor) {
    processor.updateSettings(settings);
    return { success: true };
  }
  return { success: false, error: 'Tab not found' };
}

// Message listener
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.target !== 'offscreen') return;

  switch (message.action) {
    case 'startTab':
      startTabProcessing(message.tabId, message.streamId, message.tabInfo, message.settings)
        .then(result => sendResponse(result))
        .catch(error => sendResponse({ success: false, error: error.message }));
      return true;

    case 'stopTab':
      stopTabProcessing(message.tabId)
        .then(result => sendResponse(result))
        .catch(error => sendResponse({ success: false, error: error.message }));
      return true;

    case 'stopAll':
      stopAllProcessing()
        .then(result => sendResponse(result))
        .catch(error => sendResponse({ success: false, error: error.message }));
      return true;

    case 'getStatus':
      sendResponse(getGlobalStatus());
      return false;

    case 'updateSettings':
      sendResponse(updateTabSettings(message.tabId, message.settings));
      return false;

    // Legacy support for v1.x
    case 'start':
      startTabProcessing(0, message.streamId, { title: 'Legacy Tab' }, {
        targetLUFS: -23,
        maxGain: 12,
        minGain: -20,
        attackTime: 0.05,
        releaseTime: 0.15,
        enableLimiter: true
      })
        .then(result => sendResponse(result))
        .catch(error => sendResponse({ success: false, error: error.message }));
      return true;

    case 'stop':
      stopAllProcessing()
        .then(result => sendResponse(result))
        .catch(error => sendResponse({ success: false, error: error.message }));
      return true;

    default:
      sendResponse({ error: 'Unknown action' });
      return false;
  }
});

console.log('Loudness Normalizer Pro v2.0 - Offscreen document loaded');
