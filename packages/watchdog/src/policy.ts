// The sweep policy (ADR 0013 D4) — PURE. Given one server's observation and the thresholds, decide what
// the low-frequency watchdog should do. Time has already been reduced to ages (ms), so this is a total
// function with no clock, fully unit-testable. The orchestration (enumerate, read freshness, act) lives
// in sweep.ts; the I/O behind it lives in the app.

export interface SweepConfig {
  hibernateGraceMs: number; // a STOPPED (auto-rested) VM idle longer than this -> hibernate (idle ~zero)
  staleHeartbeatMs: number; // a RUNNING VM whose heartbeat is older than this -> its watcher died (a leak)
}

// What the watchdog observes about one server, normalized to ages (the clock is applied in sweep.ts).
export interface ServerObservation {
  name: string;
  state: 'running' | 'stopped' | 'other'; // 'stopped' = TERMINATED (the rested state); 'other' = transitional
  stoppedForMs: number | null; // ms since it stopped, or null if running/unknown
  heartbeatAgeMs: number | null; // ms since the last heartbeat, or null if none was ever published
}

export type SweepAction = 'hibernate' | 'force-stop' | 'none';

export interface SweepDecision {
  action: SweepAction;
  reason: string;
}

export function classify(obs: ServerObservation, cfg: SweepConfig): SweepDecision {
  if (obs.state === 'running') {
    // Leak backstop: only a heartbeat that EXISTED and went stale proves the in-VM watcher died. A
    // missing heartbeat is treated as "not yet a confirmed leak" (a freshly-booted server has none yet),
    // so the watchdog never force-stops a server that is merely starting up. A hard uptime cap for the
    // never-published case is a deliberate future addition (ADR 0013 D4).
    if (obs.heartbeatAgeMs !== null && obs.heartbeatAgeMs > cfg.staleHeartbeatMs) {
      return { action: 'force-stop', reason: `running but heartbeat is stale by ${obs.heartbeatAgeMs}ms` };
    }
    return { action: 'none', reason: 'running with a fresh (or not-yet-published) heartbeat' };
  }

  if (obs.state === 'stopped') {
    // Auto-hibernate-on-idle: a VM the in-VM agent already rested (saved + stopped) that has sat parked
    // past the grace is cold-stored -> idle cost ~zero (ADR 0010 D2, realized here).
    if (obs.stoppedForMs !== null && obs.stoppedForMs > cfg.hibernateGraceMs) {
      return { action: 'hibernate', reason: `stopped (rested) for ${obs.stoppedForMs}ms` };
    }
    return { action: 'none', reason: 'stopped within the hibernate grace' };
  }

  return { action: 'none', reason: `state is transitional` };
}
