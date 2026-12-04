// J13PS Homebrew — shared UI pieces.
//
// Rules from the framework that shape this file (docs/TAILWIND.md,
// docs/NAVIGATION.md): class names are static strings or picks between
// whole strings; Text does not inherit focus, so labels read it with
// useIsFocused(); dynamic sizes (progress) go through `style`.
import {View, Text, Image, tw, useIsFocused} from '@ps5-react/core';
import {formatBytes} from './state/assets.js';

export const hint = tw`font-inter text-xs text-muted`;
export const small = tw`font-inter text-sm text-muted`;
export const body = tw`font-inter text-base text-white`;

/** GitHub text reduced to what the baked font can draw: no markdown marks, no emoji. */
export function plainText(text, max = 900) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/[*_`>]+/g, '')
    .replace(/^\s*[-+]\s+/gm, '• ')
    .replace(/[^\x20-\x7E\n•–—‘’“”…→]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max);
}

function FocusText({children}) {
  const focused = useIsFocused();
  return <Text focused={focused} className="font-inter text-base text-slate-200 focused:text-white">{children}</Text>;
}

export function Button({label, onPress, focusKey, autoFocus}) {
  return (
    <View onPress={onPress} focusKey={focusKey} autoFocus={autoFocus}
      className="h-[44px] px-6 rounded-full border-2 border-edge bg-panel items-center justify-center
        focused:border-accent focused:bg-panel-focus focused:scale-105">
      <FocusText>{label}</FocusText>
    </View>
  );
}

export function PrimaryButton({label, onPress, focusKey, autoFocus}) {
  return (
    <View onPress={onPress} focusKey={focusKey} autoFocus={autoFocus}
      className="h-[44px] px-7 rounded-full border-2 border-accent bg-accent items-center justify-center
        focused:border-white focused:scale-105">
      <Text className="font-inter text-base text-ink">{label}</Text>
    </View>
  );
}

const BADGES = {
  installed: ['Installed', 'ok'],
  update: ['Update', 'warn'],
  managed: ['Payload Mgr', 'muted'],
  new: ['Get', 'accent'],
  error: ['Error', 'bad'],
  'no-file': ['No PS5 file', 'muted'],
  'no-release': ['No release', 'muted'],
  unknown: ['Not checked', 'muted'],
};

export function Badge({status, job}) {
  const busy = job && ['queued', 'downloading', 'extracting', 'installing', 'moving'].includes(job.state);
  const [label, tone] = busy ? ['Working', 'accent'] : (BADGES[status] || BADGES.unknown);
  const style = tw`font-inter text-xs ${tone === 'ok' ? 'text-ok' : tone === 'warn' ? 'text-warn' : tone === 'bad' ? 'text-bad' : tone === 'accent' ? 'text-accent' : 'text-muted'}`;
  return (
    <View className="px-3 py-1 rounded-full bg-ink border border-edge">
      <Text style={style}>{label}</Text>
    </View>
  );
}

export function Progress({value, total}) {
  const ratio = total > 0 ? Math.max(0, Math.min(1, value / total)) : 0;
  return (
    <View className="w-full h-[8px] rounded-full bg-edge overflow-hidden">
      <View className="h-full rounded-full bg-accent" style={{width: `${Math.round(ratio * 1000) / 10}%`}} />
    </View>
  );
}

export function jobLine(job) {
  if (!job) return '';
  const amount = job.total ? `${formatBytes(job.written)} / ${formatBytes(job.total)}` : job.written ? formatBytes(job.written) : '';
  const speed = job.state === 'downloading' && job.speed ? ` · ${formatBytes(job.speed)}/s` : '';
  const check = job.state === 'done' ? (job.verified ? ' · SHA-256 verified' : ' · no publisher checksum') : '';
  return `${job.message}${amount && ['downloading', 'installing', 'extracting'].includes(job.state) ? ` · ${amount}` : ''}${speed}${check}`;
}

export function Icon({uri, large}) {
  if (!uri) return large
    ? <View className="w-[96px] h-[96px] rounded-2xl bg-edge" />
    : <View className="w-[48px] h-[48px] rounded-xl bg-edge" />;
  return large
    ? <Image source={{uri}} resizeMode="cover" className="w-[96px] h-[96px] rounded-2xl bg-edge" />
    : <Image source={{uri}} resizeMode="cover" className="w-[48px] h-[48px] rounded-xl bg-edge" />;
}

export function Section({title, children}) {
  return (
    <View className="p-5 gap-3 rounded-2xl border-2 border-edge bg-panel">
      <Text style={hint}>{title}</Text>
      {children}
    </View>
  );
}
