# Check a camera from the PD computer

Use a private practice station and consented test devices. Open the station’s PD grid on the production computer, keep the scene off air, and choose **Check paths**. Use the same grid to record and clip. The check reads the existing views, opens no new connection and stores no link, address or media.

- **Ready** requires a connected view, a selected path, fresh decoded video and received audio samples beyond concealment. The check expires stale media and excludes muted seats. Check speech, sync and framing separately. A player’s setup test checks only the relay.
- First frame runs from the start of a connection through the first observation of decoded video, sampled every 500 ms. A stall is one period of at least 1.2 seconds without a new frame. Loss uses the interval change in lost and received packets. A new connection starts a fresh measurement.
- The board reports combined outgoing audio and video payload across active senders. It excludes network overhead. Sender loss is the largest reported video loss fraction across views. A relay on any selected pair marks the overall route relayed.
- Browsers with Web Locks queue duplicate full grids for the same PD access in one browser profile. Other profiles, OBS and separate computers can still create independent uploads. The experimental hub shares a camera by PD access on one machine. A browser’s link to the hub cannot verify the upstream path, so the readiness check excludes those views.

In Settings, **Auto** allows a relay when needed. **Hide IP addresses** requires a relay. Use **Direct only** on approved networks where the endpoints may learn each other’s addresses. It disables the relay test. A route change reconnects existing views. Test ahead of a match and return to Auto explicitly if the network blocks direct media.

## Local ICE experiment

With Playwright and Chromium already available, run `node e2e/ice-bench.cjs 30`. It compares full gathering with incremental delivery on two peers in one browser, using generated frames, host candidates and in-page signaling. Restart timing measures the next decoded frame after negotiation on a working connection. It cannot predict recovery after a real outage. The production protocol is unchanged.

Before adopting a route or the hub, exercise both lineups with OBS on approved wired, Wi-Fi, mobile and restricted networks. Include a network change, replacement, muted seat, access revocation, duplicate viewer, recording and a clip. Verify upstream counts on the players and check for any relay traffic during Direct only. Keep a direct OBS scene available for hub failures. Report join failures separately from timing percentiles.
