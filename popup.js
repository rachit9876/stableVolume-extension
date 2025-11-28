// Loudness Normalizer Pro v2.0 - Popup Interface
// Multi-tab support with enhanced graph rendering

// DOM Elements
const elements = {
  tabList: document.getElementById('tabList'),
  tabCount: document.getElementById('tabCount'),
  startBtn: document.getElementById('startBtn'),
  stopBtn: document.getElementById('stopBtn'),
  startAllBtn: document.getElementById('startAllBtn'),
  stopAllBtn: document.getElementById('stopAllBtn'),
  inputLUFS: document.getElementById('inputLUFS'),
  outputLUFS: document.getElementById('outputLUFS'),
  currentGain: document.getElementById('currentGain'),
  targetDisplay: document.getElementById('targetDisplay'),
  shortTermLUFS: document.getElementById('shortTermLUFS'),
  integratedLUFS: document.getElementById('integratedLUFS'),
  canvas: document.getElementById('graph'),
  statusBar: document.getElementById('statusBar'),
  settingsToggle: document.getElementById('settingsToggle'),
  settingsPanel: document.getElementById('settingsPanel'),
  // Settings inputs
  targetLUFS: document.getElementById('targetLUFS'),
  maxGain: document.getElementById('maxGain'),
  minGain: document.getElementById('minGain'),
  attackTime: document.getElementById('attackTime'),
  releaseTime: document.getElementById('releaseTime'),
  enableLimiter: document.getElementById('enableLimiter'),
  // Settings value displays
  targetLUFSValue: document.getElementById('targetLUFSValue'),
  maxGainValue: document.getElementById('maxGainValue'),
  minGainValue: document.getElementById('minGainValue'),
  attackTimeValue: document.getElementById('attackTimeValue'),
  releaseTimeValue: document.getElementById('releaseTimeValue')
};

const ctx = elements.canvas.getContext('2d');

// State
let state = {
  availableTabs: [],
  activeTabs: {},
  tabMetrics: {},
  selectedTabId: null,
  settings: {
    targetLUFS: -23,
    maxGain: 12,
    minGain: -20,
    attackTime: 0.05,
    releaseTime: 0.15,
    enableLimiter: true
  },
  graphStyle: 'line',
  pollInterval: null
};

// Graph configuration - optimized for high performance
const graphConfig = {
  maxHistory: 600, // Larger history for smoother graphs
  lufsMin: -60,
  lufsMax: 0,
  gainMin: -20,
  gainMax: 20,
  colors: {
    input: '#ff6b6b',
    output: '#4ecdc4',
    target: '#00d26a',
    gain: '#feca57',
    grid: 'rgba(255, 255, 255, 0.1)',
    gridMajor: 'rgba(255, 255, 255, 0.2)',
    background: '#16213e'
  }
};

// Polling rate for UI updates
const POLL_INTERVAL_MS = 16; // ~60 FPS for smooth UI

// Initialize
async function initialize() {
  try {
    // Load settings
    await loadSettings();
    
    // Load available tabs
    await refreshTabs();
    
    // Check active processing
    await checkActiveProcessing();
    
    // Start polling if any tabs active
    if (Object.keys(state.activeTabs).length > 0) {
      startPolling();
    }
    
    // Setup event listeners
    setupEventListeners();
    
    // Initial graph draw
    drawGraph();
    
    updateStatus('Ready');
  } catch (error) {
    console.error('Initialization error:', error);
    updateStatus('Error: ' + error.message, 'error');
  }
}

async function loadSettings() {
  try {
    const response = await chrome.runtime.sendMessage({
      target: 'background',
      action: 'getSettings'
    });
    
    if (response.success && response.settings) {
      state.settings = response.settings;
      updateSettingsUI();
    }
  } catch (error) {
    console.error('Error loading settings:', error);
  }
}

function updateSettingsUI() {
  elements.targetLUFS.value = state.settings.targetLUFS;
  elements.targetLUFSValue.textContent = `${state.settings.targetLUFS} LUFS`;
  elements.targetDisplay.textContent = state.settings.targetLUFS;
  
  elements.maxGain.value = state.settings.maxGain;
  elements.maxGainValue.textContent = `+${state.settings.maxGain} dB`;
  
  elements.minGain.value = state.settings.minGain;
  elements.minGainValue.textContent = `${state.settings.minGain} dB`;
  
  elements.attackTime.value = state.settings.attackTime;
  elements.attackTimeValue.textContent = `${Math.round(state.settings.attackTime * 1000)} ms`;
  
  elements.releaseTime.value = state.settings.releaseTime;
  elements.releaseTimeValue.textContent = `${Math.round(state.settings.releaseTime * 1000)} ms`;
  
  elements.enableLimiter.checked = state.settings.enableLimiter;
}

async function saveSettings() {
  try {
    await chrome.runtime.sendMessage({
      target: 'background',
      action: 'saveSettings',
      settings: state.settings
    });
  } catch (error) {
    console.error('Error saving settings:', error);
  }
}

async function refreshTabs() {
  try {
    const response = await chrome.runtime.sendMessage({
      target: 'background',
      action: 'getAvailableTabs'
    });
    
    if (response.success) {
      state.availableTabs = response.tabs;
      renderTabList();
    }
  } catch (error) {
    console.error('Error refreshing tabs:', error);
  }
}

async function checkActiveProcessing() {
  try {
    const response = await chrome.runtime.sendMessage({
      target: 'background',
      action: 'getActiveTabs'
    });
    
    if (response.success) {
      state.activeTabs = response.activeTabs || {};
      state.tabMetrics = response.tabMetrics || {};
      
      // Update tab count
      const activeCount = Object.keys(state.activeTabs).length;
      elements.tabCount.textContent = `${activeCount} active`;
      
      // Update buttons
      updateButtonStates();
      
      // If we have active tabs but no selected tab, select first active
      if (activeCount > 0 && !state.selectedTabId) {
        state.selectedTabId = parseInt(Object.keys(state.activeTabs)[0]);
      }
      
      renderTabList();
    }
  } catch (error) {
    console.error('Error checking active processing:', error);
  }
}

function renderTabList() {
  if (state.availableTabs.length === 0) {
    elements.tabList.innerHTML = '<div class="no-tabs">No tabs available</div>';
    return;
  }
  
  // Sort: active tabs first, then audible, then others
  const sortedTabs = [...state.availableTabs].sort((a, b) => {
    if (a.isActive !== b.isActive) return b.isActive ? 1 : -1;
    if (a.audible !== b.audible) return b.audible ? 1 : -1;
    return 0;
  });
  
  elements.tabList.innerHTML = sortedTabs.map(tab => {
    const isActive = state.activeTabs[tab.id];
    const isSelected = state.selectedTabId === tab.id;
    
    return `
      <div class="tab-item ${isSelected ? 'active' : ''}" data-tab-id="${tab.id}">
        <img class="tab-icon" src="${tab.favIconUrl || ''}" onerror="this.style.display='none'" alt="">
        <div class="tab-info">
          <div class="tab-title">${escapeHtml(tab.title || 'Untitled')}</div>
          <div class="tab-url">${escapeHtml(getDomain(tab.url))}</div>
        </div>
        <div class="tab-status ${isActive ? 'active' : tab.audible ? 'audible' : ''}"></div>
      </div>
    `;
  }).join('');
  
  // Add click handlers
  elements.tabList.querySelectorAll('.tab-item').forEach(item => {
    item.addEventListener('click', () => {
      const tabId = parseInt(item.dataset.tabId);
      selectTab(tabId);
    });
  });
  
  // Update active count
  const activeCount = Object.keys(state.activeTabs).length;
  elements.tabCount.textContent = `${activeCount} active`;
}

function selectTab(tabId) {
  state.selectedTabId = tabId;
  renderTabList();
  updateButtonStates();
  updateMetricsDisplay();
}

function updateButtonStates() {
  const selectedTab = state.selectedTabId;
  const isSelectedActive = selectedTab && state.activeTabs[selectedTab];
  const hasAnyActive = Object.keys(state.activeTabs).length > 0;
  const hasInactiveTabs = state.availableTabs.some(tab => !state.activeTabs[tab.id]);
  
  elements.startBtn.disabled = !selectedTab || isSelectedActive;
  elements.stopBtn.disabled = !isSelectedActive;
  elements.startAllBtn.disabled = !hasInactiveTabs;
  elements.stopAllBtn.disabled = !hasAnyActive;
}

function updateMetricsDisplay() {
  const tabId = state.selectedTabId;
  const metrics = tabId ? state.tabMetrics[tabId] : null;
  
  if (metrics) {
    elements.inputLUFS.textContent = formatLUFS(metrics.momentaryInput);
    elements.outputLUFS.textContent = formatLUFS(metrics.momentaryOutput);
    elements.currentGain.textContent = formatGain(metrics.currentGainDB);
    elements.shortTermLUFS.textContent = formatLUFS(metrics.shortTermInput);
    elements.integratedLUFS.textContent = formatLUFS(metrics.integratedInput);
  } else {
    elements.inputLUFS.textContent = '--';
    elements.outputLUFS.textContent = '--';
    elements.currentGain.textContent = '0.0';
    elements.shortTermLUFS.textContent = '--';
    elements.integratedLUFS.textContent = '--';
  }
}

function formatLUFS(value) {
  if (value === undefined || value === null || value <= -70) return '--';
  return value.toFixed(1);
}

function formatGain(value) {
  if (value === undefined || value === null) return '0.0';
  return (value >= 0 ? '+' : '') + value.toFixed(1);
}

async function startCapture() {
  if (!state.selectedTabId) return;
  
  elements.startBtn.disabled = true;
  updateStatus('Starting...', 'active');
  
  try {
    const response = await chrome.runtime.sendMessage({
      target: 'background',
      action: 'startCapture',
      tabId: state.selectedTabId,
      settings: state.settings
    });
    
    if (response.success) {
      state.activeTabs[state.selectedTabId] = true;
      updateStatus('Processing active', 'active');
      startPolling();
      await checkActiveProcessing();
    } else {
      throw new Error(response.error || 'Failed to start');
    }
  } catch (error) {
    console.error('Error starting capture:', error);
    updateStatus('Error: ' + error.message, 'error');
    elements.startBtn.disabled = false;
  }
}

async function stopCapture() {
  if (!state.selectedTabId) return;
  
  elements.stopBtn.disabled = true;
  updateStatus('Stopping...', 'active');
  
  try {
    const response = await chrome.runtime.sendMessage({
      target: 'background',
      action: 'stopCapture',
      tabId: state.selectedTabId
    });
    
    if (response.success) {
      delete state.activeTabs[state.selectedTabId];
      delete state.tabMetrics[state.selectedTabId];
      updateStatus('Stopped', '');
      
      if (Object.keys(state.activeTabs).length === 0) {
        stopPolling();
      }
      
      await checkActiveProcessing();
      updateMetricsDisplay();
      drawGraph();
    } else {
      throw new Error(response.error || 'Failed to stop');
    }
  } catch (error) {
    console.error('Error stopping capture:', error);
    updateStatus('Error: ' + error.message, 'error');
    elements.stopBtn.disabled = false;
  }
}

async function startAllCaptures() {
  elements.startAllBtn.disabled = true;
  updateStatus('Starting all tabs...', 'active');
  
  try {
    // Get all tabs that aren't already active
    const tabsToStart = state.availableTabs.filter(tab => !state.activeTabs[tab.id]);
    
    if (tabsToStart.length === 0) {
      updateStatus('No tabs to start', '');
      elements.startAllBtn.disabled = false;
      return;
    }
    
    let successCount = 0;
    let failCount = 0;
    let lastError = '';
    
    for (const tab of tabsToStart) {
      try {
        const response = await chrome.runtime.sendMessage({
          target: 'background',
          action: 'startCapture',
          tabId: tab.id,
          settings: state.settings
        });
        
        if (response.success) {
          state.activeTabs[tab.id] = true;
          successCount++;
        } else {
          failCount++;
          lastError = response.error || 'Unknown error';
        }
      } catch (e) {
        failCount++;
        lastError = e.message;
      }
      
      // Small delay between captures to avoid overwhelming the system
      await new Promise(r => setTimeout(r, 100));
    }
    
    if (successCount > 0) {
      startPolling();
    }
    
    await checkActiveProcessing();
    
    if (failCount === 0 && successCount > 0) {
      updateStatus(`Started ${successCount} tab(s)`, 'active');
    } else if (successCount > 0) {
      updateStatus(`Started ${successCount}, skipped ${failCount}`, 'active');
    } else {
      updateStatus(`Could not start: ${lastError}`, 'error');
    }
  } catch (error) {
    console.error('Error starting all captures:', error);
    updateStatus('Error: ' + error.message, 'error');
  }
  
  elements.startAllBtn.disabled = false;
  updateButtonStates();
}

async function stopAllCaptures() {
  elements.stopAllBtn.disabled = true;
  updateStatus('Stopping all...', 'active');
  
  try {
    const response = await chrome.runtime.sendMessage({
      target: 'background',
      action: 'stopAllCaptures'
    });
    
    if (response.success) {
      state.activeTabs = {};
      state.tabMetrics = {};
      stopPolling();
      updateStatus('All stopped', '');
      await checkActiveProcessing();
      updateMetricsDisplay();
      drawGraph();
    } else {
      throw new Error(response.error || 'Failed to stop all');
    }
  } catch (error) {
    console.error('Error stopping all captures:', error);
    updateStatus('Error: ' + error.message, 'error');
    elements.stopAllBtn.disabled = false;
  }
}

function startPolling() {
  if (state.pollInterval) return;
  // Use requestAnimationFrame for smoother updates when tab is visible
  state.pollInterval = setInterval(pollMetrics, POLL_INTERVAL_MS);
}

function stopPolling() {
  if (state.pollInterval) {
    clearInterval(state.pollInterval);
    state.pollInterval = null;
  }
}

async function pollMetrics() {
  try {
    const response = await chrome.runtime.sendMessage({
      target: 'background',
      action: 'getActiveTabs'
    });
    
    if (response.success) {
      state.activeTabs = response.activeTabs || {};
      state.tabMetrics = response.tabMetrics || {};
      
      updateMetricsDisplay();
      drawGraph();
      
      // Update tab count
      const activeCount = Object.keys(state.activeTabs).length;
      elements.tabCount.textContent = `${activeCount} active`;
      
      if (activeCount === 0) {
        stopPolling();
        updateStatus('Ready', '');
      }
    }
  } catch (error) {
    console.error('Error polling metrics:', error);
  }
}

function drawGraph() {
  const width = elements.canvas.width;
  const height = elements.canvas.height;
  
  // Clear canvas
  ctx.fillStyle = graphConfig.colors.background;
  ctx.fillRect(0, 0, width, height);
  
  // Draw grid
  drawGrid(width, height);
  
  // Get metrics for selected tab
  const tabId = state.selectedTabId;
  const metrics = tabId ? state.tabMetrics[tabId] : null;
  
  if (!metrics || !metrics.inputHistory || metrics.inputHistory.length < 2) {
    // Draw "No data" message
    ctx.fillStyle = 'rgba(255, 255, 255, 0.3)';
    ctx.font = '14px Segoe UI';
    ctx.textAlign = 'center';
    ctx.fillText('No audio data', width / 2, height / 2);
    return;
  }
  
  const inputHistory = metrics.inputHistory;
  const outputHistory = metrics.outputHistory;
  const gainHistory = metrics.gainHistory || [];
  
  switch (state.graphStyle) {
    case 'area':
      drawAreaGraph(inputHistory, outputHistory, gainHistory, width, height);
      break;
    case 'bars':
      drawBarGraph(inputHistory, outputHistory, gainHistory, width, height);
      break;
    default:
      drawLineGraph(inputHistory, outputHistory, gainHistory, width, height);
  }
  
  // Draw target line
  drawTargetLine(width, height);
  
  // Draw axis labels
  drawAxisLabels(width, height);
}

function drawGrid(width, height) {
  ctx.strokeStyle = graphConfig.colors.grid;
  ctx.lineWidth = 1;
  
  // Horizontal lines (LUFS)
  for (let lufs = 0; lufs >= graphConfig.lufsMin; lufs -= 10) {
    const y = lufsToY(lufs, height);
    ctx.strokeStyle = lufs % 20 === 0 ? graphConfig.colors.gridMajor : graphConfig.colors.grid;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(width, y);
    ctx.stroke();
  }
  
  // Vertical lines (time)
  const numLines = 10;
  for (let i = 0; i <= numLines; i++) {
    const x = (i / numLines) * width;
    ctx.strokeStyle = graphConfig.colors.grid;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, height);
    ctx.stroke();
  }
}

function drawTargetLine(width, height) {
  const y = lufsToY(state.settings.targetLUFS, height);
  
  ctx.strokeStyle = graphConfig.colors.target;
  ctx.lineWidth = 2;
  ctx.setLineDash([8, 4]);
  ctx.beginPath();
  ctx.moveTo(0, y);
  ctx.lineTo(width, y);
  ctx.stroke();
  ctx.setLineDash([]);
}

function drawLineGraph(inputHistory, outputHistory, gainHistory, width, height) {
  const maxLen = graphConfig.maxHistory;
  const inputLen = inputHistory.length;
  const outputLen = outputHistory.length;
  const gainLen = gainHistory.length;
  
  // Draw gain line (secondary axis) - use subsampling for very large datasets
  if (gainLen > 1) {
    ctx.strokeStyle = graphConfig.colors.gain;
    ctx.lineWidth = 1.5;
    ctx.globalAlpha = 0.6;
    ctx.beginPath();
    const step = Math.max(1, Math.floor(gainLen / 300)); // Subsample if too many points
    for (let i = 0; i < gainLen; i += step) {
      const x = (i / maxLen) * width;
      const y = gainToY(gainHistory[i], height);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  
  // Draw input line with optimized rendering
  if (inputLen > 1) {
    ctx.strokeStyle = graphConfig.colors.input;
    ctx.lineWidth = 2;
    ctx.beginPath();
    const step = Math.max(1, Math.floor(inputLen / 300));
    for (let i = 0; i < inputLen; i += step) {
      const x = (i / maxLen) * width;
      const y = lufsToY(inputHistory[i], height);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  
  // Draw output line with optimized rendering
  if (outputLen > 1) {
    ctx.strokeStyle = graphConfig.colors.output;
    ctx.lineWidth = 2;
    ctx.beginPath();
    const step = Math.max(1, Math.floor(outputLen / 300));
    for (let i = 0; i < outputLen; i += step) {
      const x = (i / maxLen) * width;
      const y = lufsToY(outputHistory[i], height);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
}

function drawAreaGraph(inputHistory, outputHistory, gainHistory, width, height) {
  const maxLen = graphConfig.maxHistory;
  
  // Draw input area
  ctx.fillStyle = hexToRgba(graphConfig.colors.input, 0.3);
  ctx.beginPath();
  ctx.moveTo(0, height);
  for (let i = 0; i < inputHistory.length; i++) {
    const x = (i / maxLen) * width;
    const y = lufsToY(inputHistory[i], height);
    ctx.lineTo(x, y);
  }
  ctx.lineTo((inputHistory.length / maxLen) * width, height);
  ctx.closePath();
  ctx.fill();
  
  // Draw output area
  ctx.fillStyle = hexToRgba(graphConfig.colors.output, 0.3);
  ctx.beginPath();
  ctx.moveTo(0, height);
  for (let i = 0; i < outputHistory.length; i++) {
    const x = (i / maxLen) * width;
    const y = lufsToY(outputHistory[i], height);
    ctx.lineTo(x, y);
  }
  ctx.lineTo((outputHistory.length / maxLen) * width, height);
  ctx.closePath();
  ctx.fill();
  
  // Draw lines on top
  drawLineGraph(inputHistory, outputHistory, gainHistory, width, height);
}

function drawBarGraph(inputHistory, outputHistory, gainHistory, width, height) {
  const maxLen = graphConfig.maxHistory;
  const barWidth = width / maxLen * 0.8;
  
  for (let i = 0; i < inputHistory.length; i++) {
    const x = (i / maxLen) * width;
    
    // Input bar
    const inputY = lufsToY(inputHistory[i], height);
    ctx.fillStyle = hexToRgba(graphConfig.colors.input, 0.5);
    ctx.fillRect(x, inputY, barWidth / 2, height - inputY);
    
    // Output bar
    const outputY = lufsToY(outputHistory[i], height);
    ctx.fillStyle = hexToRgba(graphConfig.colors.output, 0.5);
    ctx.fillRect(x + barWidth / 2, outputY, barWidth / 2, height - outputY);
  }
}

function drawAxisLabels(width, height) {
  ctx.fillStyle = 'rgba(255, 255, 255, 0.5)';
  ctx.font = '10px Consolas';
  ctx.textAlign = 'left';
  
  // LUFS labels
  for (let lufs = 0; lufs >= graphConfig.lufsMin; lufs -= 20) {
    const y = lufsToY(lufs, height);
    ctx.fillText(`${lufs}`, 4, y - 2);
  }
}

function lufsToY(lufs, height) {
  const range = graphConfig.lufsMax - graphConfig.lufsMin;
  return height - ((lufs - graphConfig.lufsMin) / range * height);
}

function gainToY(gain, height) {
  const range = graphConfig.gainMax - graphConfig.gainMin;
  return height - ((gain - graphConfig.gainMin) / range * height);
}

function hexToRgba(hex, alpha) {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function updateStatus(message, type = '') {
  elements.statusBar.textContent = message;
  elements.statusBar.className = 'status-bar' + (type ? ' ' + type : '');
}

function escapeHtml(text) {
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

function getDomain(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function setupEventListeners() {
  // Control buttons
  elements.startBtn.addEventListener('click', startCapture);
  elements.stopBtn.addEventListener('click', stopCapture);
  elements.startAllBtn.addEventListener('click', startAllCaptures);
  elements.stopAllBtn.addEventListener('click', stopAllCaptures);
  
  // Settings toggle
  elements.settingsToggle.addEventListener('click', () => {
    elements.settingsToggle.classList.toggle('open');
    elements.settingsPanel.classList.toggle('open');
  });
  
  // Graph style buttons
  document.querySelectorAll('.graph-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.graph-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.graphStyle = btn.dataset.style;
      drawGraph();
    });
  });
  
  // Settings inputs
  elements.targetLUFS.addEventListener('input', (e) => {
    state.settings.targetLUFS = parseInt(e.target.value);
    elements.targetLUFSValue.textContent = `${e.target.value} LUFS`;
    elements.targetDisplay.textContent = e.target.value;
    saveSettings();
    updateActiveTabSettings();
  });
  
  elements.maxGain.addEventListener('input', (e) => {
    state.settings.maxGain = parseInt(e.target.value);
    elements.maxGainValue.textContent = `+${e.target.value} dB`;
    saveSettings();
    updateActiveTabSettings();
  });
  
  elements.minGain.addEventListener('input', (e) => {
    state.settings.minGain = parseInt(e.target.value);
    elements.minGainValue.textContent = `${e.target.value} dB`;
    saveSettings();
    updateActiveTabSettings();
  });
  
  elements.attackTime.addEventListener('input', (e) => {
    state.settings.attackTime = parseFloat(e.target.value);
    elements.attackTimeValue.textContent = `${Math.round(e.target.value * 1000)} ms`;
    saveSettings();
    updateActiveTabSettings();
  });
  
  elements.releaseTime.addEventListener('input', (e) => {
    state.settings.releaseTime = parseFloat(e.target.value);
    elements.releaseTimeValue.textContent = `${Math.round(e.target.value * 1000)} ms`;
    saveSettings();
    updateActiveTabSettings();
  });
  
  elements.enableLimiter.addEventListener('change', (e) => {
    state.settings.enableLimiter = e.target.checked;
    saveSettings();
    updateActiveTabSettings();
  });
  
  // Refresh tabs button (click on tab count)
  elements.tabCount.addEventListener('click', refreshTabs);
}

async function updateActiveTabSettings() {
  if (!state.selectedTabId || !state.activeTabs[state.selectedTabId]) return;
  
  try {
    await chrome.runtime.sendMessage({
      target: 'background',
      action: 'updateSettings',
      tabId: state.selectedTabId,
      settings: state.settings
    });
  } catch (error) {
    console.error('Error updating settings:', error);
  }
}

// Cleanup on popup close
window.addEventListener('unload', () => {
  stopPolling();
});

// Initialize
initialize();
