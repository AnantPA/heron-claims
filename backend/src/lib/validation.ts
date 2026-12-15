import { IANAZone } from 'luxon';
import { z } from 'zod';

export const timezoneSchema = z
  .string()
  .refine((tz) => IANAZone.isValidZone(tz), { message: 'Must be a valid IANA timezone, e.g. Europe/London.' });

const currencies = new Set(Intl.supportedValuesOf('currency'));
export const currencySchema = z
  .string()
  .transform((c) => c.toUpperCase())
  .refine((c) => currencies.has(c), { message: 'Must be an ISO 4217 currency code, e.g. GBP.' });

export const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be a date in YYYY-MM-DD format.')
  .refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().startsWith(d), {
    message: 'Must be a real calendar date.',
  });

export const moneySchema = z
  .union([z.string(), z.number()])
  .transform((v) => String(v).trim())
  .refine((v) => /^\d{1,12}(\.\d{1,2})?$/.test(v), { message: 'Must be an amount with at most 2 decimal places.' });

export const passwordSchema = z.string().min(8, 'Password must be at least 8 characters.').max(200);
