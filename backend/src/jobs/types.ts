import type { JobType } from '../db/types.js';

export interface JobContext {
  jobId?: number;
  /** 1 for the first try. */
  attempt: number;
  maxAttempts: number;
  now: Date;
}

export type JobHandler = (payload: any, ctx: JobContext) => Promise<void>;
export type JobHandlers = Partial<Record<JobType, JobHandler>>;

/** Thrown by a handler when retrying cannot help: the job fails at once. */
export class PermanentJobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermanentJobError';
  }
}
