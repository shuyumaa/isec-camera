// One disposable Chromium page only. A global rule covers WebRTC, unlike HTTP routing.
module.exports = async function network(page) {
  const cdp = await page.context().newCDPSession(page);
  return ({ packetLoss = 0, latency = 0, packetQueueLength = 0, packetReordering = false } = {}) =>
    cdp.send('Network.emulateNetworkConditionsByRule', { matchedNetworkConditions: [{
      urlPattern: '', downloadThroughput: -1, uploadThroughput: -1,
      packetLoss, latency, packetQueueLength, packetReordering,
    }] });
};
