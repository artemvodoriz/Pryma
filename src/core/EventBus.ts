import type { CoreEventMap } from "./types";

type EventListener<T> = (payload: T) => void;

/**
 * Typed publish/subscribe event bus connecting core and modules.
 */
export class EventBus {
  private readonly listeners = new Map<
    keyof CoreEventMap,
    Set<EventListener<unknown>>
  >();

  /**
   * Subscribes to an event and returns an unsubscribe callback.
   */
  on<K extends keyof CoreEventMap>(
    event: K,
    listener: EventListener<CoreEventMap[K]>
  ): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(listener as EventListener<unknown>);
    return () => this.off(event, listener);
  }

  /**
   * Subscribes to an event for a single emission.
   */
  once<K extends keyof CoreEventMap>(
    event: K,
    listener: EventListener<CoreEventMap[K]>
  ): () => void {
    const unsubscribe = this.on(event, (payload) => {
      unsubscribe();
      listener(payload);
    });
    return unsubscribe;
  }

  /**
   * Removes an existing listener.
   */
  off<K extends keyof CoreEventMap>(
    event: K,
    listener: EventListener<CoreEventMap[K]>
  ): void {
    const set = this.listeners.get(event);
    if (!set) return;
    set.delete(listener as EventListener<unknown>);
    if (set.size === 0) {
      this.listeners.delete(event);
    }
  }

  /**
   * Emits an event synchronously to all registered listeners.
   */
  emit<K extends keyof CoreEventMap>(event: K, payload: CoreEventMap[K]): void {
    const set = this.listeners.get(event);
    if (!set || set.size === 0) return;
    for (const listener of [...set]) {
      (listener as EventListener<CoreEventMap[K]>)(payload);
    }
  }

  /**
   * Clears all registered listeners.
   */
  clear(): void {
    this.listeners.clear();
  }
}
