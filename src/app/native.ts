// The Android app's own room powers (hotspot and hub). In a browser these are simply absent.
import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';

export interface RoomInfo {
  hotspot: boolean;
  why?: string; // why the hotspot is off: permission, off, error...
  ssid?: string;
  pass?: string;
  ip: string;
  port: number;
  token: string;
  all?: { iface: string; ip: string }[];
}

interface HotPlugin {
  startRoom(o: { hotspot: boolean }): Promise<RoomInfo>;
  stopRoom(): Promise<void>;
  status(): Promise<{ room: boolean; hotspot: boolean; guests: number; ip?: string; port?: number; all?: { iface: string; ip: string }[] }>;
  keepAwake(o: { on: boolean }): Promise<void>;
  addListener(ev: 'hotspot', f: (d: { on: boolean }) => void): Promise<PluginListenerHandle>;
}

export const Hot = registerPlugin<HotPlugin>('Hot');

/** True inside the Android app, where this phone can host a room. */
export function canHost(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.isPluginAvailable('Hot');
}
