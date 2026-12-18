const api = globalThis.browser ?? globalThis.chrome;

/**
 * Encode a UTF-8 string into a Base64 string safely across Service Worker and browser contexts.
 * @param {string} text
 * @returns {string}
 */
function utf8ToBase64(text) {
  const bytes = new TextEncoder().encode(String(text ?? ''));
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * Resolve the active tab in the current window when no explicit tabId is provided.
 * @returns {Promise<chrome.tabs.Tab | null>}
 */
async function getActiveTab() {
  const tabs = await api.tabs.query({ active: true, currentWindow: true });
  return Array.isArray(tabs) && tabs.length > 0 ? tabs[0] : null;
}

/**
 * Ensure the idempotent TableForge content script is injected into the target tab.
 * @param {number} tabId
 * @returns {Promise<{ ok: boolean, error?: string }>}
 */
async function ensureContentScript(tabId) {
  if (!Number.isInteger(tabId)) {
    const tab = await getActiveTab();
    tabId = tab?.id;
  }
  if (!Number.isInteger(tabId)) {
    return { ok: false, error: 'No active tab found.' };
  }

  try {
    await api.scripting.executeScript({
      target: { tabId },
      files: ['content.js'],
    });
    return { ok: true, tabId };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to inject content script on this page.',
    };
  }
}

/**
 * Open the browser side panel (Edge/Chromium) or sidebar action (Firefox).
 * @param {{ windowId?: number, tabId?: number }} message
 * @param {chrome.runtime.MessageSender} sender
 * @returns {Promise<{ ok: boolean, error?: string }>}
 */
async function openSidePanel(message, sender) {
  try {
    if (api.sidePanel && typeof api.sidePanel.open === 'function') {
      let windowId = message?.windowId ?? sender?.tab?.windowId;
      let tabId = message?.tabId ?? sender?.tab?.id;

      if (!Number.isInteger(windowId) && !Number.isInteger(tabId)) {
        const tab = await getActiveTab();
        windowId = tab?.windowId;
        tabId = tab?.id;
      }

      if (Number.isInteger(windowId)) {
        await api.sidePanel.open({ windowId });
      } else if (Number.isInteger(tabId)) {
        await api.sidePanel.open({ tabId });
      } else {
        return { ok: false, error: 'No active window found for side panel.' };
      }
      return { ok: true };
    }

    if (api.sidebarAction && typeof api.sidebarAction.open === 'function') {
      await api.sidebarAction.open();
      return { ok: true };
    }

    return { ok: false, error: 'Side panel API is not available in this browser.' };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to open side panel.',
    };
  }
}

/**
 * Decode a Base64 string into a Uint8Array.
 * @param {string} base64
 * @returns {Uint8Array}
 */
function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Trigger a browser download using Blob URL (Firefox event page) or data URI (Chromium Service Worker).
 * @param {{ filename: string, mimeType?: string, text?: string, base64?: string, saveAs?: boolean }} message
 * @returns {Promise<{ ok: boolean, downloadId?: number, error?: string }>}
 */
async function handleDownload(message) {
  try {
    const filename = String(message?.filename || 'tableforge-export.txt').replace(/^[/\\]+/, '');
    const mimeType = String(message?.mimeType || 'application/octet-stream');

    if (typeof URL.createObjectURL === 'function') {
      const bytes =
        typeof message?.base64 === 'string'
          ? base64ToBytes(message.base64)
          : new TextEncoder().encode(String(message?.text ?? ''));
      const blob = new Blob([bytes], { type: mimeType });
      const blobUrl = URL.createObjectURL(blob);
      try {
        const downloadId = await api.downloads.download({
          url: blobUrl,
          filename,
          saveAs: Boolean(message?.saveAs),
        });
        setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
        return { ok: true, downloadId };
      } catch (err) {
        URL.revokeObjectURL(blobUrl);
        throw err;
      }
    }

    const base64Data =
      typeof message?.base64 === 'string'
        ? message.base64
        : utf8ToBase64(String(message?.text ?? ''));

    const url = `data:${mimeType};base64,${base64Data}`;
    const downloadId = await api.downloads.download({
      url,
      filename,
      saveAs: Boolean(message?.saveAs),
    });
    return { ok: true, downloadId };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Download failed.',
    };
  }
}

/**
 * Dispatch background runtime messages across Edge and Firefox.
 * @param {Record<string, any>} message
 * @param {chrome.runtime.MessageSender} sender
 * @returns {Promise<Record<string, any>>}
 */
async function routeMessage(message, sender) {
  if (!message || typeof message !== 'object') {
    return { ok: false, error: 'Invalid message payload.' };
  }

  switch (message.type) {
    case 'OPEN_SIDE_PANEL':
      return openSidePanel(message, sender);

    case 'ENSURE_CONTENT_SCRIPT':
      return ensureContentScript(message.tabId ?? sender?.tab?.id);

    case 'DOWNLOAD_TEXT':
    case 'DOWNLOAD_BASE64':
      return handleDownload(message);

    default:
      return { ok: false, error: `Unknown message type: ${String(message.type)}` };
  }
}

api.runtime.onMessage.addListener((message, sender, sendResponse) => {
  routeMessage(message, sender)
    .then((result) => sendResponse(result))
    .catch((err) =>
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : 'Unexpected background error.',
      })
    );
  return true;
});
