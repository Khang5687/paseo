import { performance, type EventLoopUtilization } from "node:perf_hooks";

export interface LaunchStepTime {
  step: string;
  ms: number;
  /** How long the main thread worked during the step, on this launch or on anything else. */
  busyMs: number;
}

interface Launch {
  step: string;
  startedAt: number;
  loop: EventLoopUtilization;
  ended: LaunchStepTime[];
}

/**
 * The step each launch is in and what the ones before it took. A step whose `busyMs` is close to
 * a stop in the log (docs/event-loop-stops.md) is where that stop came from.
 */
export class LaunchSteps {
  private readonly launches = new Map<string, Launch>();

  /** Ends the step before it. The first one starts the launch. */
  enter(agentId: string, step: string): void {
    this.launches.set(agentId, {
      step,
      startedAt: performance.now(),
      loop: performance.eventLoopUtilization(),
      ended: this.times(agentId),
    });
  }

  current(agentId: string): string | undefined {
    return this.launches.get(agentId)?.step;
  }

  /** Forgets the launch and returns its steps in order, none when it never entered one. */
  finish(agentId: string): LaunchStepTime[] {
    const times = this.times(agentId);
    this.launches.delete(agentId);
    return times;
  }

  private times(agentId: string): LaunchStepTime[] {
    const launch = this.launches.get(agentId);
    if (!launch) return [];
    const { step, startedAt, loop, ended } = launch;
    return [
      ...ended,
      {
        step,
        ms: Math.round(performance.now() - startedAt),
        busyMs: Math.round(performance.eventLoopUtilization(loop).active),
      },
    ];
  }
}
