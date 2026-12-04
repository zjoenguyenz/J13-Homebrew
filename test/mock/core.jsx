// Minimal stand-in for @ps5-react/core so the screens can render in Node (bun).
import React from 'react';
const strip = ({children, className, style, onPress, focusKey, ...rest}) => {
  const s = typeof style === 'function' ? style({focused: false, pressed: false}) : style;
  return {'data-class': className, 'data-key': focusKey, 'data-press': onPress ? 'yes' : undefined, 'data-style': s ? JSON.stringify(s) : undefined};
};
export const View = (p) => React.createElement('div', strip(p), p.children);
export const Text = (p) => React.createElement('span', strip(p), p.children);
export const Image = (p) => React.createElement('img', {...strip(p), src: p.source?.uri});
export const ScrollView = View;
export const FocusScope = ({children}) => React.createElement(React.Fragment, null, children);
export const tw = (strings, ...values) => strings.reduce((a, s, i) => a + s + (values[i] ?? ''), '');
export const useFocus = () => ({focusedKey: null, focus: () => true});
export const useIsFocused = () => false;
export const useNavigationEvents = () => {};
export const Sound = {play: () => true};
export let registered = null;
export const AppRegistry = {registerComponent: (name, fn) => { registered = fn(); }};
export const Power = {keepAwake() {}};
export const DeviceInfo = {get: () => ({firmware: '13.60'})};
export const Notifications = {show() { return true; }};
export const native = globalThis.__mockNative;
export const FileSystem = native.FileSystem;
export const Http = native.Http;
export const Downloads = native.Downloads;
export const Packages = native.Packages;
export const Archives = native.Archives;
