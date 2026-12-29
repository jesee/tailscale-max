import React from 'react';
import { requireNativeViewManager } from 'expo-modules-core';
import type { NativeSyntheticEvent, StyleProp, ViewStyle } from 'react-native';

import type { RdpInputMode, TsmaxRdpViewProps } from './TsmaxCore.types';

interface NativeRdpViewProps {
  sessionId: string | null;
  inputMode?: RdpInputMode;
  keyboardRequestToken?: number;
  resetZoomToken?: number;
  style?: StyleProp<ViewStyle>;
  onDesktopResolutionChanged?: (
    event: NativeSyntheticEvent<{ width?: number; height?: number }>
  ) => void;
}

const NativeRdpView = requireNativeViewManager<NativeRdpViewProps>(
  'TsmaxCore',
  'TsmaxRdpView'
);

export function TsmaxRdpView({
  sessionId,
  inputMode = 'trackpad',
  keyboardRequestToken = 0,
  resetZoomToken = 0,
  style,
  onDesktopResolutionChanged,
}: TsmaxRdpViewProps) {
  return (
    <NativeRdpView
      sessionId={sessionId}
      inputMode={inputMode}
      keyboardRequestToken={keyboardRequestToken}
      resetZoomToken={resetZoomToken}
      style={style}
      onDesktopResolutionChanged={
        onDesktopResolutionChanged
          ? (event) => {
              const width = event?.nativeEvent?.width ?? 0;
              const height = event?.nativeEvent?.height ?? 0;
              if (width > 0 && height > 0) {
                onDesktopResolutionChanged({ width, height });
              }
            }
          : undefined
      }
    />
  );
}

export default TsmaxRdpView;
