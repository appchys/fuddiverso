/**
 * Agrupador genérico de ráfagas de mensajes (debounce reiniciable + control de generación
 * + fusión automática de lotes en vuelo si llega un mensaje nuevo mientras la IA responde).
 *
 * Diseñado para compartirse entre WhatsApp Admin, clientes de WhatsApp e Instagram.
 */

export interface BatchedTurn<TItem, TMeta> {
  key: string
  generation: number
  items: TItem[]
  meta: TMeta
}

export class MessageBatcher<TItem, TMeta> {
  private pending = new Map<
    string,
    {
      timer: ReturnType<typeof setTimeout>
      generation: number
      items: TItem[]
      meta: TMeta
    }
  >()
  private latestGeneration = new Map<string, number>()
  private inFlight = new Map<
    string,
    {
      generation: number
      items: TItem[]
      meta: TMeta
    }
  >()

  private readonly onFlush: (turn: BatchedTurn<TItem, TMeta>) => void | Promise<void>
  private readonly mergeMeta: (prev: TMeta, next: TMeta) => TMeta

  constructor(
    onFlush: (turn: BatchedTurn<TItem, TMeta>) => void | Promise<void>,
    mergeMeta: (prev: TMeta, next: TMeta) => TMeta
  ) {
    this.onFlush = onFlush
    this.mergeMeta = mergeMeta
  }

  enqueue(key: string, item: TItem, meta: TMeta, delayMs: number | ((items: TItem[]) => number)): number {
    const generation = (this.latestGeneration.get(key) || 0) + 1
    this.latestGeneration.set(key, generation)

    const existing = this.pending.get(key)
    let items: TItem[]
    let mergedMeta: TMeta

    if (existing) {
      clearTimeout(existing.timer)
      items = [...existing.items, item]
      mergedMeta = this.mergeMeta(existing.meta, meta)
    } else {
      const flying = this.inFlight.get(key)
      if (flying) {
        this.inFlight.delete(key)
        items = [...flying.items, item]
        mergedMeta = this.mergeMeta(flying.meta, meta)
      } else {
        items = [item]
        mergedMeta = meta
      }
    }

    const waitMs = typeof delayMs === 'function' ? delayMs(items) : delayMs
    const timer = setTimeout(() => {
      this.flushNow(key)
    }, Math.max(0, waitMs))

    this.pending.set(key, { timer, generation, items, meta: mergedMeta })
    return generation
  }

  flushNow(key: string): void {
    const entry = this.pending.get(key)
    if (!entry) return
    clearTimeout(entry.timer)
    this.pending.delete(key)
    this.inFlight.set(key, {
      generation: entry.generation,
      items: entry.items,
      meta: entry.meta,
    })
    void this.onFlush({
      key,
      generation: entry.generation,
      items: entry.items,
      meta: entry.meta,
    })
  }

  isLatest(key: string, generation: number): boolean {
    return this.latestGeneration.get(key) === generation
  }

  markDone(key: string, generation: number): void {
    const flying = this.inFlight.get(key)
    if (flying && flying.generation === generation) {
      this.inFlight.delete(key)
    }
  }

  cancel(key: string): void {
    const entry = this.pending.get(key)
    if (entry) {
      clearTimeout(entry.timer)
      this.pending.delete(key)
    }
    this.inFlight.delete(key)
  }
}
