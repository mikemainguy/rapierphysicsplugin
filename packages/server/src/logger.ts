/**
 * Minimal logging interface used by the server. Its shape matches pino, so a
 * pino logger can be passed in directly:
 *
 *   import pino from 'pino';
 *   const server = new PhysicsServer(RAPIER, { logger: pino({ level: 'debug' }) });
 *
 * Call sites pass structured fields first and a short message second, and wrap
 * anything expensive to compute in `isLevelEnabled` so it costs nothing when
 * that level is off.
 */
export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal' | 'silent';

export interface LogFn {
  (obj: object, msg?: string): void;
  (msg: string): void;
}

export interface Logger {
  trace: LogFn;
  debug: LogFn;
  info: LogFn;
  warn: LogFn;
  error: LogFn;
  isLevelEnabled(level: string): boolean;
}

const LEVEL_VALUES: Record<LogLevel, number> = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
  silent: Infinity,
};

const noop: LogFn = () => {};

/**
 * A logger that writes to the console at or above `level`. Methods below the
 * level are no-ops, so disabled calls cost one function call.
 */
export function createConsoleLogger(level: LogLevel = 'warn'): Logger {
  const threshold = LEVEL_VALUES[level];
  const make = (lvl: Exclude<LogLevel, 'silent' | 'fatal'>, out: (...args: unknown[]) => void): LogFn => {
    if (LEVEL_VALUES[lvl] < threshold) return noop;
    return ((objOrMsg: object | string, msg?: string) => {
      if (typeof objOrMsg === 'string') out(`[${lvl}] ${objOrMsg}`);
      else if (msg !== undefined) out(`[${lvl}] ${msg}`, objOrMsg);
      else out(`[${lvl}]`, objOrMsg);
    }) as LogFn;
  };
  return {
    trace: make('trace', console.debug),
    debug: make('debug', console.debug),
    info: make('info', console.info),
    warn: make('warn', console.warn),
    error: make('error', console.error),
    isLevelEnabled: (lvl: string) => {
      const value = LEVEL_VALUES[lvl as LogLevel];
      return value !== undefined && Number.isFinite(value) && value >= threshold;
    },
  };
}

/** Discards everything. Useful in tests. */
export const silentLogger: Logger = createConsoleLogger('silent');

/** Used when no logger is passed: warnings and errors only. */
export const defaultLogger: Logger = createConsoleLogger('warn');
