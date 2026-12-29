// activeTab grants access to the parser on a toolbar click.
chrome.action.onClicked.addListener(tab => {
  chrome.tabs.create({ url: chrome.runtime.getURL('cart.html#' + tab.id) })
})
