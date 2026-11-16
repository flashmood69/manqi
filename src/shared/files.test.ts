import { describe, expect, test } from 'vitest';
import {
  detectFileType,
  FILE_EXTENSIONS,
  FILE_MAX_BYTES,
  FILE_MIME_TYPES,
  isFileMimeType,
} from './files.ts';

function bytes(...values: number[]): Uint8Array {
  return Uint8Array.from(values);
}

function ascii(text: string): number[] {
  return [...text].map((c) => c.charCodeAt(0));
}

describe('detectFileType', () => {
  test('recognizes each allowed type by its magic bytes', () => {
    expect(detectFileType(bytes(0xff, 0xd8, 0xff, 0xe0, 0x00))).toBe('image/jpeg');
    expect(detectFileType(bytes(0x89, ...ascii('PNG'), 0x0d, 0x0a, 0x1a, 0x0a, 0x00))).toBe(
      'image/png',
    );
    expect(detectFileType(bytes(...ascii('RIFF'), 1, 2, 3, 4, ...ascii('WEBPVP8 ')))).toBe(
      'image/webp',
    );
    expect(detectFileType(bytes(...ascii('%PDF-1.7\n')))).toBe('application/pdf');
  });

  test('refuses other content and look-alikes', () => {
    expect(detectFileType(bytes())).toBeNull();
    expect(detectFileType(bytes(0xff, 0xd8))).toBeNull();
    expect(detectFileType(bytes(0x89, ...ascii('PNG'), 0x0d, 0x0a, 0x1a))).toBeNull();
    // A RIFF container that is not WebP (e.g. WAV), and a RIFF header cut short.
    expect(detectFileType(bytes(...ascii('RIFF'), 1, 2, 3, 4, ...ascii('WAVE')))).toBeNull();
    expect(detectFileType(bytes(...ascii('RIFF'), 1, 2))).toBeNull();
    expect(detectFileType(bytes(...ascii('%PDF')))).toBeNull();
    expect(detectFileType(bytes(...ascii('<svg xmlns="http://www.w3.org/2000/svg">')))).toBeNull();
    expect(detectFileType(bytes(...ascii('GIF89a')))).toBeNull();
  });
});

describe('the allow-list', () => {
  test('has an extension for every type and matches the database limits', () => {
    for (const type of FILE_MIME_TYPES) {
      expect(isFileMimeType(type)).toBe(true);
      expect(FILE_EXTENSIONS[type]).toMatch(/^[a-z]+$/);
    }
    expect(isFileMimeType('image/svg+xml')).toBe(false);
    expect(isFileMimeType('application/json')).toBe(false);
    expect(FILE_MAX_BYTES).toBe(10_485_760);
  });
});
