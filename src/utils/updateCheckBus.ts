type Listener = () => void;

const listeners = new Set<Listener>();

export const onForcedUpdateCheck = (listener: Listener): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const requestForcedUpdateCheck = (): void => {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      /* ignore individual listener errors */
    }
  }
};
