type Sink = (result: Blob | null) => void;

interface Job {
  listeners: Set<Sink>;
  controller?: AbortController;
  timer?: number;
  failures: number;
}

// One queue per mounted gallery. Keep compressed bytes only. Each mounted
// image owns its object URL so eviction cannot break a displayed tile.
export class PictureThumbnails {
  private cache = new Map<string, Blob>();
  private bytes = 0;
  private jobs = new Map<string, Job>();
  private ready = new Set<string>();
  private active = 0;

  watch(url: string, receive: Sink) {
    const cached = this.cache.get(url);
    if (cached) {
      this.cache.delete(url);
      this.cache.set(url, cached);
      receive(cached);
      return () => {};
    }
    const job: Job = this.jobs.get(url) ?? {
      listeners: new Set(),
      failures: 0,
    };
    job.listeners.add(receive);
    if (!this.jobs.has(url)) {
      this.jobs.set(url, job);
      // Avoid starting cold decodes for tiles flying past during a scrub.
      this.schedule(url, job, 75);
    }
    return () => {
      job.listeners.delete(receive);
      if (job.listeners.size || this.jobs.get(url) !== job) return;
      this.jobs.delete(url);
      this.ready.delete(url);
      window.clearTimeout(job.timer);
      job.controller?.abort();
    };
  }

  private schedule(url: string, job: Job, delay: number) {
    job.timer = window.setTimeout(() => {
      this.ready.add(url);
      this.pump();
    }, delay);
  }

  private pump() {
    while (this.active < 5 && this.ready.size) {
      const url = this.ready.values().next().value!;
      this.ready.delete(url);
      const job = this.jobs.get(url);
      if (!job) continue;
      this.active++;
      void this.load(url, job).finally(() => {
        this.active--;
        this.pump();
      });
    }
  }

  private async load(url: string, job: Job) {
    const controller = new AbortController();
    job.controller = controller;
    const timeout = window.setTimeout(() => controller.abort(), 25000);
    let blob: Blob | null = null;
    let transient = true;
    try {
      const response = await fetch(url, { signal: controller.signal });
      transient = [408, 429, 502, 503, 504].includes(response.status);
      if (
        response.ok &&
        response.headers.get("content-type")?.startsWith("image/")
      ) {
        const data = await response.blob();
        if (data.size) blob = data;
      }
    } catch {
      transient = true;
    } finally {
      window.clearTimeout(timeout);
    }
    if (this.jobs.get(url) !== job) return;
    if (!blob && transient) {
      const delay = Math.min(15000, 400 * 2 ** job.failures++);
      if (job.failures === 4) {
        for (const receive of job.listeners) receive(null);
      }
      this.schedule(url, job, delay + Math.random() * 200);
      return;
    }
    this.jobs.delete(url);
    if (blob) {
      this.cache.set(url, blob);
      this.bytes += blob.size;
      while (this.cache.size > 256 || this.bytes > 16 * 1024 * 1024) {
        const [key, oldest] = this.cache.entries().next().value!;
        this.cache.delete(key);
        this.bytes -= oldest.size;
      }
    }
    for (const receive of job.listeners) receive(blob);
  }
}
