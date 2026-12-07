/**
 * Text that people type or invoices supply: names, memos, notes. Hidden
 * characters are refused, because they let one name show as another (a
 * right-to-left override turns "gnitsoH" into "Hosting"), hide words from the
 * injection guard, or break the database (a NUL byte).
 */
import { z } from "zod";

// C0 controls (bar tab and newline), DEL and C1 controls, zero-width characters,
// bidirectional overrides and isolates, line and paragraph separators, BOM.
const range = (a: number, b: number) => `\\u{${a.toString(16)}}-\\u{${b.toString(16)}}`;
const HIDDEN = new RegExp(
  "[" +
    [
      range(0x00, 0x08), range(0x0b, 0x0c), range(0x0e, 0x1f), range(0x7f, 0x9f),
      range(0x200b, 0x200f), range(0x202a, 0x202e), range(0x2028, 0x2029), range(0x2060, 0x2064), range(0x2066, 0x2069), range(0xfeff, 0xfeff),
    ].join("") +
    "]",
  "u",
);
const HIDDEN_ONE_LINE = /[\t\n\r]/;

/** True when `s` holds a character that a person can't see or that changes how the rest reads. */
export const hasHidden = (s: string, multiline = false) => HIDDEN.test(s) || (!multiline && HIDDEN_ONE_LINE.test(s));

const MESSAGE = "Remove hidden or control characters";

/** One line of visible text, trimmed, at most `max` characters. */
export const line = (max: number) => z.string().trim().max(max).refine((s) => !hasHidden(s), MESSAGE);

/** Free text that may span lines (notes, reasons), at most `max` characters. */
export const prose = (max: number) => z.string().trim().max(max).refine((s) => !hasHidden(s, true), MESSAGE);

/** A record id in a path or body. Anything else can't exist, so it is "not found", never a database error. */
export const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
