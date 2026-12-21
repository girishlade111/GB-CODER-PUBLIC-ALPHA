/**
 * React-facing wrapper around the chunk recovery core.
 *
 * The recovery logic itself lives in `chunkRecovery.ts` so that lazily-loaded
 * services (import engine, archive/backup services) can use it without pulling
 * React into their chunk. This file adds only the `React.lazy` binding.
 *
 * See `chunkRecovery.ts` for the full explanation of the stale-deploy failure
 * this exists to fix.
 */

import { ComponentType, lazy } from 'react';
import { loadChunk } from './chunkRecovery';

export {
  consumeRecoverySnapshot,
  isChunkLoadError,
  isGBCoderCacheName,
  isGBCoderServiceWorker,
  loadChunk,
  loadJSZip,
  registerRecoveryGuard,
  saveRecoverySnapshot,
} from './chunkRecovery';

/**
 * `React.lazy` with the same recovery behaviour.
 *
 * Every lazily-loaded screen and dialog is exposed to the stale-chunk problem, so
 * they all go through here rather than `lazy()` directly.
 */
/*
 * Mirrors React's own `lazy` signature. `any` is deliberate and matches the
 * upstream type: the props are whatever the loaded component declares, and
 * narrowing it here would reject every component that takes props.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyComponent = ComponentType<any>;

export const lazyWithRecovery = <T extends AnyComponent>(
  factory: () => Promise<{ default: T }>,
  label?: string,
) => lazy(() => loadChunk(factory, label));
