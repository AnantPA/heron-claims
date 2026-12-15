import { useEffect, useRef } from 'react';
import { io, type Socket } from 'socket.io-client';

/** One websocket per signed-in tab. The API containers share events through Redis, so any container can serve it. */
let socket: Socket | undefined;

export function getSocket(): Socket {
  socket ??= io({ path: '/socket.io', transports: ['websocket'], withCredentials: true, autoConnect: true });
  return socket;
}

export function closeSocket() {
  socket?.disconnect();
  socket = undefined;
}

/** Subscribe to a server event for the lifetime of the component. */
export function useSocketEvent<T>(event: string, handler: (payload: T) => void) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    const s = getSocket();
    const fn = (p: T) => ref.current(p);
    s.on(event, fn);
    return () => {
      s.off(event, fn);
    };
  }, [event]);
}

/** Run `fn` after `ms` of quiet; repeated calls restart the wait (used to batch list refreshes). */
export function useDebounced(fn: () => void, ms: number) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const ref = useRef(fn);
  ref.current = fn;
  useEffect(() => () => clearTimeout(timer.current), []);
  return () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => ref.current(), ms);
  };
}
