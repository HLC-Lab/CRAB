/**
 * Reading the map's pixels back. A WebGL canvas forgets its picture once it is on screen, so the
 * specs that look at pixels ask it to keep it, and read a 2D copy.
 */
import type { Page } from "@playwright/test";

declare global {
  interface Window {
    __copy: (canvas: HTMLCanvasElement) => CanvasRenderingContext2D;
  }
}

/** Call before the page is opened. */
export async function keepPixels(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const get = HTMLCanvasElement.prototype.getContext as (...a: unknown[]) => unknown;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...a: unknown[]) {
      if (a[0] === "webgl2") a[1] = { ...(a[1] as object), preserveDrawingBuffer: true };
      return get.apply(this, a);
    } as typeof HTMLCanvasElement.prototype.getContext;
    window.__copy = (canvas) => {
      const copy = document.createElement("canvas");
      copy.width = canvas.width;
      copy.height = canvas.height;
      const ctx = copy.getContext("2d", { willReadFrequently: true })!;
      ctx.drawImage(canvas, 0, 0);
      return ctx;
    };
  });
}
