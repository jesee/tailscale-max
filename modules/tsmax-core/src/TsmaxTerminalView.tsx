import React from 'react';
import { requireNativeViewManager } from 'expo-modules-core';
import type { NativeSyntheticEvent, StyleProp, ViewStyle } from 'react-native';

import type { TsmaxTerminalViewProps } from './TsmaxCore.types';

interface NativeTerminalViewProps {
  sessionId: string | null;
  fontSize: number;
  ctrlActive?: boolean;
  altActive?: boolean;
  style?: StyleProp<ViewStyle>;
  onTerminalBell?: (event: NativeSyntheticEvent<Record<string, never>>) => void;
  onTerminalTitleChanged?: (event: NativeSyntheticEvent<{ title?: string; payload?: string }>) => void;
  onModifiersConsumed?: (event: NativeSyntheticEvent<Record<string, never>>) => void;
}

const NativeTerminalView = requireNativeViewManager<NativeTerminalViewProps>(
  'TsmaxCore',
  'TsmaxTerminalView'
);

export function TsmaxTerminalView({
  sessionId,
  fontSize,
  ctrlActive = false,
  altActive = false,
  style,
  onTerminalBell,
  onTerminalTitleChanged,
  onModifiersConsumed,
}: TsmaxTerminalViewProps) {
  return (
    <NativeTerminalView
      sessionId={sessionId}
      fontSize={fontSize}
      ctrlActive={ctrlActive}
      altActive={altActive}
      style={style}
      onTerminalBell={onTerminalBell ? () => onTerminalBell() : undefined}
      onTerminalTitleChanged={
        onTerminalTitleChanged
          ? (event) => {
              const title = event?.nativeEvent?.title ?? event?.nativeEvent?.payload ?? '';
              onTerminalTitleChanged(title);
            }
          : undefined
      }
      onModifiersConsumed={onModifiersConsumed ? () => onModifiersConsumed() : undefined}
    />
  );
}

export default TsmaxTerminalView;
