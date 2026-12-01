import type { HarnessStreamEvent } from '../protocol';

export type EmitFn = (event: HarnessStreamEvent) => void;

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
