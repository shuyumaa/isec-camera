/**
 * What either browser may send: exactly one video stream, encrypted with DTLS-SRTP and tied to a SHA-2 certificate
 * fingerprint. Anything more is refused. A viewer who could ask for simulcast would push a player past their bitrate
 * limit, and Chrome's x-google- settings would let them switch off its reaction to a slow connection. Lines are checked strictly, so that nothing here reads differently in a browser.
 */
export function isVideoSdp(v: unknown): v is string {
  if (typeof v !== 'string' || !v.startsWith('v=0') || /\r(?!\n)/.test(v)) return false;
  const lines = v.replace(/\r?\n$/, '').split(/\r?\n/);
  const media = lines.filter(l => l.startsWith('m=')), prints = lines.filter(l => /^a=fingerprint:/i.test(l));
  return lines.every(l => /^[a-z]=/.test(l))
    && media.length === 1 && /^m=video \d{1,5} UDP\/TLS\/RTP\/SAVPF [\d ]+$/.test(media[0]!)
    && prints.length > 0 && prints.every(l => /^a=fingerprint:sha-(256|384|512) /i.test(l))
    && !lines.some(l => /^a=(simulcast|rid|crypto|ssrc-group:SIM)\b|x-google-/i.test(l));
}
