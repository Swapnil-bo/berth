export type Logger = { error: (obj: unknown, msg: string) => void };

/**
 * Work that must happen only after a transaction commits, such as sending email.
 * The outermost transaction owner flushes it once, after COMMIT and after releasing
 * its connection. A job that fails is logged and never thrown into the booking.
 */
export class Effects {
  private jobs: Array<() => Promise<void>> = [];

  constructor(private log: Logger) {}

  add(job: () => Promise<void>) {
    this.jobs.push(job);
  }

  /** A bookmark, so one placement inside a larger transaction can be undone alone. */
  mark() {
    return this.jobs.length;
  }

  rollbackTo(mark: number) {
    this.jobs.length = mark;
  }

  /** Drops queued jobs, for a transaction that rolled back or is being retried. */
  discard() {
    this.jobs = [];
  }

  async flush() {
    const jobs = this.jobs;
    this.jobs = [];
    for (const job of jobs) {
      try {
        await job();
      } catch (err) {
        this.log.error({ err }, 'after-commit effect failed');
      }
    }
  }
}
