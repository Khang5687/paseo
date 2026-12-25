import { useLayoutEffect, useState, type ReactNode } from "react";
import { StyleSheet, View } from "react-native";

/** Trial. Copies of chats as they were left, by server and workspace. */
const looks = new Map<string, ReactNode>();
Reflect.set(globalThis, "__looks", looks);
let show: ((look: ReactNode) => void) | null = null;
let onShown: (() => void) | null = null;
let isShowing = false;
const log: string[] = [];
Reflect.set(globalThis, "__lookLog", log);
export function noteLook(what: string): void {
  log.push(`${Math.round(performance.now())} ${what}`);
}
export const hasLook = () => isShowing;

/** Puts the look in the cover, and calls `begin` once it is in the tree. False when there is none. */
export function showLook(key: string, begin: () => void): boolean {
  const look = looks.get(key);
  if (!look || !show) return false;
  onShown = () => {
    noteLook("begin");
    try {
      begin();
      noteLook("begun");
    } catch (error) {
      noteLook(`threw ${String(error)}`);
      throw error;
    }
  };
  noteLook("show");
  isShowing = true;
  show(look);
  const now = onShown;
  onShown = null;
  now();
  return true;
}

export function dropLook(): void {
  if (!isShowing) return;
  isShowing = false;
  noteLook("drop");
  show?.(null);
}

export function LastLook() {
  const [look, setLook] = useState<ReactNode>(null);
  useLayoutEffect(() => {
    show = setLook;
    return () => {
      show = null;
    };
  }, []);
  useLayoutEffect(() => {
    const begin = onShown;
    onShown = null;
    if (begin) setTimeout(begin, 0);
  }, [look]);
  return look ? (
    <View style={StyleSheet.absoluteFill} testID="lab-look" collapsable={false}>
      {look}
    </View>
  ) : null;
}
