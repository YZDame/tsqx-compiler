import { renderNativePdfBytes, type NativeScene } from './core/nativeEngine';

export * from './core/nativeEngine';

/**
 * Node Buffer wrapper over pure Uint8Array `renderNativePdfBytes()`.
 */
export function renderNativePdf(scene: NativeScene): Buffer {
  return Buffer.from(renderNativePdfBytes(scene));
}
