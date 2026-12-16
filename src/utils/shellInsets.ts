/**
 * The tab shell's safe-area insets, stabilised against the player's immersive state.
 *
 * Measured on an Infinix X6876 (density 3): for roughly a second after Back from a
 * movie, the shell was revealed with `insets.top` and `insets.bottom` both reading 0 —
 * the player hides both system bars — while the window was already portrait. The
 * header drew under the clock (wordmark top at y=63 instead of 180) and the tab labels
 * dropped 20px onto the gesture pill (floor gap 41px instead of 61px), then snapped
 * back. That is the reported "the footer jumps and looks wrong after Back".
 *
 * The shell is never immersive: phones are locked to portrait everywhere except the
 * player (`AppNavigator`'s orientation contract), so a zero vertical inset on a phone
 * is the player's state, not the shell's. Holding the last non-zero value keeps the
 * shell's layout invariant through the whole excursion.
 *
 * Left/right are passed through untouched. They are zero in portrait and only become
 * non-zero when a device rotates, so holding them would add phantom side padding.
 */
export interface ShellInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * `current` with any vertical edge that has collapsed to zero replaced by `held`.
 *
 * A genuinely-zero edge only stays zero if it was already zero (`held === 0`), so the
 * first render on a device without a status bar is not given invented padding.
 */
export const holdVerticalInsets = (
  current: ShellInsets,
  held: ShellInsets,
): ShellInsets => {
  const top = current.top > 0 || held.top === 0 ? current.top : held.top;
  const bottom =
    current.bottom > 0 || held.bottom === 0 ? current.bottom : held.bottom;
  // Return the previous object when nothing changed: this value is fed into
  // SafeAreaInsetsContext and every shell screen's props, so a fresh literal on
  // every window metric tick (the IME resizing for `adjustResize`) would
  // re-render the whole tab shell behind a pushed Search screen.
  if (
    top === held.top &&
    bottom === held.bottom &&
    current.left === held.left &&
    current.right === held.right
  ) {
    return held;
  }
  return { top, bottom, left: current.left, right: current.right };
};
