import { createContext, useContext } from "react";

const YieldEdgeContext = createContext<() => void>(() => {});

export const YieldEdgeProvider = YieldEdgeContext.Provider;

/**
 * Tells the resizable panel around the caller that something in it has taken the finger, such as a
 * row that is picked up or a menu that opens on a long press. That finger no longer resizes the
 * panel, also when it lies on the panel's grip. Outside such a panel it does nothing.
 */
export function useYieldEdge(): () => void {
  return useContext(YieldEdgeContext);
}
