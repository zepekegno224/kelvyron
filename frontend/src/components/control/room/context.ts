// SPDX-License-Identifier: AGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 The KELVYRON authors (see AUTHORS.md)
import { createContext, useContext } from 'react';

/** Edges of the canvas covered by overlays, in pixels: the camera fits into what is left. */
export interface Insets { top: number; right: number; bottom: number; left: number }
export const DEFAULT_INSETS: Insets = { top: 176, right: 24, bottom: 80, left: 24 };

/**
 * Room-wide view state shared by the page, the facets and the canvas: the lists sheet, the text
 * view, the free area of the canvas (overlays and open sheets excluded), the canvas size and the
 * slot of the HUD where a facet puts its context line.
 */
export interface RoomState { lists: boolean; setLists: (open: boolean) => void; textView: boolean; insets: Insets; slot: HTMLElement | null;
  /** Size of the canvas in pixels (layouts that wrap use it). */
  width: number; height: number }
export const RoomContext = createContext<RoomState>({ lists: false, setLists: () => {}, textView: false, insets: DEFAULT_INSETS, slot: null, width: 1200, height: 720 });
export const useRoom = () => useContext(RoomContext);
