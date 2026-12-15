// A small line logger for `docker compose logs`. Never pass it a key or token:
// nothing here can tell a secret apart from any other value.

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogFields = Record<string, unknown>;

export interface Logger {
  debug(message: string, fields?: LogFields): void;
  info(message: string, fields?: LogFields): void;
  warn(message: string, fields?: LogFields): void;
  error(message: string, fields?: LogFields): void;
  child(scope: string): Logger;
}

const RANK: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };

export function createLogger(
  level: LogLevel = 'info',
  scope = 'app',
  write: (line: string) => void = (line) => process.stdout.write(`${line}\n`),
): Logger {
  const log =
    (lineLevel: LogLevel) =>
    (message: string, fields?: LogFields): void => {
      if (RANK[lineLevel] < RANK[level]) return;
      const extra = fields ? formatFields(fields, level === 'debug') : '';
      write(
        `${new Date().toISOString()} ${lineLevel.toUpperCase().padEnd(5)} [${scope}] ${message}${extra}`,
      );
    };
  return {
    debug: log('debug'),
    info: log('info'),
    warn: log('warn'),
    error: log('error'),
    child: (child) => createLogger(level, `${scope}:${child}`, write),
  };
}

export const silentLogger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  child: () => silentLogger,
};

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

function formatFields(fields: LogFields, withStacks: boolean): string {
  return Object.entries(fields)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => {
      if (value instanceof Error) {
        return ` ${key}=${JSON.stringify(withStacks ? (value.stack ?? value.message) : value.message)}`;
      }
      const text = typeof value === 'string' ? value : JSON.stringify(value);
      return ` ${key}=${/\s/.test(text) ? JSON.stringify(text) : text}`;
    })
    .join('');
}
