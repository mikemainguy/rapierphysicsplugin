/**
 * The longest id or hash, in UTF-8 bytes. Binary messages carry a string's
 * length in one byte, so anything longer cannot be sent.
 */
export const MAX_ID_BYTES = 255;

const encoder = new TextEncoder();

/** The error for a string that is too long to send. */
export function idTooLongError(what: string, text: string, bytes: number): RangeError {
  return new RangeError(`${what} is ${bytes} bytes as UTF-8 ("${text.slice(0, 32)}…"); the limit is ${MAX_ID_BYTES} bytes`);
}

/** Throws a RangeError if `id` is longer than MAX_ID_BYTES. `what` names it in the message. */
export function assertIdLength(id: string, what = 'Id'): void {
  if (id.length * 3 <= MAX_ID_BYTES) return; // a UTF-16 unit is at most 3 bytes of UTF-8
  const bytes = encoder.encode(id).length;
  if (bytes > MAX_ID_BYTES) throw idTooLongError(what, id, bytes);
}
