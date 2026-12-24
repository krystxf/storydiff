// The in-app half of the React Native accessibility checks, published as
// `storydiff-cli/react-native`: a Storybook decorator that, when storydiff asks over the Storybook
// channel, walks the rendered story's React tree and sends back what each text, touchable and image
// element really is (frame, text, declared colors and font, accessibility props). It runs in the
// app's JS bundle, so it and the other probe-*.ts files import only each other and types.ts: React and
// the channel are passed in, and they type-check without react or react-native types.
//
//   // .rnstorybook/preview.tsx
//   import React from 'react';
//   import { addons } from 'storybook/preview-api';
//   import { storydiffA11y } from 'storydiff-cli/react-native';
//   const preview = { decorators: [storydiffA11y({ React, getChannel: () => addons.getChannel() })] };
//
// What it relies on (see README.md):
//   - React's fiber internals, and measuring a host component (probe-fiber.ts).
//   - The names of host components (probe-props.ts).

import { elementsOf } from './probe-elements.ts';
import { currentFiberOf, hostAbove, measure, measureScroll, numberOf, read, rootHostOf, setStyle } from './probe-fiber.ts';
import type { NativeElement, NativeTree, Stretch } from './types.ts';

export const REQUEST_EVENT = 'storydiff/a11y-request';
export const RESULT_EVENT = 'storydiff/a11y-result';

/** The bits of React the probe needs (passed in so the probe imports nothing from npm). `Rendered` is what createElement makes. */
export type ReactLike<Rendered = unknown> = {
  Component: new <Props>(props: Props) => { readonly props: Readonly<Props> };
  // NOTE: a method, not a property: only then may React's own, which takes fewer types than `unknown`, stand for it.
  createElement(type: unknown, props?: object | null, ...children: unknown[]): Rendered;
};

/** A Storybook channel: `addons.getChannel()`. */
export type ChannelLike = {
  on(event: string, listener: (request?: unknown) => void): void;
  emit(event: string, answer: unknown): void;
};

/** Walk the story's tree and measure the elements the checks need, after laying the story out as `stretch` says. */
export async function collect(instance: unknown, storyId: string, platform: string, stretch?: Stretch): Promise<NativeTree> {
  const probe = currentFiberOf(instance);
  const view = hostAbove(probe);
  // Its flex: 1 makes it as high as the screen, and a minHeight wins over that.
  if (view && stretch) setStyle(view, { minHeight: stretch.height, transform: [{ translateY: stretch.shift }] });
  const pending = elementsOf(probe?.child);
  const around = [rootHostOf(probe), view];
  const [window, area, ...frames] = await Promise.all([
    ...around.map((host) => host && measure(host)),
    ...pending.map((p) => measure(p.fiber)),
  ]);
  const scroll = probe && (await measureScroll(probe));
  const elements: NativeElement[] = [];
  pending.forEach((p, i) => {
    const frame = frames[i];
    if (frame) elements.push({ ...p.element, frame });
  });
  return {
    source: 'rn-fiber-probe',
    platform,
    storyId,
    ...(window && { window: { width: window.width, height: window.height } }),
    ...(area && { area }),
    ...(scroll && { scroll }),
    elements,
  };
}

/**
 * The decorator. Mount it once in `.rnstorybook/preview.tsx`. It answers REQUEST_EVENT with
 * RESULT_EVENT `{ requestId, storyId, tree | error }` for the story that is on screen.
 */
export function storydiffA11y<Rendered>(opts: { React: ReactLike<Rendered>; getChannel: () => ChannelLike; platform?: string }) {
  const { React } = opts;
  let mounted: { instance: unknown; storyId: string } | null = null;
  let isListening = false;

  const listen = () => {
    if (isListening) return;
    let channel: ChannelLike;
    try {
      channel = opts.getChannel();
    } catch {
      return; // the channel is not set up yet; try again on the next render
    }
    isListening = true;
    // Answers one request; it reports any failure on the channel, so the listener ignores the promise.
    const answer = async (req: unknown): Promise<void> => {
      const reply = { requestId: read(req, 'requestId'), storyId: mounted?.storyId };
      try {
        if (!mounted) throw new Error('no story is mounted');
        const [height, shift] = [numberOf(read(req, 'height')), numberOf(read(req, 'shift'))];
        const stretch = height !== undefined && shift !== undefined ? { height, shift } : undefined;
        const tree = await collect(mounted.instance, mounted.storyId, opts.platform ?? '', stretch);
        // Through JSON first: the channel's serializer would send undefined as "_undefined_".
        const plain: unknown = JSON.parse(JSON.stringify(tree));
        channel.emit(RESULT_EVENT, { ...reply, tree: plain });
      } catch (e) {
        channel.emit(RESULT_EVENT, { ...reply, error: String(read(e, 'message') ?? e) });
      }
    };
    channel.on(REQUEST_EVENT, (req) => void answer(req));
  };

  class StorydiffA11yProbe extends React.Component<{ storyId: string; children?: unknown }> {
    // No `declare props`: Metro's Babel preset rejects declare fields.
    componentDidMount() {
      mounted = { instance: this, storyId: this.props.storyId };
    }
    componentDidUpdate() {
      mounted = { instance: this, storyId: this.props.storyId };
    }
    componentWillUnmount() {
      if (mounted?.instance === this) mounted = null;
    }
    render() {
      return this.props.children;
    }
  }

  return (Story: unknown, context: { id: string }): Rendered => {
    listen();
    return React.createElement(StorydiffA11yProbe, { storyId: context.id }, React.createElement(Story));
  };
}
