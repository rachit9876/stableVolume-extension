const startBtn = document.getElementById('startBtn');
const stopBtn = document.getElementById('stopBtn');
const status = document.getElementById('status');
const canvas = document.getElementById('graph');
const ctx = canvas.getContext('2d');
const inputLUFS = document.getElementById('inputLUFS');
const outputLUFS = document.getElementById('outputLUFS');

let isActive = false;
let inputHistory = [];
let outputHistory = [];
const maxHistory = 100;

// Poll storage for updates from offscreen document
let pollInterval = null;

function updateStatus(active, message = null) {
  isActive = active;
  if (message) {
    status.textContent = message;
  } else {
    status.textContent = isActive ? 'Active - Normalizing to -23 LUFS' : 'Inactive';
  }
  status.className = isActive ? 'active' : 'inactive';
  startBtn.disabled = isActive;
  stopBtn.disabled = !isActive;
}

function drawGraph() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);

  ctx.fillStyle = '#f0f0f0';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // Grid lines
  ctx.strokeStyle = '#ddd';
  ctx.lineWidth = 1;
  for (let i = -70; i <= 0; i += 10) {
    const y = ((i + 70) / 70) * canvas.height;
    ctx.beginPath();
    ctx.moveTo(0, canvas.height - y);
    ctx.lineTo(canvas.width, canvas.height - y);
    ctx.stroke();
  }

  // Target line at -23 LUFS
  const targetY = ((-23 + 70) / 70) * canvas.height;
  ctx.strokeStyle = '#4CAF50';
  ctx.lineWidth = 2;
  ctx.setLineDash([5, 5]);
  ctx.beginPath();
  ctx.moveTo(0, canvas.height - targetY);
  ctx.lineTo(canvas.width, canvas.height - targetY);
  ctx.stroke();
  ctx.setLineDash([]);

  // Input history line (orange)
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

  // Output history line (blue)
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

  // Labels
  ctx.fillStyle = '#666';
  ctx.font = '10px Arial';
  ctx.fillText('0 LUFS', 5, 15);
  ctx.fillText('-23 LUFS (Target)', 5, canvas.height - targetY - 5);
  ctx.fillText('-70 LUFS', 5, canvas.height - 5);
}

async function pollStorageForUpdates() {
  try {
    const data = await chrome.storage.local.get([
      'isActive',
      'currentInputLUFS',
      'currentOutputLUFS',
      'inputHistory',
      'outputHistory'
    ]);

    if (data.isActive) {
      updateStatus(true);

      if (data.currentInputLUFS !== null && data.currentInputLUFS !== undefined) {
        inputLUFS.textContent = data.currentInputLUFS.toFixed(1);
      }
      if (data.currentOutputLUFS !== null && data.currentOutputLUFS !== undefined) {
        outputLUFS.textContent = data.currentOutputLUFS.toFixed(1);
      }

      if (data.inputHistory && data.inputHistory.length > 0) {
        inputHistory = data.inputHistory;
      }
      if (data.outputHistory && data.outputHistory.length > 0) {
        outputHistory = data.outputHistory;
      }

      drawGraph();
    } else if (isActive && !data.isActive) {
      // Processing stopped externally
      updateStatus(false);
      inputLUFS.textContent = '--';
      outputLUFS.textContent = '--';
      inputHistory = [];
      outputHistory = [];
      drawGraph();
    }
  } catch (error) {
    console.error('Error polling storage:', error);
  }
}

function startPolling() {
  if (pollInterval) clearInterval(pollInterval);
  pollInterval = setInterval(pollStorageForUpdates, 100); // 10 FPS update
}

function stopPolling() {
  if (pollInterval) {
    clearInterval(pollInterval);
    pollInterval = null;
  }
}

startBtn.addEventListener('click', async () => {
  if (isActive) return;

  updateStatus(false, 'Starting...');
  startBtn.disabled = true;

  try {
    // Get the current active tab
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

    if (!tab || !tab.id) {
      throw new Error('No active tab found');
    }

    // Send message to background script to start capture
    const response = await chrome.runtime.sendMessage({
      target: 'background',
      action: 'startCapture',
      tabId: tab.id
    });

    if (response.success) {
      updateStatus(true);
      startPolling();
    } else {
      throw new Error(response.error || 'Failed to start capture');
    }
  } catch (error) {
    console.error('Error starting normalization:', error);
    updateStatus(false, 'Error: ' + error.message);
    startBtn.disabled = false;
  }
});

stopBtn.addEventListener('click', async () => {
  if (!isActive) return;

  updateStatus(true, 'Stopping...');
  stopBtn.disabled = true;

  try {
    // Send message to background script to stop capture
    const response = await chrome.runtime.sendMessage({
      target: 'background',
      action: 'stopCapture'
    });

    if (response.success) {
      stopPolling();
      updateStatus(false);
      inputLUFS.textContent = '--';
      outputLUFS.textContent = '--';
      inputHistory = [];
      outputHistory = [];
      drawGraph();
    } else {
      throw new Error(response.error || 'Failed to stop capture');
    }
  } catch (error) {
    console.error('Error stopping normalization:', error);
    updateStatus(false, 'Error: ' + error.message);
    stopBtn.disabled = false;
  }
});

// Initialize on popup open
async function initialize() {
  try {
    // Check if already active
    const data = await chrome.storage.local.get(['isActive', 'inputHistory', 'outputHistory']);

    if (data.isActive) {
      inputHistory = data.inputHistory || [];
      outputHistory = data.outputHistory || [];
      updateStatus(true);
      startPolling();
    } else {
      updateStatus(false);
    }

    drawGraph();
  } catch (error) {
    console.error('Error initializing popup:', error);
    updateStatus(false);
    drawGraph();
  }
}

// Cleanup on popup close
window.addEventListener('unload', () => {
  stopPolling();
});

initialize();
