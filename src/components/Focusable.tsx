import { forwardRef, useState, type ReactNode } from 'react';
import type { Insets, StyleProp, ViewStyle } from 'react-native';
import { Pressable } from '@/components/ui/pressable';
import { isTV } from '@/src/utils/tv';

interface FocusableProps {
  children: ReactNode | ((focused: boolean) => ReactNode);
  onPress?: () => void;
  onLongPress?: () => void;
  className?: string;
  /** Applied only while the element holds TV focus. */
  focusedClassName?: string;
  hasTVPreferredFocus?: boolean;
  /** Expands the touch/press target without affecting layout. */
  hitSlop?: Insets | number;
  /** Accessible name for icon-only controls; forwarded to the host `Pressable`. */
  accessibilityLabel?: string;
  /** Escape hatch for layout that can't be expressed via className (e.g. dynamic safe-area offsets). */
  style?: StyleProp<ViewStyle>;
  /** Fires whenever this element gains/loses TV focus. Useful for parents that need to react (e.g. a collapsible rail expanding while one of its rows is focused). */
  onFocusChange?: (focused: boolean) => void;
  disabled?: boolean;
}

/**
 * Pressable wrapper that exposes TV focus state so callers can render a
 * Netflix-style focus ring / scale. On phones it behaves like a Pressable.
 */
export const Focusable = forwardRef<
  React.ComponentRef<typeof Pressable>,
  FocusableProps
>(function Focusable(
  {
    children,
    onPress,
    onLongPress,
    className,
    focusedClassName,
    hasTVPreferredFocus,
    hitSlop,
    accessibilityLabel,
    style,
    onFocusChange,
    disabled,
  },
  ref,
) {
  const [focused, setFocused] = useState(false);

  return (
    <Pressable
      ref={ref}
      focusable
      disabled={disabled}
      hasTVPreferredFocus={isTV ? hasTVPreferredFocus : undefined}
      hitSlop={hitSlop}
      accessibilityLabel={accessibilityLabel}
      style={style}
      onPress={onPress}
      onLongPress={onLongPress}
      onFocus={() => {
        setFocused(true);
        onFocusChange?.(true);
      }}
      onBlur={() => {
        setFocused(false);
        onFocusChange?.(false);
      }}
      className={`${className ?? ''} ${isTV && focused ? (focusedClassName ?? '') : ''}`}
    >
      {typeof children === 'function' ? children(focused) : children}
    </Pressable>
  );
});
