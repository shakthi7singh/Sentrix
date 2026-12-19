// Tiny event bus so the live dashboard can watch calls.
import { EventEmitter } from "node:events";

export const bus = new EventEmitter();
bus.setMaxListeners(100);

const recent = [];
export function publish(type, data) {
  const evt = { type, at: Date.now(), ...data };
  recent.push(evt);
  if (recent.length > 500) recent.shift();
  bus.emit("event", evt);
}
export const recentEvents = () => recent.slice();
