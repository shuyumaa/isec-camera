import qrcode from 'qrcode-generator';

/** Scalable SVG QR code (error correction M) for a camera link. */
export function qrSvg(text: string): string {
  const q = qrcode(0, 'M'); q.addData(text); q.make();
  return q.createSvgTag({ cellSize: 4, margin: 4, scalable: true });
}
