// A toolbar click opens the panel. The click itself grants temporary access to that tab.
chrome.action.onClicked.addListener((tab) => {
  void chrome.sidePanel.open({ windowId: tab.windowId });
  void chrome.runtime.sendMessage({ type: 'access-granted', tabId: tab.id }).catch(() => {});
});
