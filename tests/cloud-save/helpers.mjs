function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

export class MemoryStore {
  constructor() {
    this.map = new Map();
  }

  async get(key, options = {}) {
    if (!this.map.has(key)) return null;
    const value = clone(this.map.get(key));
    if (options.type === 'json' || options.type == null) return value;
    return JSON.stringify(value);
  }

  async setJSON(key, value, options = {}) {
    /* 与 @edgeone/pages-blob 0.0.21 的真实行为一致：onlyIfNew 不被可靠执行，直接覆盖。 */
    void options;
    this.map.set(key, clone(value));
  }

  async delete(key) {
    this.map.delete(key);
  }

  async list(options = {}) {
    const prefix = options.prefix || '';
    const blobs = Array.from(this.map.keys())
      .filter(key => key.startsWith(prefix))
      .sort()
      .map(key => ({ key, etag: 'memory' }));
    return { blobs };
  }
}
