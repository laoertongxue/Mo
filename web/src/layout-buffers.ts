/**
 * 一次分配三条数值序列。视图只暴露有效块，下标 n 是文末像素位置。
 * 多留少量插入空间，避免回车、撤销反复创建与整篇等长的普通数组。
 */
export class LayoutBuffers {
  readonly capacity: number
  readonly offsets: Float64Array
  readonly heights: Float64Array
  readonly measured: Uint8Array

  constructor(needed: number) {
    const n = this.capacity = Math.ceil((needed + 16) / 256) * 256
    const buffer = new ArrayBuffer((n * 2 + 1) * Float64Array.BYTES_PER_ELEMENT + n)
    this.offsets = new Float64Array(buffer, 0, n + 1)
    this.heights = new Float64Array(buffer, (n + 1) * 8, n)
    this.measured = new Uint8Array(buffer, (n * 2 + 1) * 8, n)
  }

  /** 缓冲已不再绑定到当前布局。支持 transfer 的 WebKit 可以立即分离其后备存储。 */
  release() {
    const buffer = this.offsets.buffer as ArrayBuffer & { transfer?: (length: number) => ArrayBuffer }
    if (buffer.byteLength > 0) buffer.transfer?.(0)
  }

  /** 后缀高度随块移动。像素前缀只需保留到修改起点，后面的值由调用者重新计算。 */
  splice(count: number, at: number, removed: number, added: number) {
    const next = count - removed + added
    const dest = at + added, source = at + removed
    const target = next > this.capacity ? new LayoutBuffers(next) : this
    if (target === this) {
      this.heights.copyWithin(dest, source, count)
      this.measured.copyWithin(dest, source, count)
    } else {
      target.offsets.set(this.offsets.subarray(0, at + 1))
      target.heights.set(this.heights.subarray(0, at))
      target.measured.set(this.measured.subarray(0, at))
      target.heights.set(this.heights.subarray(source, count), dest)
      target.measured.set(this.measured.subarray(source, count), dest)
    }
    target.measured.fill(0, at, dest)
    return target
  }
}
