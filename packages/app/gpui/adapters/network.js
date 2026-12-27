// Lab: a Mac at home counts as Wi-Fi, and nothing tells us when the network changes.
export const NetworkStateType = {
  NONE: "NONE",
  UNKNOWN: "UNKNOWN",
  WIFI: "WIFI",
  ETHERNET: "ETHERNET",
};
export async function getNetworkStateAsync() {
  return { type: NetworkStateType.ETHERNET, isConnected: true, isInternetReachable: true };
}
export function addNetworkStateListener() {
  return { remove() {} };
}
