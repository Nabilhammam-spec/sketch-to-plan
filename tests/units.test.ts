import { expect, test } from 'vitest';
import { formatFtIn, formatInches, parseLength, parseDimText } from '../src/core/units';

test('formats fractions below an inch without a leading zero', () => {
  expect(formatInches(0.75)).toBe('3/4"');
  expect(formatFtIn(0.5)).toBe('1/2"');
  expect(formatInches(3.5)).toBe('3 1/2"');
  expect(formatFtIn(12.75)).toBe(`1'-0 3/4"`);
  expect(formatFtIn(150)).toBe(`12'-6"`);
});

test('parses what the inspector shows and what people type', () => {
  expect(parseLength('3/4"', 'in')).toBeCloseTo(0.75);
  expect(parseLength(`12'-6"`)).toBe(150);
  expect(parseLength('12 6')).toBe(150);
  expect(parseLength('150"')).toBe(150);
  expect(parseDimText('12x14').kind).toBe('pair');
  expect(parseDimText('?').kind).toBe('unknown');
});
