import React from 'react';
import { DeviceEventEmitter, Platform } from 'react-native';
import { act, fireEvent, render, renderHook } from '@testing-library/react-native';
import {
  EXTRA_KEY_ROWS,
  KEY_REPEAT_INTERVAL_MS,
  ShortcutBar,
} from '../src/components/ShortcutBar';
import {
  computeKeyboardOverlap,
  useKeyboardOverlap,
} from '../src/hooks/useKeyboardOverlap';

describe('Termux-style ShortcutBar', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('renders the Termux default 2x7 extra-keys grid with no horizontal scroll', async () => {
    expect(EXTRA_KEY_ROWS.map((row) => row.map((k) => k.key))).toEqual([
      ['ESC', '/', '-', 'HOME', 'UP', 'END', 'PGUP'],
      ['TAB', 'CTRL', 'ALT', 'LEFT', 'DOWN', 'RIGHT', 'PGDN'],
    ]);

    const { getByTestId, toJSON } = await render(
      <ShortcutBar
        ctrlActive={false}
        altActive={false}
        onToggleCtrl={jest.fn()}
        onToggleAlt={jest.fn()}
        onSendKey={jest.fn()}
      />,
    );

    expect(getByTestId('shortcut-row-0')).toBeTruthy();
    expect(getByTestId('shortcut-row-1')).toBeTruthy();
    for (const row of EXTRA_KEY_ROWS) {
      for (const k of row) {
        expect(getByTestId(k.testId)).toBeTruthy();
      }
    }
    // No horizontally scrolling container anywhere in the bar
    expect(JSON.stringify(toJSON())).not.toContain('"horizontal":true');
  });

  it('tap sends the main key; long-press sends the popup symbol', async () => {
    const onSendKey = jest.fn();
    const { getByTestId } = await render(
      <ShortcutBar
        ctrlActive={false}
        altActive={false}
        onToggleCtrl={jest.fn()}
        onToggleAlt={jest.fn()}
        onSendKey={onSendKey}
      />,
    );

    await fireEvent.press(getByTestId('shortcut-slash'));
    await fireEvent(getByTestId('shortcut-slash'), 'longPress');
    await fireEvent(getByTestId('shortcut-dash'), 'longPress');
    await fireEvent(getByTestId('shortcut-HOME'), 'longPress');
    await fireEvent(getByTestId('shortcut-END'), 'longPress');
    await fireEvent(getByTestId('shortcut-PGUP'), 'longPress');
    await fireEvent(getByTestId('shortcut-PGDN'), 'longPress');
    await fireEvent.press(getByTestId('shortcut-PGDN'));

    expect(onSendKey.mock.calls.map((c) => c[0])).toEqual([
      '/',
      '|',
      '_',
      '~',
      '$',
      ':',
      ';',
      'PGDN',
    ]);
    expect(getByTestId('shortcut-slash-popup')).toBeTruthy();
  });

  it('arrow keys auto-repeat while held and stop on release', async () => {
    jest.useFakeTimers();
    const onSendKey = jest.fn();
    const { getByTestId } = await render(
      <ShortcutBar
        ctrlActive={false}
        altActive={false}
        onToggleCtrl={jest.fn()}
        onToggleAlt={jest.fn()}
        onSendKey={onSendKey}
      />,
    );

    await fireEvent(getByTestId('shortcut-LEFT'), 'longPress');
    expect(onSendKey).toHaveBeenCalledTimes(1);
    await act(async () => {
      jest.advanceTimersByTime(KEY_REPEAT_INTERVAL_MS * 3);
    });
    expect(onSendKey).toHaveBeenCalledTimes(4);
    expect(onSendKey.mock.calls.every((c) => c[0] === 'LEFT')).toBe(true);

    await fireEvent(getByTestId('shortcut-LEFT'), 'pressOut');
    await act(async () => {
      jest.advanceTimersByTime(KEY_REPEAT_INTERVAL_MS * 5);
    });
    expect(onSendKey).toHaveBeenCalledTimes(4);
  });
});

describe('useKeyboardOverlap', () => {
  it('computes overlap between container bottom and keyboard top', () => {
    expect(computeKeyboardOverlap(80, 700, null)).toBe(0);
    expect(computeKeyboardOverlap(80, 700, 900)).toBe(0);
    expect(computeKeyboardOverlap(80, 700, 500)).toBe(280);
    expect(computeKeyboardOverlap(0, 800, 520.4)).toBe(280);
  });

  it('pads the container above the soft keyboard on show and resets on hide', async () => {
    const containerRef = {
      current: {
        measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) =>
          cb(0, 100, 400, 700),
      },
    };
    const { result } = await renderHook(() => useKeyboardOverlap(containerRef));
    expect(result.current.keyboardOverlap).toBe(0);

    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

    await act(async () => {
      DeviceEventEmitter.emit(showEvent, {
        endCoordinates: { screenX: 0, screenY: 500, width: 400, height: 300 },
      });
    });
    expect(result.current.keyboardOverlap).toBe(300);

    await act(async () => {
      DeviceEventEmitter.emit(hideEvent, {
        endCoordinates: { screenX: 0, screenY: 800, width: 400, height: 0 },
      });
    });
    expect(result.current.keyboardOverlap).toBe(0);
  });
});
