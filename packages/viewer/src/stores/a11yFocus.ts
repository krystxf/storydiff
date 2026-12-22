// The accessibility nodes the reader points at in the panel (hover or focus), and the one they
// clicked: the outlines in the story's frame show them strongly (features/a11y/utils/outlines.ts).

import type { A11yNode } from '@storydiff/report-data';
import { createStore } from 'zustand';

export type A11yFocus = { hovered: readonly A11yNode[]; pinned: A11yNode | null };

export const a11yFocusStore = createStore<A11yFocus>(() => ({ hovered: [], pinned: null }));
export const clearA11yFocus = (): void => a11yFocusStore.setState({ hovered: [], pinned: null });
export const setA11yHovered = (hovered: readonly A11yNode[]): void => a11yFocusStore.setState({ hovered });
export const togglePinned = (node: A11yNode): void => a11yFocusStore.setState(({ pinned }) => ({ pinned: pinned === node ? null : node }));
