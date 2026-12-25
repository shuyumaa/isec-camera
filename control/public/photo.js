const SIZE = 640;   // the square the server compares with

/** An image file as raw RGB. The whole picture is kept, so a face near the edge isn't cut off. */
export async function readPhoto(file) {
  const picture = await createImageBitmap(file).catch(() => { throw new Error('This file can’t be read. Use a JPG or PNG photo.'); });
  const canvas = Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE }), g = canvas.getContext('2d', { willReadFrequently: true });
  const scale = SIZE / Math.max(picture.width, picture.height), w = picture.width * scale, h = picture.height * scale;
  g.fillStyle = '#fff'; g.fillRect(0, 0, SIZE, SIZE);
  g.imageSmoothingQuality = 'high';
  g.drawImage(picture, (SIZE - w) / 2, (SIZE - h) / 2, w, h);
  picture.close();
  const rgba = g.getImageData(0, 0, SIZE, SIZE).data, rgb = new Uint8Array(SIZE * SIZE * 3);
  for (let i = 0, j = 0; i < rgba.length; i += 4) { rgb[j++] = rgba[i]; rgb[j++] = rgba[i + 1]; rgb[j++] = rgba[i + 2]; }
  return rgb;
}
