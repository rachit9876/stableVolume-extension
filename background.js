// Offscreen document management
let creatingOffscreen = null;

async function setupOffscreenDocument() {
  const existingContexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT']
  });

  if (existingContexts.length > 0) {
    return; // Already exists
  }

  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }

  creatingOffscreen = chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['USER_MEDIA'],
    justification: 'Audio processing for loudness normalization'
  });

  await creatingOffscreen;
  creatingOffscreen = null;
}

async function closeOffscreenDocument() {
  const existingContexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT']
  });

  if (existingContexts.length > 0) {
    await chrome.offscreen.closeDocument();
  }
}

// Handle messages from popup and offscreen
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.target === 'background') {
    handleBackgroundMessage(message, sendResponse);
    return true; // Keep channel open for async response
  }
});

async function handleBackgroundMessage(message, sendResponse) {
  try {
    switch (message.action) {
      case 'startCapture':
        await startCapture(message.tabId, sendResponse);
        break;

      case 'stopCapture':
        await stopCapture(sendResponse);
        break;

      case 'getStatus':
        await getStatus(sendResponse);
        break;

      case 'updateMetrics':
        // Store metrics from offscreen document
        await chrome.storage.local.set({
          isActive: true,
          currentInputLUFS: message.data.currentInputLUFS,
          currentOutputLUFS: message.data.currentOutputLUFS,
          inputHistory: message.data.inputHistory,
          outputHistory: message.data.outputHistory
        });
        sendResponse({ success: true });
        break;

      default:
        sendResponse({ error: 'Unknown action' });
    }
  } catch (error) {
    console.error('Background message handler error:', error);
    sendResponse({ success: false, error: error.message });
  }
}

async function startCapture(tabId, sendResponse) {
  try {
    // Setup offscreen document first
    await setupOffscreenDocument();

    // Get tab capture stream ID
    const streamId = await chrome.tabCapture.getMediaStreamId({
      targetTabId: tabId
    });

    // Send stream ID to offscreen document to start processing
    const response = await chrome.runtime.sendMessage({
      target: 'offscreen',
      action: 'start',
      streamId: streamId
    });

    if (response.success) {
      // Store the active tab ID and set active state
      await chrome.storage.local.set({ 
        activeTabId: tabId,
        isActive: true 
      });
    }

    sendResponse(response);
  } catch (error) {
    console.error('Error starting capture:', error);
    sendResponse({ success: false, error: error.message });
  }
}

async function stopCapture(sendResponse) {
  try {
    // Send stop message to offscreen document
    const response = await chrome.runtime.sendMessage({
      target: 'offscreen',
      action: 'stop'
    });

    // Close offscreen document after stopping
    await closeOffscreenDocument();

    // Clear stored state
    await chrome.storage.local.set({
      isActive: false,
      activeTabId: null,
      currentInputLUFS: null,
      currentOutputLUFS: null,
      inputHistory: [],
      outputHistory: []
    });

    sendResponse(response);
  } catch (error) {
    console.error('Error stopping capture:', error);
    // Still try to close offscreen document on error
    try {
      await closeOffscreenDocument();
      await chrome.storage.local.set({ isActive: false });
    } catch (e) {
      // Ignore
    }
    sendResponse({ success: false, error: error.message });
  }
}

async function getStatus(sendResponse) {
  try {
    const existingContexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT']
    });

    if (existingContexts.length === 0) {
      sendResponse({ isActive: false });
      return;
    }

    const response = await chrome.runtime.sendMessage({
      target: 'offscreen',
      action: 'getStatus'
    });

    sendResponse(response);
  } catch (error) {
    sendResponse({ isActive: false, error: error.message });
  }
}

// Keep service worker alive while processing
chrome.runtime.onConnect.addListener((port) => {
  if (port.name === 'keepAlive') {
    port.onDisconnect.addListener(() => {
      console.log('Popup disconnected, audio processing continues in background');
    });
  }
});

// Initialize state on extension install/update
chrome.runtime.onInstalled.addListener(async () => {
  await chrome.storage.local.set({
    isActive: false,
    currentInputLUFS: null,
    currentOutputLUFS: null,
    inputHistory: [],
    outputHistory: []
  });
});

console.log('Background service worker loaded');
