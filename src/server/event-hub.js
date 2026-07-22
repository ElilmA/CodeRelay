export class EventHub {
  constructor({ capacity = 500 } = {}) {
    if (!Number.isInteger(capacity) || capacity < 1) throw new Error("EventHub capacity must be a positive integer");
    this.capacity = capacity;
    this.nextId = 1;
    this.history = [];
    this.subscribers = new Set();
  }

  publish(type, data) {
    const event = {
      id: this.nextId++,
      type,
      data,
      timestamp: new Date().toISOString(),
    };
    this.history.push(event);
    if (this.history.length > this.capacity) this.history.splice(0, this.history.length - this.capacity);
    for (const subscriber of this.subscribers) subscriber(event);
    return event;
  }

  eventsAfter(id = 0) {
    const numericId = Number.isSafeInteger(Number(id)) ? Number(id) : 0;
    return this.history.filter((event) => event.id > numericId);
  }

  subscribe({ afterId = 0, onEvent }) {
    for (const event of this.eventsAfter(afterId)) onEvent(event);
    this.subscribers.add(onEvent);
    return () => this.subscribers.delete(onEvent);
  }
}

