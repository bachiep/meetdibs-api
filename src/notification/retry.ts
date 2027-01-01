const MINUTE = 60_000;
/** About an hour in all: a mail service that is down for half an hour loses nothing. */
const WAITS = [2, 8, 20, 30];

/** What to write down after an email could not be handed over `attempts` times. */
export const afterFailure = (attempts: number, now: Date, error: unknown) => {
  const wait = WAITS[attempts - 1];
  return {
    attempts,
    last_error: describe(error),
    ...(wait === undefined
      ? { status: 'FAILED' }
      : { scheduled_at: new Date(now.getTime() + wait * MINUTE) }),
  };
};

/** The kind of error only: what a mail server answers may repeat the address. */
export function describe(error: unknown) {
  if (!(error instanceof Error)) return 'error';
  const { code, responseCode } = error as { code?: unknown; responseCode?: unknown };
  return [error.name, code, responseCode]
    .filter((part) => typeof part === 'string' || typeof part === 'number')
    .join(' ');
}
