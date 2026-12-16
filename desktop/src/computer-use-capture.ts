import type { ImageSize } from './computer-use-geometry.js';

interface WindowThumbnail {
  isEmpty(): boolean;
  resize(options: ImageSize & { quality: 'best' }): WindowThumbnail;
  toJPEG(quality: number): Buffer;
  toPNG(): Buffer;
}

type GetSources = (options: { types: ['window']; thumbnailSize: ImageSize }) => Promise<readonly { id: string; thumbnail: WindowThumbnail }[]>;

/** Window sources contain only their own pixels. PNG preserves pixels for the marks renderer. */
export async function captureIsolatedWindow(getSources: GetSources, size: ImageSize, windowId: string, format?: 'png'): Promise<Buffer | null> {
  // The macOS window list prefixes the CGWindowID with the owner's PID.
  const nativeId = windowId.split(':').at(-1);
  if (!nativeId || !/^\d+$/.test(nativeId)) return null;
  const sources = await getSources({ types: ['window'], thumbnailSize: size });
  const shot = sources.find((source) => source.id.split(':')[1] === nativeId && source.id.startsWith('window:'))?.thumbnail;
  if (!shot || shot.isEmpty()) return null;
  const image = shot.resize({ ...size, quality: 'best' });
  if (format === 'png') return image.toPNG();
  const jpeg = image.toJPEG(75);
  return jpeg.length > 0 ? jpeg : image.toPNG();
}
