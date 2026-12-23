import React, { useEffect, useRef, useState } from 'react';
import {
  Animated,
  Platform,
  Pressable,
  StyleSheet,
  type PressableProps,
  type PressableStateCallbackType,
  type StyleProp,
  type ViewStyle
} from 'react-native';

export interface HoverablePressableProps extends Omit<PressableProps, 'style'> {
  hoverColor?: string;
  pressedColor?: string;
  baseColor?: string;
  style?:
    | StyleProp<ViewStyle>
    | ((state: PressableStateCallbackType & { hovered: boolean }) => StyleProp<ViewStyle>);
}

/**
 * Unified touch + pointer/trackpad hover pressable built on RN 0.76 `onHoverIn`/`onHoverOut`.
 * Smooth 150ms surface tint transition without scale jitter.
 */
export function HoverablePressable({
  hoverColor = 'rgba(128,128,128,0.12)',
  pressedColor,
  baseColor = 'transparent',
  style,
  disabled,
  onHoverIn,
  onHoverOut,
  children,
  ...rest
}: HoverablePressableProps) {
  const [hovered, setHovered] = useState(false);
  const hoverOpacity = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const target = hovered && !disabled ? 1 : 0;
    if (Platform.OS === 'android') {
      hoverOpacity.setValue(target);
      return;
    }
    Animated.timing(hoverOpacity, {
      toValue: target,
      duration: 150,
      useNativeDriver: true
    }).start();
  }, [disabled, hoverOpacity, hovered]);

  return (
    <Pressable
      {...rest}
      disabled={disabled}
      onHoverIn={(e) => {
        setHovered(true);
        onHoverIn?.(e);
      }}
      onHoverOut={(e) => {
        setHovered(false);
        onHoverOut?.(e);
      }}
      style={(pressState) => {
        const resolved =
          typeof style === 'function' ? style({ ...pressState, hovered }) : style;
        const pressBg = pressState.pressed ? (pressedColor ?? hoverColor) : undefined;
        return [
          styles.overflowClip,
          baseColor !== 'transparent' ? { backgroundColor: baseColor } : null,
          resolved,
          pressBg ? { backgroundColor: pressBg } : null
        ];
      }}
    >
      {(pressState) => (
        <>
          <Animated.View
            pointerEvents="none"
            style={[
              StyleSheet.absoluteFill,
              { backgroundColor: hoverColor, opacity: pressState.pressed ? 0 : hoverOpacity }
            ]}
          />
          {typeof children === 'function' ? children(pressState) : children}
        </>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  overflowClip: { overflow: 'hidden' }
});
