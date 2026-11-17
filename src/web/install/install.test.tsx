// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { InstallApp } from './InstallApp.tsx';
import { installMode, isIos, listenForInstallPrompt, resetInstallPrompt } from './install.ts';

describe('installMode', () => {
  test('installed wins, then the browser prompt, then iOS guidance', () => {
    expect(installMode({ standalone: true, hasPrompt: true, ios: true })).toBe('installed');
    expect(installMode({ standalone: false, hasPrompt: true, ios: false })).toBe('prompt');
    expect(installMode({ standalone: false, hasPrompt: false, ios: true })).toBe('ios');
    expect(installMode({ standalone: false, hasPrompt: false, ios: false })).toBe('none');
  });
});

describe('isIos', () => {
  test('recognizes iPhone and iPad, including iPadOS reporting a Mac', () => {
    const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15';
    expect(isIos({ userAgent: iphone, platform: 'iPhone', maxTouchPoints: 5 })).toBe(true);
    expect(isIos({ userAgent: 'Macintosh', platform: 'MacIntel', maxTouchPoints: 5 })).toBe(true);
    expect(isIos({ userAgent: 'Macintosh', platform: 'MacIntel', maxTouchPoints: 0 })).toBe(false);
    expect(isIos({ userAgent: 'Android', platform: 'Linux armv8l', maxTouchPoints: 5 })).toBe(
      false,
    );
  });
});

describe('InstallApp', () => {
  beforeEach(() => {
    resetInstallPrompt();
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    listenForInstallPrompt();
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  function firePrompt() {
    const event = new Event('beforeinstallprompt', { cancelable: true });
    const prompt = vi.fn(async () => undefined);
    Object.assign(event, { prompt });
    act(() => {
      window.dispatchEvent(event);
    });
    return { event, prompt };
  }

  test('shows nothing until the browser offers to install', () => {
    const { container } = render(<InstallApp />);
    expect(container.innerHTML).toBe('');
  });

  test('offers the browser prompt once, then hides the button', async () => {
    render(<InstallApp />);
    const { event, prompt } = firePrompt();
    expect(event.defaultPrevented).toBe(true);
    const button = screen.getByRole('button', { name: 'Install app' });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(prompt).toHaveBeenCalledOnce();
    expect(screen.queryByRole('button', { name: 'Install app' })).toBeNull();
  });

  test('hides the button once the app is installed', () => {
    render(<InstallApp />);
    firePrompt();
    act(() => {
      window.dispatchEvent(new Event('appinstalled'));
    });
    expect(screen.queryByRole('button', { name: 'Install app' })).toBeNull();
  });

  test('explains Add to Home Screen on iPhone and iPad', () => {
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)',
      platform: 'iPhone',
      maxTouchPoints: 5,
    });
    render(<InstallApp />);
    expect(screen.getByText(/tap Share, then Add to Home Screen/)).toBeTruthy();
  });

  test('shows nothing when already opened as an installed app', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }));
    render(<InstallApp />);
    firePrompt();
    expect(screen.queryByRole('button', { name: 'Install app' })).toBeNull();
  });
});
