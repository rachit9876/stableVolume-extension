// Loudness Normalizer Pro v2.0 - Background Service Worker
// Supports multi-tab audio normalization

let creatingOffscreen = null;

// Default settings - optimized for fast response on powerful CPUs
const DEFAULT_SETTINGS = {
  targetLUFS: -23,
  maxGain: 12,
  minGain: -20,
  attackTime: 0.02,    // 20ms - faster attack
  releaseTime: 0.08,   // 80ms - faster release
  enableLimiter: true,
  graphUpdateRate: 60,
  graphTimeWindow: 10,
  graphStyle: 'line'
};

async function setupOffscreenDocument() {
  const existingContexts = await chrome.runtime.getContexts({
    contextTypes: ['OFFSCREEN_DOCUMENT']
  });

  if (existingContexts.length > 0) {
    return;
  }

  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }

  creatingOffscreen = chrome.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['USER_MEDIA'],
    justification: 'Multi-tab audio processing for loudness normalization'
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
    return true;
  }
});

async function handleBackgroundMessage(message, sendResponse) {
  try {
    switch (message.action) {
      case 'startCapture':
        await startCapture(message.tabId, message.settings, sendResponse);
        break;

      case 'stopCapture':
        await stopCapture(message.tabId, sendResponse);
        break;

      case 'stopAllCaptures':
        await stopAllCaptures(sendResponse);
        break;

      case 'getStatus':
        await getStatus(sendResponse);
        break;

      case 'getActiveTabs':
        await getActiveTabs(sendResponse);
        break;

      case 'updateSettings':
        await updateSettings(message.tabId, message.settings, sendResponse);
        break;

      case 'getSettings':
        await getSettings(sendResponse);
        break;

      case 'saveSettings':
        await saveSettings(message.settings, sendResponse);
        break;

      case 'updateMetrics':
        await handleMetricsUpdate(message, sendResponse);
        break;

      case 'getAvailableTabs':
        await getAvailableTabs(sendResponse);
        break;

      default:
        sendResponse({ error: 'Unknown action' });
    }
  } catch (error) {
    console.error('Background message handler error:', error);
    sendResponse({ success: false, error: error.message });
  }
}

async function startCapture(tabId, settings, sendResponse) {
  try {
    // First validate the tab can be captured
    const tab = await chrome.tabs.get(tabId);
    
    // Check if tab URL is capturable
    if (!tab.url || 
        tab.url.startsWith('chrome://') || 
        tab.url.startsWith('chrome-extension://') ||
        tab.url.startsWith('edge://') ||
        tab.url.startsWith('about:') ||
        tab.url.startsWith('devtools://') ||
        tab.url.includes('chrome.google.com/webstore') ||
        (!tab.url.startsWith('http://') && !tab.url.startsWith('https://'))) {
      sendResponse({ 
        success: false, 
        error: 'This page cannot be captured. Try a regular website with audio.' 
      });
      return;
    }

    await setupOffscreenDocument();

    // Get current settings or use provided/default
    const stored = await chrome.storage.local.get(['settings']);
    const finalSettings = { ...DEFAULT_SETTINGS, ...stored.settings, ...settings };

    // Get tab capture stream ID
    let streamId;
    try {
      streamId = await chrome.tabCapture.getMediaStreamId({
        targetTabId: tabId
      });
    } catch (captureError) {
      // Handle specific capture errors
      if (captureError.message.includes('activeTab')) {
        sendResponse({ 
          success: false, 
          error: 'Please click on the tab first, then try again. The extension needs tab focus to capture audio.' 
        });
      } else {
        sendResponse({ success: false, error: captureError.message });
      }
      return;
    }

    // Send to offscreen document
    const response = await chrome.runtime.sendMessage({
      target: 'offscreen',
      action: 'startTab',
      tabId: tabId,
      streamId: streamId,
      tabInfo: {
        title: tab.title,
        url: tab.url,
        favIconUrl: tab.favIconUrl
      },
      settings: finalSettings
    });

    if (response.success) {
      // Update storage with new active tab
      const data = await chrome.storage.local.get(['activeTabs']);
      const activeTabs = data.activeTabs || {};
      activeTabs[tabId] = {
        tabId,
        title: tab.title,
        url: tab.url,
        favIconUrl: tab.favIconUrl,
        startTime: Date.now(),
        settings: finalSettings
      };

      await chrome.storage.local.set({ activeTabs });
    }

    sendResponse(response);
  } catch (error) {
    console.error('Error starting capture:', error);
    sendResponse({ success: false, error: error.message });
  }
}

async function stopCapture(tabId, sendResponse) {
  try {
    const response = await chrome.runtime.sendMessage({
      target: 'offscreen',
      action: 'stopTab',
      tabId: tabId
    });

    // Update storage
    const data = await chrome.storage.local.get(['activeTabs', 'tabMetrics']);
    const activeTabs = data.activeTabs || {};
    const tabMetrics = data.tabMetrics || {};
    
    delete activeTabs[tabId];
    delete tabMetrics[tabId];

    await chrome.storage.local.set({ activeTabs, tabMetrics });

    // Close offscreen if no more active tabs
    if (Object.keys(activeTabs).length === 0) {
      await closeOffscreenDocument();
    }

    sendResponse(response);
  } catch (error) {
    console.error('Error stopping capture:', error);
    sendResponse({ success: false, error: error.message });
  }
}

async function stopAllCaptures(sendResponse) {
  try {
    const response = await chrome.runtime.sendMessage({
      target: 'offscreen',
      action: 'stopAll'
    });

    await closeOffscreenDocument();

    await chrome.storage.local.set({
      activeTabs: {},
      tabMetrics: {}
    });

    sendResponse(response);
  } catch (error) {
    console.error('Error stopping all captures:', error);
    try {
      await closeOffscreenDocument();
      await chrome.storage.local.set({ activeTabs: {}, tabMetrics: {} });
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
      sendResponse({ isActive: false, activeTabs: {} });
      return;
    }

    const response = await chrome.runtime.sendMessage({
      target: 'offscreen',
      action: 'getStatus'
    });

    sendResponse(response);
  } catch (error) {
    sendResponse({ isActive: false, activeTabs: {}, error: error.message });
  }
}

async function getActiveTabs(sendResponse) {
  try {
    const data = await chrome.storage.local.get(['activeTabs', 'tabMetrics']);
    sendResponse({
      success: true,
      activeTabs: data.activeTabs || {},
      tabMetrics: data.tabMetrics || {}
    });
  } catch (error) {
    sendResponse({ success: false, error: error.message });
  }
}

async function updateSettings(tabId, settings, sendResponse) {
  try {
    const response = await chrome.runtime.sendMessage({
      target: 'offscreen',
      action: 'updateSettings',
      tabId: tabId,
      settings: settings
    });

    if (response.success && tabId) {
      // Update stored settings for this tab
      const data = await chrome.storage.local.get(['activeTabs']);
      const activeTabs = data.activeTabs || {};
      if (activeTabs[tabId]) {
        activeTabs[tabId].settings = { ...activeTabs[tabId].settings, ...settings };
        await chrome.storage.local.set({ activeTabs });
      }
    }

    sendResponse(response);
  } catch (error) {
    sendResponse({ success: false, error: error.message });
  }
}

async function getSettings(sendResponse) {
  try {
    const data = await chrome.storage.local.get(['settings']);
    sendResponse({
      success: true,
      settings: { ...DEFAULT_SETTINGS, ...data.settings }
    });
  } catch (error) {
    sendResponse({ success: false, error: error.message, settings: DEFAULT_SETTINGS });
  }
}

async function saveSettings(settings, sendResponse) {
  try {
    const data = await chrome.storage.local.get(['settings']);
    const newSettings = { ...DEFAULT_SETTINGS, ...data.settings, ...settings };
    await chrome.storage.local.set({ settings: newSettings });
    sendResponse({ success: true, settings: newSettings });
  } catch (error) {
    sendResponse({ success: false, error: error.message });
  }
}

async function handleMetricsUpdate(message, sendResponse) {
  try {
    const { tabId, metrics } = message;
    const data = await chrome.storage.local.get(['tabMetrics']);
    const tabMetrics = data.tabMetrics || {};
    
    tabMetrics[tabId] = {
      ...metrics,
      lastUpdate: Date.now()
    };

    await chrome.storage.local.set({ tabMetrics });
    sendResponse({ success: true });
  } catch (error) {
    sendResponse({ success: false, error: error.message });
  }
}

async function getAvailableTabs(sendResponse) {
  try {
    const tabs = await chrome.tabs.query({});
    const data = await chrome.storage.local.get(['activeTabs']);
    const activeTabs = data.activeTabs || {};

    // Filter tabs that can be captured
    // Chrome pages, extension pages, and certain special pages cannot be captured
    const availableTabs = tabs.filter(tab => {
      if (!tab.url) return false;
      // Exclude chrome:// pages
      if (tab.url.startsWith('chrome://')) return false;
      // Exclude chrome-extension:// pages
      if (tab.url.startsWith('chrome-extension://')) return false;
      // Exclude about: pages
      if (tab.url.startsWith('about:')) return false;
      // Exclude edge:// pages
      if (tab.url.startsWith('edge://')) return false;
      // Exclude devtools
      if (tab.url.startsWith('devtools://')) return false;
      // Exclude chrome web store
      if (tab.url.includes('chrome.google.com/webstore')) return false;
      // Exclude view-source
      if (tab.url.startsWith('view-source:')) return false;
      // Exclude file:// by default (usually restricted)
      if (tab.url.startsWith('file://')) return false;
      // Must have http or https
      if (!tab.url.startsWith('http://') && !tab.url.startsWith('https://')) return false;
      return true;
    }).map(tab => ({
      id: tab.id,
      title: tab.title,
      url: tab.url,
      favIconUrl: tab.favIconUrl,
      audible: tab.audible,
      isActive: !!activeTabs[tab.id]
    }));

    sendResponse({ success: true, tabs: availableTabs });
  } catch (error) {
    sendResponse({ success: false, error: error.message, tabs: [] });
  }
}

// Handle tab close - stop capture if tab is closed
chrome.tabs.onRemoved.addListener(async (tabId) => {
  try {
    const data = await chrome.storage.local.get(['activeTabs']);
    const activeTabs = data.activeTabs || {};
    
    if (activeTabs[tabId]) {
      await stopCapture(tabId, () => {});
    }
  } catch (error) {
    console.error('Error handling tab removal:', error);
  }
});

// Handle tab update - update stored info
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
  try {
    if (changeInfo.title || changeInfo.favIconUrl) {
      const data = await chrome.storage.local.get(['activeTabs']);
      const activeTabs = data.activeTabs || {};
      
      if (activeTabs[tabId]) {
        if (changeInfo.title) activeTabs[tabId].title = changeInfo.title;
        if (changeInfo.favIconUrl) activeTabs[tabId].favIconUrl = changeInfo.favIconUrl;
        await chrome.storage.local.set({ activeTabs });
      }
    }
  } catch (error) {
    console.error('Error handling tab update:', error);
  }
});

// Keep service worker alive
chrome.runtime.onConnect.addListener((port) => {
  if (port.name === 'keepAlive') {
    port.onDisconnect.addListener(() => {
      console.log('Popup disconnected, audio processing continues in background');
    });
  }
});

// Initialize on install/update
chrome.runtime.onInstalled.addListener(async () => {
  await chrome.storage.local.set({
    activeTabs: {},
    tabMetrics: {},
    settings: DEFAULT_SETTINGS
  });
});

console.log('Loudness Normalizer Pro v2.0 - Background service worker loaded');
