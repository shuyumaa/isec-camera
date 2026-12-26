/** The relay's own candidate, and the addresses that follow it. */
const RELAYED = /^(a=candidate:\S+ \d+ (?:udp|tcp) \d+ \S+ \d+ typ relay)(?: raddr \S+ rport \d+)?/i;

/** The same description without the sender's own addresses. Only the relay is left to connect through. */
export function hideAddresses(sdp: string): string {
  return sdp.split(/\r?\n/)
    .filter(l => !/^a=(remote-)?candidate/i.test(l) || RELAYED.test(l))
    .map(l => l.replace(RELAYED, '$1 raddr 0.0.0.0 rport 0').replace(/^([co]=.*|a=rtcp:\d+ )IN IP[46] \S+$/, '$1IN IP4 0.0.0.0')
      .replace(/^(m=video|m=audio|a=rtcp:)( ?)\d+/, '$1$29'))
    .join('\r\n');
}

const VIDEO = /^m=video \d{1,5} UDP\/TLS\/RTP\/SAVPF [\d ]+$/, AUDIO = /^m=audio \d{1,5} UDP\/TLS\/RTP\/SAVPF [\d ]+$/;
/**
 * What either browser may send: exactly one video stream and at most one mic after it, encrypted with DTLS-SRTP and tied to a SHA-2
 * certificate fingerprint. Anything more is refused. A viewer who could ask for simulcast would push a player past their bitrate
 * limit, and Chrome's x-google- settings would let them switch off its reaction to a slow connection. Lines are checked strictly, so that nothing here reads differently in a browser.
 */
export function isCameraSdp(v: unknown): v is string {
  if (typeof v !== 'string' || !v.startsWith('v=0') || /\r(?!\n)/.test(v)) return false;
  const lines = v.replace(/\r?\n$/, '').split(/\r?\n/);
  const media = lines.filter(l => l.startsWith('m=')), prints = lines.filter(l => /^a=fingerprint:/i.test(l));
  return lines.every(l => /^[a-z]=/.test(l))
    && (media.length === 1 || media.length === 2) && media.every((l, i) => (i ? AUDIO : VIDEO).test(l))
    && prints.length > 0 && prints.every(l => /^a=fingerprint:sha-(256|384|512) /i.test(l))
    && !lines.some(l => /^a=(simulcast|rid|crypto|ssrc-group:SIM)\b|x-google-/i.test(l));
}
