// Pointer and wheel events are coalesced: whatever arrived since the last frame is applied once, at
// its start, so there is at most one hit test and one draw per frame.

import type { PointerInput } from "@/lib/fabricMapInput";

export interface WheelStep {
  p: PointerInput;
  /** Scroll in css px, summed. */
  pixels: number;
}

export class InputQueue {
  private move: PointerInput | null = null;
  private wheeled: WheelStep | null = null;

  get empty(): boolean {
    return this.move === null && this.wheeled === null;
  }

  pointerMove(p: PointerInput): void {
    this.move = p;
  }

  wheel(p: PointerInput, deltaY: number, deltaMode: number): void {
    const pixels = deltaMode === 1 ? deltaY * 16 : deltaY;
    this.wheeled = { p, pixels: (this.wheeled?.pixels ?? 0) + pixels };
  }

  /** The waiting events, taken: the latest pointer position and the summed scroll. */
  take(): { move: PointerInput | null; wheel: WheelStep | null } {
    const out = { move: this.move, wheel: this.wheeled };
    this.move = null;
    this.wheeled = null;
    return out;
  }
}
