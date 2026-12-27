// Commands a screen adds to the command palette while it is open (the board adds its orders).
import { useEffect, useSyncExternalStore } from 'react';

let extra = [];
const subs = new Set();
const set = (list) => {
  extra = list;
  subs.forEach((fn) => fn());
};
const subscribe = (fn) => {
  subs.add(fn);
  return () => subs.delete(fn);
};
export const useExtraCommands = () => useSyncExternalStore(subscribe, () => extra);

/** Registers `list` (memoise it) for as long as the calling component is mounted. */
export function useCommands(list) {
  useEffect(() => {
    set(list);
    return () => set([]);
  }, [list]);
}
