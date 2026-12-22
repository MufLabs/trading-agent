export class TimeoutError extends Error {
  public constructor(message: string) {
    super(message);
    this.name = "TimeoutError";
  }
}

/**
 * A hung LLM call must not leave a cron cycle half-open. The caller treats a
 * timeout as a CANCELLED cycle (fail-closed), never as a reason to retry the
 * order submission blindly.
 */
export function withTimeout<T>(label: string, ms: number, task: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new TimeoutError(`${label} exceeded ${ms}ms`));
    }, ms);

    task.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}
