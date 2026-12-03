/**
 * The seam between Pat's feed and the wall's timers. The page keeps one
 * connection to the voice service's feed, and Pat's feed client owns it; the
 * timers hear the same frames and send their one command through it, so
 * neither knows the other's insides and Pat's machine needs no timer code.
 *
 * Pat's side: `frame` is handed every frame as it arrives, and `attach` is
 * given the feed's command sender while the feed exists (null once it is gone).
 * The timers' side: `listen` for frames, `send` a command. Nothing here keeps a
 * frame: each one is passed on and dropped (ISC-95).
 */

export interface FeedBridge {
  frame: (raw: unknown) => void;
  attach: (send: ((command: string) => boolean) | null) => void;
  /** Hear every frame; returns the call that stops listening. */
  listen: (fn: (raw: unknown) => void) => () => void;
  /** Send a command on the feed: true when it went out, false with no feed or no open link. */
  send: (command: string) => boolean;
}

export function createFeedBridge(): FeedBridge {
  const listeners = new Set<(raw: unknown) => void>();
  let sender: ((command: string) => boolean) | null = null;
  return {
    frame: (raw) => {
      for (const fn of listeners) fn(raw);
    },
    attach: (send) => {
      sender = send;
    },
    listen: (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    send: (command) => (sender ? sender(command) : false),
  };
}
