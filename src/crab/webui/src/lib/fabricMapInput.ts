// What goes into and comes out of the fabric map controller: pointer and key input, the change a
// selection edit reports, and the listener the component hands the controller.

import type { HoverTarget } from "@/lib/fabricMapHit";
import type { SelectMode } from "@/lib/selection";

export interface PointerInput {
  /** Position in CSS pixels, relative to the canvas. */
  x: number;
  y: number;
  id: number;
  button: number;
  shift: boolean;
  alt: boolean;
  ctrl: boolean;
}

export interface KeyInput {
  key: string;
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
}

export interface SelectionChange {
  action: SelectMode | "undo" | "redo";
  /** Nodes selected after the change. */
  selected: number;
  label: string;
}

export interface MapListener {
  /** The view, hover or a drag box changed: draw again. */
  invalidate(): void;
  /** The selection changed (the bitset itself is changed by the controller). */
  select(change: SelectionChange): void;
  hover(target: HoverTarget | null): void;
  openNode(node: number): void;
}
