// @bonfire/watchdog — the idle/leak sweep brain (ADR 0013 D3/D4): a pure policy + the orchestration that
// applies it over injected ports. The GCE-backed instance lister and the Cloud Run host live in the app.

export const WATCHDOG_PACKAGE = '@bonfire/watchdog' as const;

export { classify } from './policy.js';
export type { SweepConfig, ServerObservation, SweepAction, SweepDecision } from './policy.js';

export { runSweep } from './sweep.js';
export type { InstanceLister, ServerInstance, SweepPorts, SweepResult } from './sweep.js';
